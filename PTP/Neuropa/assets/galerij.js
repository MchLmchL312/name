(() => {
  'use strict';
  const works = JSON.parse(document.getElementById('work-data').textContent);
  const cards = [...document.querySelectorAll('.work')];
  // Schud eenmaal per opening; het raster en de beeldnavigatie delen deze volgorde.
  for (let i = works.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [works[i], works[j]] = [works[j], works[i]];
  }
  const cardsById = new Map(cards.map(card => [card.dataset.id, card]));
  const fragment = document.createDocumentFragment();
  works.forEach(work => fragment.appendChild(cardsById.get(work.id)));
  document.querySelector('.grid').appendChild(fragment);
  const rememberOrder = order => {
    try { sessionStorage.setItem('kunstarchief-volgorde', JSON.stringify(order.map(work => work.id))); }
    catch { /* De galerij blijft bruikbaar als lokale opslag is uitgeschakeld. */ }
  };
  rememberOrder(works);
  const dialog = document.getElementById('lightbox');
  const image = document.getElementById('large-image');
  const status = document.getElementById('image-status');
  const close = document.getElementById('close');
  const group = works;
  let current = null;
  let lastFocus = null;
  let pointerStart = null;
  const label = work => `Kunstwerk ${works.indexOf(work) + 1}`;
  const updateHash = id => {
    const url = new URL(location.href);
    url.hash = id || '';
    history.replaceState(null, '', url);
  };
  function render(work) {
    current = work;
    const index = group.findIndex(w => w.id === work.id);
    document.getElementById('viewer-title').textContent = 'Kunstwerk';
    document.getElementById('viewer-count').textContent = `${index + 1} / ${group.length}`;
    image.alt = label(work);
    image.width = work.width;
    image.height = work.height;
    image.style.visibility = 'hidden';
    status.hidden = false;
    status.textContent = 'Afbeelding laden…';
    image.src = work.image;
    updateHash(work.id);
    if (group[index+1]) {
      const preload = new Image();
      preload.src = group[index+1].image;
    }
  }
  function show(work) {
    if (typeof dialog.showModal !== 'function') {
      location.href = `werken/${work.id}.html`;
      return;
    }
    rememberOrder(group);
    if (!dialog.open) {
      lastFocus = document.activeElement;
      dialog.showModal();
      document.body.style.overflow = 'hidden';
    }
    render(work);
  }
  function move(delta) {
    const index = group.findIndex(w => w.id === current.id);
    if (group[index+delta]) render(group[index+delta]);
  }
  function hide() { if (dialog.open) dialog.close(); }
  image.addEventListener('load', () => { status.hidden = true; image.style.visibility = ''; });
  image.addEventListener('error', () => { status.hidden = false; status.textContent = 'De afbeelding kon niet worden geladen. Gebruik de werkpagina hieronder.'; });
  document.querySelectorAll('.work-link').forEach(link => link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    const work = works.find(w => w.id === link.dataset.work);
    if (work) show(work);
  }));
  close.addEventListener('click', hide);
  dialog.addEventListener('close', () => {
    document.body.style.overflow = '';
    updateHash(null);
    if (lastFocus && lastFocus.isConnected) lastFocus.focus({preventScroll: true});
  });
  dialog.addEventListener('keydown', event => {
    if (['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) event.preventDefault();
    if (event.key === 'ArrowLeft') move(-1);
    if (event.key === 'ArrowRight') move(1);
    if (event.key === 'Home') render(group[0]);
    if (event.key === 'End') render(group[group.length-1]);
  });
  image.addEventListener('pointerdown', event => { pointerStart = {x:event.clientX,y:event.clientY}; });
  image.addEventListener('pointerup', event => {
    if (!pointerStart) return;
    const dx = event.clientX-pointerStart.x, dy = event.clientY-pointerStart.y;
    if (Math.abs(dx)>60 && Math.abs(dx)>Math.abs(dy)*1.5) move(dx<0 ? 1 : -1);
    pointerStart = null;
  });
  image.addEventListener('pointercancel', () => { pointerStart = null; });
  function openHash() {
    const work = works.find(w => `#${w.id}` === location.hash);
    if (work) show(work);
    else hide();
  }
  window.addEventListener('hashchange', openHash);
  openHash();
  if (location.hash.startsWith('#kaart-')) {
    document.getElementById(location.hash.slice(1))?.scrollIntoView({block: 'center'});
  }
})();
