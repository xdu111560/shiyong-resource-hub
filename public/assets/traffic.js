(() => {
  if (navigator.doNotTrack==='1' || navigator.globalPrivacyControl || window.top!==window.self) return;
  const match=location.pathname.match(/^\/resources\/(\d+)\/?$/);
  const resource=match?Number(match[1]):null;
  if (!resource && !/^\/(?:software|websites|saved|about|ai|submit|friends|c\/[\w-]+)?\/?$/.test(location.pathname)) return;
  const params=new URLSearchParams(location.search);
  let ref='';
  try {
    const u=new URL(document.referrer);
    if(u.host!==location.host) ref=u.hostname;
  } catch {}
  function send(event,extra={}) {
    return fetch('/api/traffic',{method:'POST',keepalive:true,referrerPolicy:'origin',
      headers:{'content-type':'application/json','x-sy-traffic':'1'},
      body:JSON.stringify({event,resource,...extra})}).catch(()=>{});
  }
  let started;
  function begin(){
    if (!document.hidden && !started) started=send('page',{channel:params.get('utm_source'),ref,width:screen.width});
  }
  begin();
  document.addEventListener('visibilitychange',begin);
  let last=Date.now(), previous='';
  for(const evt of ['pointerdown','keydown','scroll','focus']) window.addEventListener(evt,()=>{last=Date.now()},{passive:true});
  setInterval(()=>{if(started && !document.hidden && Date.now()-last<90000)send('active')},60000);
  window.addEventListener('sy:result',({detail})=>{
    const term=detail.term?.trim()||'';
    if (!term) {previous='';return;}
    if (!started || term===previous || term.length>36 || /[@:/]|\d{5}|密码|令牌|邮箱|密钥|token/i.test(term))return;
    previous=term;
    started.then(()=>send('search',{term,empty:detail.empty}));
  });
  function trackClick(e){
    const link=e.target.closest?.('a.resource-official,a[data-official-id]');
    if(link && /^https?:/.test(link.protocol) && e.button<=1)send('out',{resource:Number(link.dataset.officialId)||resource});
  }
  document.addEventListener('click',trackClick,true);
  document.addEventListener('auxclick',trackClick,true);
})();
