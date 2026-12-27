(() => {
  const svg=document.querySelector('.orbit-pet');
  if(!svg)return;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const head=svg.querySelector('.tabby-head');
  const pupils=svg.querySelector('.tabby-pupils');
  const cat=svg.querySelector('.tabby');
  let frame=0, timer, last=0, point=null, dirty=false;
  let x=0,y=0,tilt=0,tx=0,ty=0,angle=0;

  function animate(now){
    frame=0;
    if(dirty){
      dirty=false;
      tx=ty=angle=0;
      const matrix=cat.getScreenCTM();
      if(point && matrix && matrix.a){
        const {x:px,y:py}=point.matrixTransform(matrix.inverse());
        const dx=px-210,dy=py-153;
        const distance=Math.hypot(dx,dy);
        const scale=1/Math.hypot(distance,110);
        tx=dx*scale*3.2;
        ty=dy*scale*2.4;
        angle=4*Math.tanh(dx/85)*Math.exp(-distance/320);
      }
    }
    const dt=last?Math.min(50,now-last):16;
    last=now;
    const follow=1-Math.exp(-dt/85);
    x+=(tx-x)*follow;
    y+=(ty-y)*follow;
    tilt+=(angle-tilt)*(1-Math.exp(-dt/165));
    if(Math.max(Math.abs(tx-x),Math.abs(ty-y),Math.abs(angle-tilt))>.015){
      frame=requestAnimationFrame(animate);
    }else{
      x=tx;y=ty;tilt=angle;last=0;
    }
    pupils.setAttribute('transform','translate('+x+' '+y+')');
    head.setAttribute('transform','rotate('+tilt+' 210 199)');
  }
  function reset(){
    cancelAnimationFrame(frame);
    frame=last=x=y=tilt=0;
    point=null;
    pupils.removeAttribute('transform');
    head.removeAttribute('transform');
  }
  function look(e){
    if(reduced.matches || e.pointerType==='touch')return;
    point=e.type==='pointerleave'?null:new DOMPoint(e.clientX,e.clientY);
    dirty=true;
    if(!frame)frame=requestAnimationFrame(animate);
  }
  document.addEventListener('pointermove',look);
  const visible=new IntersectionObserver(([entry])=>{
    if(entry.isIntersecting) document.addEventListener('pointermove',look);
    else {document.removeEventListener('pointermove',look);reset();}
  });
  visible.observe(svg);
  document.documentElement.addEventListener('pointerleave',look);
  reduced.addEventListener('change',reset);
  function pet(){
    clearTimeout(timer);
    svg.classList.add('petted');
    timer=setTimeout(()=>svg.classList.remove('petted'),1100);
  }
  svg.addEventListener('click',pet);
})();