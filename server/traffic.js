'use strict';

const crypto = require('node:crypto');
const { q, transaction } = require('./db');
const { getSession, parseCookies, serializeCookie } = require('./security');
const { sanitizeGapTerm } = require('./gaps');
const DAY = 86400000;
const local = ms => new Date(ms + 8 * 3600000).toISOString();
const day = ms => local(ms).slice(0, 10);
const schema = `
  CREATE TABLE IF NOT EXISTS traffic_seen (
    d TEXT, browser TEXT, first_hour INTEGER, last_seen INTEGER, PRIMARY KEY(d,browser)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS traffic_recent ON traffic_seen(last_seen);
  CREATE TABLE IF NOT EXISTS traffic_counts (
    d TEXT, kind TEXT, label TEXT, n INTEGER NOT NULL,
    PRIMARY KEY(d,kind,label)
  ) WITHOUT ROWID;
`;
function purge(now = Date.now()) {
  q.run('DELETE FROM traffic_seen WHERE d < ?',day(now-DAY));
  q.run('DELETE FROM traffic_counts WHERE d < ?',day(now-89*DAY));
  q.run("DELETE FROM traffic_counts WHERE kind IN ('query','miss') AND d < ?",day(now-29*DAY));
}

function source(body) {
  const name = String(body.channel || '').toLowerCase();
  if (/^[a-z][a-z0-9_-]{0,23}$/.test(name)) return '推广 · ' + name;
  const host = String(body.ref || '').toLowerCase();
  if (!host) return '直接或未知';
  for (const [domain,label] of Object.entries({
    'zhihu.com':'知乎','juejin.cn':'掘金','xiaohongshu.com':'小红书','baidu.com':'百度',
    'bing.com':'必应','google.com':'Google','bilibili.com':'哔哩哔哩','github.com':'GitHub'
  })) if (host===domain || host.endsWith('.'+domain)) return label;
  return '其他网站';
}
function dimension(ua) {
  const os=/Android/i.test(ua)?'Android':/iPhone|iPad/i.test(ua)?'iOS':/Windows/i.test(ua)?'Windows':/Macintosh/i.test(ua)?'macOS':/Linux/i.test(ua)?'Linux':'其他系统';
  const device=/iPad|Tablet|Android(?!.*Mobile)/i.test(ua)?'平板':/Mobile|iPhone/i.test(ua)?'手机':'电脑';
  const browser=/MicroMessenger/i.test(ua)?'微信':/Edg/i.test(ua)?'Edge':/Firefox|FxiOS/i.test(ua)?'Firefox':/Chrome|CriOS/i.test(ua)?'Chrome':/Safari/i.test(ua)?'Safari':'其他浏览器';
  return {os,device,browser};
}

function record(id,body,ua,now=Date.now()) {
  const d=day(now), hour=local(now).slice(11,13);
  const key=crypto.createHash('sha256').update(d+id).digest('hex');
  const inc=(kind,label)=>q.run('INSERT INTO traffic_counts VALUES (?,?,?,1) ON CONFLICT(d,kind,label) DO UPDATE SET n=n+1',d,kind,String(label));
  const resource=Number.isSafeInteger(body.resource) && body.resource>0 && q.get(
    "SELECT id FROM resources WHERE id=? AND status='published' AND deleted_at IS NULL", body.resource);
  transaction(()=>{
    if (body.event==='page') {
      const first=q.run('INSERT OR IGNORE INTO traffic_seen VALUES (?,?,?,?)',d,key,Number(hour),now).changes;
      if (first) {
        inc('uv',hour);
        inc('source',source(body));
        for (const [name,value] of Object.entries(dimension(ua))) inc(name,value);
        if (Number.isInteger(body.width) && body.width>0) inc('screen', body.width<480?'小于 480':body.width<768?'480–767':body.width<1200?'768–1199':body.width<1600?'1200–1599':'1600 及以上');
      }
      inc('pv',hour);
      if (resource) inc('view',resource.id);
    } else if (body.event==='out' && resource) inc('out',resource.id);
    else if (body.event==='search') {
      const term=sanitizeGapTerm(body.term);
      if (term && !/\d{5}|[a-z\d_-]{20,}|电话|地址|微信|身份证|邮箱/i.test(term.termKey)) {
        inc('query',term.termKey);
        if (body.empty===true) inc('miss',term.termKey);
      }
    }
    q.run('UPDATE traffic_seen SET last_seen=? WHERE d=? AND browser=?',now,d,key);
  });
}

function collect(req,res) {
  res.set('Cache-Control','no-store');
  const ua=req.get('user-agent')||'';
  const body=req.body || {};
  if (!req.is('application/json') || req.get('x-sy-traffic')!=='1' ||
      !['http://'+req.get('host'),'https://'+req.get('host')].includes(req.get('origin')) ||
      (req.get('sec-fetch-site') && req.get('sec-fetch-site')!=='same-origin')) return res.sendStatus(403);
  if (!['page','out','search','active'].includes(body.event)) return res.sendStatus(400);
  if (!ua || /bot|spider|crawl|headless|lighthouse|scanner|preview|monitor|curl|wget|python|uptime/i.test(ua) ||
      req.get('DNT')==='1' || req.get('Sec-GPC')==='1' || getSession(req)) return res.status(204).end();
  const now=Date.now();
  let id=parseCookies(req.headers.cookie).sy_visit;
  if (!/^[0-9a-f]{32}$/.test(id||'')) {
    if(body.event!=='page') return res.status(204).end();
    id=crypto.randomBytes(16).toString('hex');
    res.append('Set-Cookie',serializeCookie('sy_visit',id,{path:'/api/traffic',maxAge:DAY-(now+28800000)%DAY}));
  }
  record(id,body,ua,now);
  res.status(204).end();
}

function report(days,now=Date.now()) {
  const start=day(now-(days-1)*DAY), today=day(now);
  const totals=q.all("SELECT d,kind,label,n FROM traffic_counts WHERE d>=? AND kind IN ('uv','pv')",start);
  const daily=Array.from({length:days},(_,i)=>({label:day(now-(days-1-i)*DAY),uv:0,pv:0}));
  const hourly=Array.from({length:24},(_,i)=>({label:String(i).padStart(2,'0'),uv:0,pv:0}));
  const dates=new Map(daily.map(x=>[x.label,x]));
  for (const row of totals) {
    if (dates.has(row.d)) dates.get(row.d)[row.kind]+=row.n;
    if (row.d===today) hourly[Number(row.label)][row.kind]+=row.n;
  }
  const ranks={};
  for (const k of ['source','device','browser','os','screen','query','miss']) {
    ranks[k]=q.all(`SELECT label,SUM(n) n FROM traffic_counts WHERE d>=? AND kind=? GROUP BY label
      HAVING SUM(n)>=? ORDER BY n DESC,label LIMIT 20`,start,k,['query','miss'].includes(k)?2:1);
  }
  for (const [k,type] of [['apps','software'],['web','website'],['out',null]]) {
    ranks[k]=q.all(`SELECT r.name label,SUM(t.n) n FROM traffic_counts t JOIN resources r ON r.id=CAST(t.label AS INTEGER)
      WHERE t.d>=? AND t.kind=? AND r.status='published' AND r.deleted_at IS NULL AND (? IS NULL OR r.type=?)
      GROUP BY r.id ORDER BY n DESC,r.id LIMIT 20`,start,type?'view':'out',type,type);
  }
  const since=start+'T00:00:00+08:00';
  ranks.saved=q.all(`SELECT r.name label,COUNT(*) n FROM visitor_favorites f JOIN visitors v ON v.id=f.visitor_id JOIN resources r ON r.id=f.resource_id
    WHERE v.status='active' AND r.status='published' AND r.deleted_at IS NULL AND f.created_at>=?
    GROUP BY r.id ORDER BY n DESC,r.id LIMIT 20`,new Date(since).toISOString());
  return {today:daily.at(-1), trend:days===1?hourly:daily, ranks,
    first:q.get("SELECT MIN(d) d FROM traffic_counts WHERE kind='pv'").d,
    active:q.get('SELECT COUNT(*) n FROM traffic_seen WHERE last_seen>?',now-300000).n,
    joined:q.get('SELECT COUNT(*) n FROM visitors WHERE created_at>=?',new Date(today+'T00:00:00+08:00').toISOString()).n};
}

module.exports={schema,purge,collect,report,record};
