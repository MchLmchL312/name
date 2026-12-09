(() => {
  'use strict';
  const current = document.body.dataset.work;
  const fallback = JSON.parse(document.getElementById('work-order').textContent);
  const known = new Set(fallback);
  let order = fallback;
  try {
    const saved = JSON.parse(sessionStorage.getItem('kunstarchief-volgorde'));
    if (Array.isArray(saved) && saved.length > 0 && saved.includes(current) &&
        new Set(saved).size === saved.length && saved.every(id => known.has(id))) {
      order = saved;
    }
  } catch { /* Zonder opslag geldt de vaste HTML-volgorde. */ }
  const position = order.indexOf(current);
  if (position < 0) return;
  document.addEventListener('keydown', event => {
    const target = event.key === 'ArrowLeft' ? order[position - 1] :
      event.key === 'ArrowRight' ? order[position + 1] : null;
    if (target && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      location.href = `${target}.html`;
    }
  });
})();
