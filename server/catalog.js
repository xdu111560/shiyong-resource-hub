'use strict';
const facts = require('../content/catalog-facts.json');
const rules = [
  ['文档与扫描',/pdf|ocr|扫描|文档编辑|办公套件|office/],
  ['词典与记忆',/翻译|词典|背单词|anki|单词/],
  ['任务与笔记',/笔记|思维导图|白板|清单|待办/],
  ['阅读与资讯',/电子书|阅读器|新闻|热榜|资讯|订阅/],
  ['数学与科学',/数学|科学|天文|化学|物理|地理|地图|计算器|几何/],
  ['编程学习',/编程学习|教程|算法|练习|编程入门|开发文档/],
  ['代码与调试',/代码|编程|开发|编辑器|数据库|调试|terminal|markdown/],
  ['模型与对话',/大模型|ai对话|语言模型|ollama|chatgpt|智能助手|chatbox|claude|chatbot|模型社区|ai客户端|ai助手/],
  ['录音与转写',/语音|转录|转写|配音/],
  ['影音剪辑',/剪辑|字幕|剪切|转码|动画制作/],
  ['截图与录屏',/录屏|截屏|截图|录制/],
  ['音乐创作',/作曲|乐谱|音乐制作|音频编辑|编曲/],
  ['音乐播放',/音乐|歌曲|白噪音|助眠|电台/],
  ['视频播放',/播放器|播放视频|影音/],
  ['工程制图',/建模|三维|cad|流程图|原型设计/],
  ['设计素材',/素材|图库|图标|配色|壁纸|字体|插图/],
  ['插画与绘图',/绘画|绘图|绘制|矢量|画板/],
  ['图片处理',/抠图|图片|修图|图像|照片|看图/],
  ['文件与同步',/传输|文件|同步|压缩|网盘|下载器/],
  ['账号与安全',/密码|安全|加密|身份验证|杀毒|隐私/],
  ['浏览与隐私',/浏览器|浏览网页/],
  ['设备管理',/硬件|卸载|电脑|磁盘|系统优化|设备|桌面|驱动|投屏/],
  ['棋牌策略',/棋|牌|塔防|策略|模拟经营|放置|经营/],
  ['休闲益智',/数独|解谜|益智|拼图|猜|消除|方块/],
  ['游戏平台',/游戏平台|模组|游戏商店|游戏库/],
  ['动作竞速',/赛车|射击|动作|跑酷|竞速|格斗/],
  ['习惯与专注',/专注|番茄|习惯|打字/],
  ['实用工具',/工具箱|效率|工具集|二维码/],
];
const fallback={productivity:'日常效率',design:'设计工具',learning:'综合学习',development:'开发辅助',media:'影音工具',system:'系统辅助',gaming:'休闲游戏'};
const generic=new Set(['开源','免费','中文','Android','Windows','Linux','macOS','iOS','软件','网站','工具','游戏','在线','免注册']);
const key=r=>r.official_url||r.url;
const tags=r=>{try{return JSON.parse(r.tags||'[]')}catch{return []}};
function info(row){
  const f=facts[key(row)]||{};
  const classify=text=>rules.find(([,pattern])=>pattern.test(text.toLowerCase()))?.[0];
  const sub=f.sub||classify(row.name+' '+row.tags)||classify(row.summary)||fallback[row.category_slug]||'其他工具';
  return {sub,open:!!f.open,guest:!!f.guest,zh:!!f.zh,image:f.image,caption:f.caption,source:f.source};
}
function index(q,type){
  return q.all("SELECT r.id,r.type,r.name,r.summary,r.platform,r.tags,r.url,r.official_url,r.pricing_type,c.slug category_slug FROM resources r LEFT JOIN categories c ON c.id=r.category_id WHERE r.status='published' AND r.deleted_at IS NULL"+(type?' AND r.type=?':''),...(type?[type]:[]))
    .map(r=>({...r,...info(r)}));
}
function facets(q,type){
  const groups=new Map();
  for(const r of index(q,type)){
    const k=r.category_slug+'|'+r.sub;
    if(!groups.has(k))groups.set(k,{category:r.category_slug,name:r.sub,count:0});
    groups.get(k).count++;
  }
  return [...groups.values()].sort((a,b)=>b.count-a.count);
}
function related(q,base){
  const name=info(base).sub;
  const terms=tags(base).filter(t=>!generic.has(t));
  const urls=new Set([key(base)]);
  return index(q).filter(r=>r.id!==base.id).map(r=>{
    const common=tags(r).filter(t=>terms.includes(t));
    const same=r.sub===name && !Object.values(fallback).includes(name);
    const score=(same?15:0)+common.length*6+(r.category_slug===base.category_slug?3:0)+(r.platform&&base.platform===r.platform?2:0);
    return {id:r.id,url:key(r),score,reason:same?name:common[0]};
  }).filter(x=>x.reason).sort((a,b)=>b.score-a.score||a.id-b.id)
    .filter(x=>{if(urls.has(x.url))return false;urls.add(x.url);return true}).slice(0,3);
}
module.exports={info,index,facets,related};
