(() => {
  'use strict';
  const { el, library, visitor } = window.SY;
  const intro = document.querySelector('#ai-intro');
  if (!intro) return;
  const choices = [
    ['compare','工具对比','M3 4h7v16H3zM14 4h7v16h-7zM6 8h1m10 0h1'],
    ['alt','找替代品','M3 7h17l-4-4M21 17H4l4 4'],
    ['kit','装机清单','M3 5h18v12H3zM8 21h8m-4-4v4m-4-10 3 3 5-6'],
    ['pick','为我推荐','M12 21 3 12a5.5 5.5 0 0 1 9-7 5.5 5.5 0 0 1 9 7z'],
    ['learn','操作教程','M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14'],
    ['shot','截图识别','M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M3 12h18'],
    ['web','联网搜索','M20 11a9 9 0 1 1-18 0 9 9 0 1 1 18 0M2 11h18M11 2q-8 9 0 18 8-9 0-18m7 16 4 4'],
  ];
  const prices = { free:'免费', freemium:'部分免费', paid:'付费', unknown:'价格待确认' };
  const action = (text, onclick, cls = '') => el('button', { text, type:'button', onclick, class:cls });
  const note = text => el('p', { class:'lab-note', text });
  const field = (text, input) => el('label', { class:'lab-field' }, [el('span',{text}),input]);
  const select = values => el('select', {}, values.map(([value,text]) => el('option',{value,text})));
  const form = el('div',{class:'lab-content'});
  const title = el('h2',{id:'lab-heading'});
  const dlg = el('dialog', { class:'tool-lab', 'aria-labelledby':'lab-heading' }, [
    el('header',{},[title,action('关闭',()=>dlg.close())]),form,
  ]);
  document.body.append(dlg);
  let ticket = 0;
  let rows = [];
  let owner;
  dlg.addEventListener('close',()=>{ ticket++; form.replaceChildren(); });
  visitor.onChange(() => {
    if (dlg.open && visitor.current()?.publicId !== owner) dlg.close();
  });
  const icon = path => {
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg'), line=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    line.setAttribute('d',path);
    svg.append(line);
    return svg;
  };
  const launcher = el('div',{class:'lab-launch'},choices.map(([id,label,path])=>{
    const b=action(label,()=>open(id));
    b.prepend(icon(path));
    return b;
  }));
  if (!new URLSearchParams(location.search).get('resource')) {
    const examples = [
      'Mac 上有什么离线录音转文字软件？',
      'Windows 上剪视频，哪款免费又没有水印？',
      '安卓手机和电脑怎么互传文件？',
      '想背英语单词，有哪些工具能提醒我复习？',
      'LM Studio 和 Ollama 怎么选？',
      '怎么给图片去背景？',
    ];
    const input = document.querySelector('#ai-text');
    let last = '';
    const sample = action('随机一问', () => {
      if (input.readOnly) return;
      if (!input.value.trim() || input.value === last) {
        const pool = examples.filter(item => item !== last);
        last = pool[Math.floor(Math.random() * pool.length)];
        input.value = last;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      input.focus();
    });
    sample.prepend(icon('M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3ZM8 8h.6M12 12h.6M16 16h.6M8 16h.6M16 8h.6'));
    launcher.append(sample);
    document.querySelector('#ai-presets').replaceWith(launcher);
  }
  const tools = action('工具箱',()=>open('menu'),'lab-trigger');
  document.querySelector('#ai-device-toggle').after(tools);
  const normalize = s=>String(s).toLowerCase().replace(/\s+/g,'');
  const supports = (r,os)=>!os || library.links(r).some(p=>p.platform===os);
  const platform = r=>r.type==='website'?'网页':library.platformText(r)||'平台待确认';
  const money = r=>prices[r.pricing?.type]||prices.unknown;
  const link = r=>el('a',{href:'/resources/'+r.id,text:r.name});
  const card = (r,why)=>el('article',{},[link(r),note([platform(r),money(r),why].filter(Boolean).join(' · ')),el('p',{text:r.summary})]);
  const input = placeholder=>el('input',{type:'search',placeholder,maxlength:60,autocomplete:'off'});
  function ask(question,id) {
    const url=new URL('/ai',location.origin);
    if(id) url.searchParams.set('resource',id);
    try { sessionStorage.setItem('sy-lab-question',JSON.stringify({question,id:id||0})); }
    catch {
      const box=document.querySelector('#ai-text');
      dlg.close();box.value=question;box.dispatchEvent(new Event('input'));box.focus();return;
    }
    location.assign(url.href);
  }
  let draft;
  try { draft=sessionStorage.getItem('sy-lab-question'); } catch {}
  if (draft) {
    sessionStorage.removeItem('sy-lab-question');
    try {
      const data=JSON.parse(draft);
      if ((Number(new URLSearchParams(location.search).get('resource'))||0)===data.id) {
        const box=document.querySelector('#ai-text');
        box.value=data.question;
        box.dispatchEvent(new Event('input'));
        box.focus();
      }
    } catch {}
  }
  async function open(mode) {
    if (['web','shot','pick'].includes(mode) && !visitor.current()) {
      if(dlg.open) dlg.close();
      visitor.requireIdentity('登录后即可使用这项功能');
      return;
    }
    const current=++ticket;
    owner=visitor.current()?.publicId;
    title.textContent=choices.find(x=>x[0]===mode)?.[1]||'工具箱';
    form.replaceChildren();
    if (!dlg.open) dlg.showModal();
    if(mode==='menu') {
      form.append(el('div',{class:'lab-launch'},choices.map(([id,name,path])=>{
        const b=action(name,()=>open(id));b.prepend(icon(path));return b;
      })));
      return;
    }
    const out=el('div',{class:'lab-results','aria-live':'polite'});
    if(mode==='web') return web(out,current);
    try {
      form.append(note('正在读取拾用目录…'));
      const list=[];
      for(let page=1; ;page++){
        const data=await library.call('/resources?pageSize=50&page='+page);
        if(ticket!==current)return;
        list.push(...data.items);
        if(page>=data.totalPages || !data.items.length)break;
      }
      rows=[...new Map(list.map(r=>[r.id,r])).values()].sort((a,b)=>a.name.localeCompare(b.name,'zh'));
      form.replaceChildren();
      if(mode==='shot') return shot(out,current);
      if(mode==='kit') return kit(out);
      if(mode==='pick') {
        const data=await library.call('/visitor/favorite-ids');
        if(ticket===current) recommend(out,rows.filter(r=>data.ids.map(Number).includes(r.id)));
        return;
      }
      const selected=[];
      const query=input('输入名称，例如 Shotcut');
      const chips=el('div',{class:'lab-chips'});
      const options=el('div',{class:'lab-options'});
      const render=()=>{
        chips.replaceChildren(...selected.map((r,i)=>action(r.name+' ×',()=>{selected.splice(i,1);render();})));
        options.replaceChildren(...rows.filter(r=>normalize(r.name).includes(normalize(query.value))&&!selected.includes(r))
          .map(r=>action(r.name,()=>{
            if(mode!=='compare') selected.length=0;
            if(selected.length>=3)return;
            selected.push(r);query.value='';render();
          })));
        if(!options.childElementCount)options.append(note('没有找到，试试产品英文名'));
        options.hidden=selected.length===(mode==='compare'?3:1);
        query.hidden=options.hidden;
        out.replaceChildren();
        if(mode==='compare'&&selected.length>1) compare(out,selected);
        if(mode==='alt'&&selected.length) recommend(out,selected);
        if(mode==='learn'&&selected.length) learn(out,selected[0]);
      };
      query.oninput=render;
      form.append(note(mode==='compare'?'选择 2–3 款工具，点击已选名称可移除':'选择一个网站或应用，点击已选名称可更换'),chips,query,options,out);
      render();query.focus();
    }catch{if(ticket===current)form.replaceChildren(note('目录读取失败，请稍后再试'));}
  }

  function compare(out,list){
    const table=el('table');
    table.append(el('thead',{},[el('tr',{},[el('th',{text:'项目'}),...list.map(r=>el('th',{},[link(r)]))])]));
    const body=el('tbody');
    for(const [name,value] of [['平台',platform],['价格',r=>r.pricing?.note||money(r)],['用途',r=>r.summary],['适合谁',r=>r.audience],['限制',r=>r.limitations]]){
      body.append(el('tr',{},[el('th',{text:name}),...list.map(r=>el('td',{text:value(r)||'未注明'}))]));
    }
    table.append(body);
    out.append(el('div',{class:'lab-scroll',tabindex:0},[table]),action('继续问 AI 怎么选',()=>ask('请比较'+list.map(r=>r.name).join('、')+'，按适用场景说明怎么选。'),'lab-primary'));
  }

  const groups=[
    /视频剪辑|视频编辑|视频剪切|剪视频/,/传文件|文件传输|文件同步|互传/,/白板|流程图|思维导图/,/笔记|知识库/,
    /远程桌面|远程控制|远程协助/,/录屏|屏幕录制/,/截图|截屏/,/浏览器/,/音乐播放|视频播放|媒体播放/,
    /文本编辑|代码编辑|编程环境|代码开发/,/图像编辑|修图|图片处理|绘画/,/大模型客户端|AI 客户端|AI 对话|本地大模型|本地模型/,
    /下载器|下载工具|多线程下载/,/语音合成|文字转语音/,/压缩包|解压/,/密码管理/,/PDF/,/终端模拟|命令行终端/,
    /启动盘|启动 U 盘/,/游戏商店|游戏平台/,/设计素材|视频素材/,/图标库|组件库|UI 组件/,
  ];
  const describe=r=>[r.name,...(r.tags||[]),r.summary.slice(0,32)].join(' ');
  const tags=r=>(r.tags||[]).filter(t=>!/免费|开源|跨平台|效率工具|软件|^AI$|^Windows$|^安卓$/i.test(t));
  function filters(){
    const os=select([['','不限平台'],...Object.entries(library.labels)]);
    const free=el('input',{type:'checkbox'});
    return {os,free,bar:el('div',{class:'lab-filters'},[field('平台',os),el('label',{},[free,el('span',{text:'仅免费'})])])};
  }
  function recommend(out,seed){
    const personal=title.textContent==='为我推荐';
    const {os,free,bar}=filters();
    const result=el('div');
    if(personal){
      form.append(note(seed.length?'根据你收藏的 '+seed.length+' 项资源推荐，已排除收藏过的工具':'还没有收藏？先选一个用途试试。收藏后会自动参考你的喜好。'),out);
    }
    const interest=select([['','全部用途'],...Array.from(new Set(rows.map(r=>r.category?.name).filter(Boolean))).map(x=>[x,x])]);
    if(personal)bar.prepend(field('分类',interest));
    out.append(bar,result);
    function update(){
      const ranked=[];
      for(const r of rows){
        if(seed.includes(r)||!supports(r,os.value)||(free.checked&&r.pricing?.type!=='free')||
          (interest.value&&r.category?.name!==interest.value))continue;
        let score=0,reason='';
        for(const s of seed){
          const common=tags(r).filter(t=>tags(s).includes(t));
          const match=groups.find(g=>g.test(describe(s))&&g.test(describe(r)));
          const category=r.category?.name&&r.category.name===s.category?.name;
          const points=common.length*5+(match?8:0)+(category?1:0);
          if(!points || (!personal && !common.length && (!match || r.type !== s.type)))continue;
          score+=points;
          if(!reason||match) reason=(personal?'与收藏的 '+s.name+' 同属':'相近用途 · ')+(common[0]||match?.exec(describe(r))[0]||r.category.name);
        }
        if(score||!seed.length)ranked.push({r,score,reason:reason||r.category?.name});
      }
      result.replaceChildren(...ranked.sort((a,b)=>b.score-a.score||b.r.id-a.r.id).slice(0,6).map(x=>card(x.r,x.reason)));
      if(!result.childElementCount)result.append(note('当前条件下没有合适的资源，可放宽筛选或试试联网搜索'));
    }
    bar.onchange=update;update();
  }
  function kit(out){
    const os=select([['windows','Windows'],['macos','macOS'],['linux','Linux']]);
    const profiles={
      '日常办公':[/SumatraPDF|Calibre|Stirling-PDF/,/思源笔记|AFFiNE/,/PowerToys|CopyQ/,/LocalSend|Syncthing/],
      '编程开发':[/Zed|Notepad\+\+|PyCharm/,/Lazygit/,/Bruno/,/DBeaver/,/Tabby|Windows Terminal/],
      '影音创作':[/Shotcut/,/Krita/,/OBS Studio/,/Audacity/,/HandBrake/],
    };
    const goal=select(Object.keys(profiles).map(x=>[x,x]));
    const controls=el('div',{class:'lab-filters'},[field('系统',os),field('主要用途',goal)]);
    form.append(controls,note('按需勾选，复制清单后可逐项查看安装说明。部分工具可能收费。'),out);
    function update(){
      const list=[/Google Chrome|谷歌浏览器|Chrome 浏览器/,/KeePassXC/, ...profiles[goal.value]];
      const picks=list.map(re=>rows.find(r=>re.test(r.name)&&supports(r,os.value))).filter(Boolean);
      const checks=picks.map(()=>el('input',{type:'checkbox',checked:true}));
      out.replaceChildren(...picks.map((r,i)=>el('article',{},[checks[i],link(r),note(money(r)+' · '+r.summary)])));
      checks.forEach((c,i)=>c.setAttribute('aria-label',picks[i].name));
      if(!picks.length)return out.append(note('该系统暂无匹配的装机工具'));
      const copy=action('复制清单',async()=>{
        const lines=picks.filter((r,i)=>checks[i].checked).map(r=>r.name+' '+location.origin+'/resources/'+r.id);
        if(!lines.length){copy.textContent='请先勾选工具';return;}
        try{await navigator.clipboard.writeText(lines.join('\n'));copy.textContent='已复制 '+lines.length+' 项';}
        catch{out.append(el('textarea',{readonly:true,text:lines.join('\n')}));}
      },'lab-primary');
      out.append(copy);
    }
    controls.onchange=update;update();
  }
  function learn(out,r){
    const target=input('例如：导出透明背景图片');
    const level=select([['第一次使用','新手入门'],['已有基础','进阶操作']]);
    const os=select([['','通用'],...library.links(r).map(x=>[x.platform,library.labels[x.platform]])]);
    out.append(el('div',{class:'lab-filters'},[field('熟悉程度',level),field('平台',os)]),field('想完成什么？',target),
      action('生成教程提问',()=>ask('我'+level.value+r.name+'，'+(os.value?'系统是'+library.labels[os.value]+'，':'')+'想要'+(target.value.trim()||'完成第一次使用')+'。请按步骤说明操作、如何判断成功和常见错误。',r.id),'lab-primary'),
      note('问题将填入新对话，确认后点击发送。'));
  }
  function web(out,current){
    const term=input('例如：LocalSend 或视频剪辑');
    const search=action('搜索',async()=>{
      if(!term.value.trim()){term.focus();return;}
      search.disabled=true;out.replaceChildren(note('正在查询外部来源…'));
      try{
        const data=await library.call('/ai/discover',{method:'POST',body:{term:term.value.trim()}});
        if(ticket!==current)return;
        out.replaceChildren(...data.results.map(r=>el('article',{},[
          el('a',{href:r.href,target:'_blank',rel:'noopener noreferrer',text:r.name+' ↗'}),
          note(r.source+' · '+r.detail),el('p',{text:r.summary}),
        ])));
        if(data.missing)out.prepend(note(data.missing+' 暂时不可用'));
        if(!data.results.length)out.append(note('没有找到结果，请更换关键词'));
      }catch(e){out.replaceChildren(note(e.message));}
      finally{search.disabled=false;}
    },'lab-primary');
    term.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)search.click();};
    form.append(note('搜索词将发送至 GitHub 和中国区 App Store。结果来自站外，未经拾用审核。请勿输入个人信息。'),term,search,out);term.focus();
  }
  function shot(out,current){
    const file=el('input',{type:'file',accept:'image/png,image/jpeg,image/webp'});
    const canvas=el('canvas',{hidden:true});
    let blob;
    const send=action('确认发送并识别',async()=>{
      if(!blob)return;
      file.disabled=true;
      send.disabled=true;out.replaceChildren(note('正在识别…'));
      try{
        const res=await fetch('/api/ai/identify',{method:'POST',headers:{'Content-Type':'image/jpeg','x-csrf-token':visitor.state.session?.csrf||''},body:blob});
        const data=await res.json();
        if(ticket!==current)return;
        if(!res.ok)throw Error(data.error?.message||'识别失败');
        if(!data.name)return out.replaceChildren(note('暂时无法判断，请截取包含软件名称和图标的区域'));
        const name=normalize(data.name);
        const hits=rows.filter(r=>normalize(r.name).includes(name)||(r.name.length>2&&name.includes(normalize(r.name))));
        out.replaceChildren(note('可能是 '+data.name+'，请核对识别结果'),...hits.slice(0,3).map(r=>card(r)));
        if(!hits.length)out.append(note('站内暂无同名资源'));
      }catch(e){out.replaceChildren(note(e.message));}
      finally{send.disabled=false;file.disabled=false;}
    },'lab-primary');
    send.disabled=true;
    file.onchange=async()=>{
      send.disabled=true;blob=null;canvas.hidden=true;out.replaceChildren();
      const image=file.files[0];if(!image)return;
      if(!['image/png','image/jpeg','image/webp'].includes(image.type)||image.size>6000000)return out.append(note('请选择 6 MB 以内的 PNG、JPEG 或 WebP 图片'));
      file.disabled=true;
      try{
        const bitmap=await createImageBitmap(image);
        const scale=Math.min(1,1400/Math.max(bitmap.width,bitmap.height));
        canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
        blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.82));
        if(!blob||blob.size>950*1024)throw Error();
        canvas.hidden=false;send.disabled=false;
      }catch{out.append(note('无法处理图片，请先裁剪后重试'));}
      finally{file.disabled=false;}
    };
    form.append(note('请遮住账号、密钥和私人对话。确认后会把预览图发送给第三方 AI 识别。拾用不保存图片，不扣备用次数。'),file,canvas,send,out);
  }
})();
