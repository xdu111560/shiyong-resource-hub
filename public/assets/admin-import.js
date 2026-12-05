/* Single-link import. All remote strings stay in text/value nodes; no remote HTML. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id), modal=$('link-import-modal');
  if(!modal)return;
  const state={generation:0,controller:null,result:null,candidates:[],token:'',saving:false,uploading:false,savedId:null};
  const platforms={windows:'Windows',android:'Android',macos:'macOS',linux:'Linux',ios:'iOS'};
  const platformControls=Object.entries(platforms).map(([key,label])=>{
    const wrapper=document.createElement('label'),check=document.createElement('input');check.type='checkbox';check.value=key;
    wrapper.append(check,document.createTextNode(label));modal.querySelector('.sy-import-platforms').append(wrapper);
    const row=document.createElement('div');row.className='field';const caption=document.createElement('label'),url=document.createElement('input');
    url.id='import-platform-'+key;url.className='input';url.type='url';url.maxLength=2000;url.placeholder='留空则使用官网入口';caption.htmlFor=url.id;caption.textContent=label+' 独立官方入口（可选）';row.append(caption,url);$('import-platform-links').append(row);
    check.addEventListener('change',()=>{$('import-confirmed').checked=false;sync();});
    url.addEventListener('input',()=>{$('import-confirmed').checked=false;sync();});
    return {key,check,url,row};
  });
  function error(message){$('import-error').textContent=message||'';$('import-error').hidden=!message;}
  function cookie(name){return document.cookie.split('; ').find(v=>v.startsWith(name+'='))?.slice(name.length+1)||'';}
  async function api(path,{method='GET',body,signal,raw}={}){
    const headers={accept:'application/json'};
    if(method!=='GET')headers['x-csrf-token']=decodeURIComponent(cookie('csrf'));
    if(body!==undefined)headers['content-type']=raw||'application/json';
    const r=await fetch('/api/admin'+path,{method,headers,credentials:'same-origin',signal,body:body===undefined?undefined:raw?body:JSON.stringify(body)});
    const data=await r.json();if(!r.ok){const e=new Error(data.error?.message||'请求失败，请重试');e.code=data.error?.code;e.details=data.error?.details;throw e;}return data;
  }
  function discard(tokens){const values=[...new Set(tokens.filter(Boolean))];if(values.length)api('/icons/discard',{method:'POST',body:{tokens:values}}).catch(()=>{});}
  function release(){discard([...state.candidates.map(c=>c.token),state.token]);state.candidates=[];state.token='';}
  function invalidate(){state.generation++;state.controller?.abort();state.controller=null;}
  function sync(){
    const busy=Boolean(state.controller)||state.saving||state.uploading;
    $('import-read').disabled=busy;$('import-read').textContent=state.controller?'正在读取…':state.result?'重新读取':'读取资料';
    $('import-url').disabled=state.saving||state.uploading;
    const ready=Boolean(state.result)&&!busy&&!state.savedId;
    $('import-draft').disabled=!ready;$('import-publish').disabled=!ready||!$('import-confirmed').checked;
    $('import-icon-file').disabled=busy;
    const software=$('import-type').value==='software';$('import-platforms').hidden=!software;
    for(const p of platformControls)p.row.hidden=!software||!p.check.checked;
  }
  function renderIcons(){
    const selected=state.candidates.find(c=>c.token===state.token);
    for(const id of ['import-icon','import-icon-dark']){const img=$(id);img.hidden=!selected;if(selected)img.src=selected.previewUrl;else img.removeAttribute('src');}
    $('import-icon-empty').hidden=Boolean(selected);
    modal.querySelector('.sy-import-icon-row>.hint').textContent=selected?'已预选图标，可展开更换':'暂无图标，可展开上传图片';
    const list=$('import-icons');list.replaceChildren();list.hidden=!state.candidates.length;
    for(const c of state.candidates){
      const button=document.createElement('button');button.type='button';button.className='icon-candidate';button.setAttribute('aria-pressed',String(c.token===state.token));
      const image=document.createElement('img');image.src=c.previewUrl;image.alt='';
      const label=document.createElement('span');label.textContent=`${c.width}×${c.height}${c.recommended?' · 推荐':''}${c.lowResolution?' · 清晰度较低':''}`;
      const source=document.createElement('small');source.textContent=c.sourceUrl?new URL(c.sourceUrl).hostname:'手动上传';button.append(image,label,source);
      button.addEventListener('click',()=>{if(state.saving||state.uploading)return;state.token=c.token;renderIcons();});list.append(button);
    }
  }
  function showDuplicates(items){
    const box=$('import-duplicates');box.replaceChildren();box.hidden=!items.length;
    for(const item of items){const row=document.createElement('div');row.className='sy-import-duplicate';const name=document.createElement('p');name.textContent=`已收录：${item.name}（${item.status==='published'?'已发布':'草稿'}）`;
      const edit=document.createElement('button');edit.type='button';edit.className='btn-line';edit.textContent='查看 / 编辑已有资源';edit.addEventListener('click',()=>{modal.close();window.dispatchEvent(new CustomEvent('sy-import-edit',{detail:{id:item.id}}));});row.append(name,edit);box.append(row);}
  }
  $('btn-link-import').addEventListener('click',()=>{
    if(state.saving)return;invalidate();release();$('link-import-form').reset();state.result=null;state.savedId=null;state.uploading=false;
    $('import-preview').hidden=true;$('import-success').hidden=true;showDuplicates([]);error('');$('import-progress').textContent='读取后先预览，确认保存才会创建资源';
    $('import-icon-options').open=false;$('import-more').open=false;
    for(const p of platformControls){p.check.checked=false;p.url.value='';}renderIcons();sync();modal.showModal();$('import-url').focus();
  });
  modal.addEventListener('close',()=>{invalidate();release();state.result=null;});
  modal.addEventListener('cancel',event=>{if(state.saving){event.preventDefault();$('import-progress').textContent='正在保存，请稍候';}});
  modal.addEventListener('click',event=>{if(state.saving&&event.target.closest('[data-close]')){event.preventDefault();event.stopImmediatePropagation();}},true);
  $('import-url').addEventListener('input',()=>{
    if(state.saving)return;invalidate();state.result=null;state.savedId=null;$('import-preview').hidden=true;$('import-success').hidden=true;showDuplicates([]);error('');$('import-progress').textContent='链接已修改，请重新读取';sync();
  });
  $('import-url').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();if(!$('import-read').disabled)$('import-read').click();}});
  $('import-read').addEventListener('click',async()=>{
    const url=$('import-url').value.trim();if(!/^https?:\/\//i.test(url)){error('请粘贴完整的 HTTP 或 HTTPS 链接');$('import-url').focus();return;}
    invalidate();const generation=state.generation,controller=new AbortController();state.controller=controller;error('');showDuplicates([]);$('import-progress').textContent='正在读取官网资料和图标，最多等待20秒';sync();
    try{
      // Load local choices first: failure must not orphan a completed staging response.
      const categories=await api('/categories',{signal:controller.signal});
      const data=await api('/resources/import-preview',{method:'POST',body:{url},signal:controller.signal});
      if(generation!==state.generation){discard(data.candidates.map(c=>c.token));return;}
      release();state.result=data.resource?data:null;state.savedId=null;
      $('import-success').hidden=true;
      $('import-preview').hidden=!data.resource;
      if(data.duplicates.length){showDuplicates(data.duplicates);$('import-progress').textContent='该资源已经收录，可以直接编辑现有条目';return;}
      const item=data.resource;
      if(item.name)$('import-name').value=item.name;if(item.summary)$('import-summary').value=item.summary;
      $('import-type').value=item.type;$('import-official').value=item.url||item.officialUrl;
      const select=$('import-category');select.replaceChildren(new Option('未分类',''));for(const category of categories.items)select.add(new Option(category.name,String(category.id)));select.value=String(item.categoryId||'');
      for(const p of platformControls){p.check.checked=item.platformLinks.some(l=>l.platform===p.key);p.url.value='';}
      $('import-confirmed').checked=false;$('import-warning').textContent=data.warning.join('；');$('import-source').textContent='资料来源：'+(data.pageUrl||data.inputUrl);
      state.candidates=data.candidates;state.token=data.candidates.find(c=>c.recommended)?.token||data.candidates[0]?.token||'';renderIcons();
      $('import-progress').textContent='资料已读取，请检查名称、简介和官网地址';$('import-name').focus();
    }catch(e){if(generation===state.generation&&e.name!=='AbortError'){error(e.message);$('import-progress').textContent='读取未完成，可以重试；已填写内容仍保留';}}
    finally{if(generation===state.generation){state.controller=null;sync();}}
  });
  $('import-icon-none').addEventListener('click',()=>{if(state.saving||state.uploading)return;state.token='';renderIcons();});
  $('import-icon-pick').addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();$('import-icon-file').click();}});
  $('import-icon-file').addEventListener('change',async()=>{
    const file=$('import-icon-file').files?.[0];if(!file)return;
    if(file.size>2*1024*1024||!/^image\/(png|jpeg|webp)$/i.test(file.type)){error('请选择2MB以内的 PNG、JPEG 或 WebP 图片');$('import-icon-file').value='';return;}
    const generation=state.generation;state.uploading=true;sync();error('');
    try{const data=await api('/icons/stage',{method:'POST',body:await file.arrayBuffer(),raw:file.type});if(generation!==state.generation){discard([data.token]);return;}
      release();state.candidates=[data];state.token=data.token;renderIcons();
    }catch(e){if(generation===state.generation)error(e.message);}finally{if(generation===state.generation){state.uploading=false;sync();}$('import-icon-file').value='';}
  });
  for(const id of ['import-type','import-official'])$(id).addEventListener('input',()=>{$('import-confirmed').checked=false;sync();});
  $('import-confirmed').addEventListener('change',sync);
  $('import-edit').addEventListener('click',()=>{const id=state.savedId;modal.close();window.dispatchEvent(new CustomEvent('sy-import-edit',{detail:{id}}));});
  $('link-import-form').addEventListener('submit',async event=>{
    event.preventDefault();if(!state.result||state.controller||state.saving||state.uploading)return;
    const status=event.submitter?.value==='published'?'published':'draft',type=$('import-type').value;
    const name=$('import-name').value.trim(),summary=$('import-summary').value.trim(),official=$('import-official').value.trim();
    if(!name||!summary||!official){error('请补充名称、一句话简介和官网地址后保存');return;}
    const selected=platformControls.filter(p=>p.check.checked).map(p=>({platform:p.key,url:p.url.value.trim()||official}));
    if(type==='software'&&!selected.length){error('请至少选择一个软件平台');$('import-platforms').scrollIntoView({block:'nearest'});return;}
    if(status==='published'&&!$('import-confirmed').checked){error('请先确认资源类型、官网地址及软件平台');return;}
    const payload={type,name,summary,status,categoryId:$('import-category').value||null,description:$('import-description').value,tags:$('import-tags').value,version:type==='software'?$('import-version').value:'',importSource:state.result.inputUrl,importConfirmed:$('import-confirmed').checked};
    if(type==='website')payload.url=official;else{payload.officialUrl=official;payload.platformLinks=selected;}
    if(state.token)payload.iconToken=state.token;
    state.saving=true;sync();error('');$('import-progress').textContent='正在保存资源';
    try{const data=await api('/resources/import',{method:'POST',body:payload});state.savedId=data.resource.id;release();$('import-preview').hidden=true;$('import-success').hidden=false;$('import-success-text').textContent= `${data.resource.name} · ${data.resource.status==='published'?'已发布':'已保存为草稿'}`;$('import-export').href=`/api/admin/resources/${data.resource.id}/export`;$('import-progress').textContent='保存成功';window.dispatchEvent(new Event('sy-import-saved'));
    }catch(e){error(e.message);if(e.code==='IMPORT_DUPLICATE')showDuplicates(e.details?.duplicates||[]);$('import-progress').textContent='保存未完成，请按提示调整后重试';}
    finally{state.saving=false;sync();}
  });
})();
