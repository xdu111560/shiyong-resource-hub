(() => {
  const root=document.querySelector('#traffic');
  const labels={source:'首次访问来源',device:'设备类型',os:'操作系统',browser:'浏览器',screen:'屏幕宽度 · 像素',apps:'软件浏览排行',web:'网站浏览排行',out:'官方入口点击',saved:'新增收藏 · 仍在收藏',query:'热门搜索',miss:'无结果搜索'};
  let period=7, timer, sequence=0, api;
  const node=(tag,text='',cls='')=>{
    const e=document.createElement(tag);
    e.className=cls;e.textContent=text;return e;
  };
  function button(text,action){
    const e=node('button',text);
    e.type='button';e.onclick=action;return e;
  }
  function card(title){
    const box=node('article','','tr-card');
    box.append(node('h3',title));return box;
  }
  function chart(data){
    const box=card('访问趋势');
    const series=data.trend;
    const note=node('p',period===1?'蓝色为每小时首次到访的浏览器，绿色为浏览次数':'蓝色为每日访客 UV，绿色为浏览次数 PV','tr-note');
    box.append(note);
    const svg=(tag,attrs,text)=>{
      const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
      for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,v);
      if(text!=null)el.textContent=text;return el;
    };
    const width=window.innerWidth<600?340:850;
    const plot=svg('svg',{viewBox:'0 0 '+width+' 210',role:'img','aria-label':'访客与浏览次数，下方可展开具体数据'});
    const max=Math.max(4,Math.ceil(Math.max(...series.map(i=>i.pv))/4)*4);
    const x=i=>43+i*(width-72)/(series.length-1);
    const y=n=>174-n*152/max;
    const table=node('details');
    table.append(node('summary','逐'+(period===1?'小时':'日')+'查看数据'));
    for(let i=0;i<=4;i++){
      const v=max*i/4;
      plot.append(svg('line',{x1:41,x2:width-22,y1:y(v),y2:y(v),stroke:'#e1e9f7'}),svg('text',{x:34,y:y(v)+4,'text-anchor':'end'},v));
    }
    const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',hourCycle:'h23'}).format(new Date()));
    const available=(p,i)=>period===1?i<=hour:!!data.first && p.label>=data.first;
    for (const [key,color] of [['pv','#098679'],['uv','#325ee6']]){
      const points=series.map((v,i)=>available(v,i)?x(i)+','+y(v[key]):'').filter(Boolean);
      if(points.length)plot.append(svg('polyline',{points:points.join(' '),fill:'none',stroke:color,'stroke-width':2.6,'stroke-linejoin':'round'}));
      series.forEach((v,i)=>{
        if(!available(v,i))return;
        const point=svg('circle',{cx:x(i),cy:y(v[key]),r:series.length>30?2:3.6,fill:color});
        point.append(svg('title',{},v.label+' · UV '+v.uv+' / PV '+v.pv));plot.append(point);
      });
    }
    series.forEach((v,i)=>{
      const label=period===1?v.label+':00':v.label.slice(5);
      if(i===series.length-1 || (i%Math.ceil(series.length/(width<500?4:8))===0 && i<series.length-2))
        plot.append(svg('text',{x:x(i),y:198,'text-anchor':'middle'},label));
      if(available(v,i))table.append(node('p',label+'　访客 '+v.uv+'　浏览 '+v.pv));
    });
    box.append(plot,table);
    return box;
  }
  function rank(title,list){
    const box=card(title);
    if (!list.length)box.append(node('p','暂无符合条件的数据','tr-note'));
    const ol=node('ol');
    for(const row of list){
      const li=node('li');
      const bar=node('progress');bar.max=list[0].n;bar.value=row.n;bar.setAttribute('aria-hidden','true');
      li.append(node('span',row.label),node('strong',row.n),bar);ol.append(li);
    }
    box.append(ol);return box;
  }
  function campaign(){
    const box=card('推广链接');
    const input=node('input'),url=node('input');
    input.placeholder='例如 zhihu_01';input.maxLength=24;input.setAttribute('aria-label','推广标记');
    url.readOnly=true;url.setAttribute('aria-label','推广网址');
    const tip=node('p','用不同标记区分每篇文章，勿填写个人信息','tr-note');
    const copy=button('复制链接',async()=>{
      try{await navigator.clipboard.writeText(url.value);tip.textContent='链接已复制';}
      catch{url.select();tip.textContent='已选中链接，请手动复制';}
    });
    input.oninput=()=>{
      const v=input.value.trim().toLowerCase();
      const ok=/^[a-z][a-z0-9_-]{0,23}$/.test(v);
      copy.disabled=!ok;url.value=ok?location.origin+'/?utm_source='+v:'';
      tip.textContent=ok?'当日首次到访会归入「推广 · '+v+'」':'字母开头，可含数字、下划线、短横线，最多 24 位';
    };
    copy.disabled=true;
    box.append(tip,input,url,copy);return box;
  }
  function mount(){
    const header=node('div','','tr-head');
    header.append(node('h2','访问概况'),node('span','北京时间 · 每分钟刷新','tr-note'));
    const actions=node('div','','tr-controls');
    for(const d of [1,7,30,90]){
      const b=button(d===1?'今天':d+' 天',()=>{period=d;refresh();});
      b.dataset.days=d;actions.append(b);
    }
    actions.append(button('刷新',()=>refresh()));
    const info=node('p','','tr-note');info.id='tr-status';info.setAttribute('role','status');
    const summary=node('div','','tr-metrics'), grid=node('div','','tr-grid');
    const trend=node('div');trend.id='tr-trend';
    const foot=node('p','访客按当日匿名浏览器去重，近 5 分钟有活动计为活跃。顶部数字固定为今天，时间范围作用于下方趋势与排行。来源按当天首次访问归类，缺失来源不代表直接输入网址。官方入口点击不等于下载成功。搜索仅展示近 30 天内所选时段出现至少两次的过滤后词条。','tr-note');
    root.replaceChildren(header,summary,actions,info,trend,grid,foot);
    grid.append(campaign());
    for (const k of Object.keys(labels))grid.append(node('div','','tr-'+k));
  }
  async function refresh(auto=false){
    const ticket=++sequence;
    const status=root.querySelector('#tr-status');
    for(const b of root.querySelectorAll('[data-days]'))b.setAttribute('aria-pressed',String(+b.dataset.days===period));
    if(!auto)status.textContent='正在读取统计…';
    try{
      const data=await api('/traffic?days='+period);
      if(ticket!==sequence)return;
      const metrics=[['今日访客 UV',data.today.uv],['今日浏览 PV',data.today.pv],['近 5 分钟活跃',data.active],['今日新建身份',data.joined]];
      root.querySelector('.tr-metrics').replaceChildren(...metrics.map(([k,v])=>{
        const tile=card(k);tile.append(node('strong',v.toLocaleString()));return tile;
      }));
      const trend=root.querySelector('#tr-trend');
      const open=trend.querySelector('details')?.open;
      trend.replaceChildren(chart(data));if(open)trend.querySelector('details').open=true;
      for(const [k,v] of Object.entries(data.ranks)){
        const slot=root.querySelector('.tr-'+k);
        const pos=slot.querySelector('ol')?.scrollTop||0;
        slot.replaceChildren(rank(labels[k],v));slot.querySelector('ol').scrollTop=pos;
      }
      status.textContent=data.today.label+' · '+(data.first?'当前记录从 '+data.first+' 开始':'等待首次有效访问')+' · '+new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai'})+' 更新';
    }catch{if(ticket===sequence)status.textContent='暂时无法读取数据，请刷新重试。';}
  }
  function select(tab,fetcher){
    clearInterval(timer);sequence++;root.replaceChildren();
    if(tab!=='traffic')return;
    api=fetcher;mount();refresh();
    timer=setInterval(()=>{if(!document.hidden)refresh(true)},60000);
  }
  window.SYTraffic={select};
  window.addEventListener('sy:admin-logout',()=>select(''));
})();
