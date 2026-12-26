// Avoid fetching the 3D runtime on small screens and data-saving devices.
const simple = matchMedia('(max-width: 760px), (prefers-reduced-motion: reduce)').matches ||
  navigator.connection?.saveData || (navigator.deviceMemory && navigator.deviceMemory < 4);
if (!simple) {
  const start = () => import('./effects/island.js').catch(()=>{});
  if ('requestIdleCallback' in window) requestIdleCallback(start, {timeout:1600});
  else setTimeout(start,350);
} else document.body.classList.add('simple-grid');
