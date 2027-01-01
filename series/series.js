// Toont de series uit content/series.json. Bijhouden gaat via beheer/series/.
// #flag opent een serie, #flag-07 opent een werk, ?concept toont het concept uit de beheerpagina.
(() => {
  const ROOT = '../';
  const STRIP = 9; // aantal beelden per serie in het overzicht
  const FIELDS = [['year', 'Jaar'], ['technique', 'Techniek'], ['size', 'Formaat']];
  const $ = (id) => document.getElementById(id);
  const main = $('main');
  const dialog = $('work');
  const draft = new URLSearchParams(location.search).has('concept');
  let series = [];
  let view = 'beeld';
  let shown = null; // de serie die nu in beeld is, of null voor het overzicht
  let current = null; // { serie, index } van het geopende werk

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== ''));
    return node;
  }

  // Paden in de JSON gelden vanaf de hoofdmap van de site; bestandsnamen kunnen spaties en haakjes hebben.
  function url(path) {
    if (/^https?:\/\//.test(path)) return path;
    return ROOT + String(path).split('/').map(encodeURIComponent).join('/');
  }
  const linkUrl = (href) => (/^https?:\/\//.test(href) ? href : ROOT + href.replace(/^[a-z]+:/i, ''));

  // De beheerpagina bewaart nog niet gepubliceerde foto's in deze browser.
  let draftImage = async () => null;
  function setImage(img, path) {
    img.src = url(path);
    if (draft) draftImage(path).then((blob) => { if (blob) img.src = URL.createObjectURL(blob); });
    return img;
  }

  const clean = (value) => (typeof value === 'string' ? value.trim() : '');
  const number = (work) => Number(work.id.match(/(\d+)$/)?.[1] || 0);
  const name = (serie, work) => clean(work.title) || `${serie.title} ${number(work)}`;
  // Wat bij het werk leeg is, komt van de serie.
  const value = (serie, work, key) => clean(work[key]) || clean(serie[key]);
  const images = (count) => `${count} ${count === 1 ? 'beeld' : 'beelden'}`;

  function years(serie) {
    const all = serie.works.map((work) => value(serie, work, 'year')).join(' ').match(/\b(19|20)\d\d\b/g);
    if (!all) return '';
    const sorted = all.sort();
    return sorted[0] === sorted.at(-1) ? sorted[0] : `${sorted[0]}–${sorted.at(-1)}`;
  }

  function docList(rows) {
    const filled = rows.filter(([, text]) => text);
    return filled.length ? el('dl', {}, ...filled.map(([label, text]) => el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: text })))) : null;
  }

  function thumb(serie, work, eager) {
    return setImage(el('img', { alt: name(serie, work), loading: eager ? 'eager' : 'lazy', decoding: 'async' }), work.images[0].thumb || work.images[0].src);
  }

  function renderOverview() {
    shown = null;
    document.title = 'Series | Machiel van Soest';
    main.replaceChildren(
      el('ul', { className: 'index' }, ...series.map((serie) => el('li', {}, el('a', { href: `#${serie.id}` }, serie.title, el('small', { textContent: serie.works.length }))))),
      ...series.map((serie, row) => {
        const strip = el('div', { className: 'strip' }, ...serie.works.slice(0, STRIP).map((work) => {
          const link = el('a', { href: `#${work.id}` }, thumb(serie, work, row < 2));
          link.style.aspectRatio = work.images[0].r || 1;
          return link;
        }));
        if (serie.works.length > STRIP) strip.append(el('a', { className: 'more', href: `#${serie.id}`, textContent: `Alle ${images(serie.works.length)}` }));
        return el('section', { className: 'row' },
          el('div', {},
            el('h2', {}, el('a', { href: `#${serie.id}`, textContent: serie.title })),
            serie.subtitle ? el('p', { textContent: serie.subtitle }) : null,
            el('p', { textContent: [years(serie), serie.context, images(serie.works.length)].filter(Boolean).join(' · ') }),
            el('a', { className: 'open', href: `#${serie.id}`, textContent: 'Bekijk serie' })),
          strip);
      }));
  }

  function renderWorks(serie) {
    const list = view === 'lijst';
    return el('ul', { className: `works${list ? ' list' : ''}` }, ...serie.works.map((work, index) => {
      const facts = FIELDS.map(([key]) => value(serie, work, key));
      const details = list
        ? facts.map((text) => el('span', { textContent: text }))
        // Onder een beeld alleen wat voor dit werk zelf is ingevuld; de rest staat al boven de serie.
        : [el('span', { textContent: FIELDS.map(([key]) => clean(work[key])).filter(Boolean).join(', ') })];
      return el('li', {}, el('a', { href: `#${work.id}` },
        el('div', { className: 'pic' }, thumb(serie, work, index < 8)),
        el('strong', { textContent: name(serie, work) }), ...details));
    }));
  }

  function renderSerie(serie) {
    shown = serie;
    document.title = `${serie.title} | Series | Machiel van Soest`;
    const at = series.indexOf(serie);
    const prev = series[at - 1];
    const next = series[at + 1];
    const works = el('div', {}, renderWorks(serie));
    const toggle = el('div', { className: 'view', role: 'group', ariaLabel: 'Weergave' }, ...['beeld', 'lijst'].map((mode) => {
      const button = el('button', { type: 'button', textContent: mode === 'beeld' ? 'Beeld' : 'Lijst', ariaPressed: String(view === mode) });
      button.addEventListener('click', () => {
        view = mode;
        toggle.querySelectorAll('button').forEach((other) => { other.ariaPressed = String(other === button); });
        works.replaceChildren(renderWorks(serie));
      });
      return button;
    }));
    main.replaceChildren(
      el('div', { className: 'serie-nav' },
        el('a', { href: '#', textContent: '← Alle series' }),
        el('span', {},
          prev ? el('a', { href: `#${prev.id}`, textContent: `← ${prev.title}` }) : null,
          next ? el('a', { href: `#${next.id}`, textContent: `${next.title} →` }) : null)),
      el('div', { className: 'serie-head' },
        el('div', {},
          el('h1', { textContent: serie.title }),
          serie.intro ? el('p', { className: 'lead', textContent: serie.intro }) : null,
          serie.links?.length ? el('div', { className: 'links' }, ...serie.links.map((link) => el('a', { href: linkUrl(link.href), textContent: link.label }))) : null),
        docList([
          ['Thema', clean(serie.subtitle)],
          ['PTP / UNE', clean(serie.context)],
          ['Jaar', years(serie) || clean(serie.year)],
          ['Techniek', clean(serie.technique)],
          ['Formaat', clean(serie.size)],
          ['Aantal', images(serie.works.length)],
        ])),
      toggle, works);
  }

  function showWork(serie, index) {
    current = { serie, index };
    const work = serie.works[index];
    const title = name(serie, work);
    const big = $('workImage');
    const show = (photo) => {
      big.removeAttribute('src');
      big.alt = photo.caption ? `${title}, ${photo.caption}` : title;
      setImage(big, photo.src);
    };
    show(work.images[0]);
    $('workCount').textContent = `${serie.title}, ${index + 1} van ${serie.works.length}`;
    const photos = work.images.length > 1 ? el('div', { className: 'photos' }, ...work.images.map((photo, i) => {
      const button = el('button', { type: 'button', ariaPressed: String(i === 0), ariaLabel: photo.caption || `Foto ${i + 1}` }, setImage(el('img', { alt: '' }), photo.thumb || photo.src));
      button.addEventListener('click', () => {
        photos.querySelectorAll('button').forEach((other) => { other.ariaPressed = String(other === button); });
        show(photo);
      });
      return button;
    })) : null;
    $('workDoc').replaceChildren(...[
      el('h2', { textContent: title }),
      docList([...FIELDS.map(([key, label]) => [label, value(serie, work, key)]), ['Notitie', clean(work.note)], ['Serie', serie.title], ['Nummer', String(number(work))]]),
      photos,
    ].filter(Boolean));
    if (!dialog.open) dialog.showModal();
    document.title = `${title} | Series | Machiel van Soest`;
  }

  function step(direction) {
    const { serie, index } = current;
    const next = (index + direction + serie.works.length) % serie.works.length;
    // Vervangen in plaats van toevoegen: de terugknop gaat zo in een keer terug naar de serie.
    history.replaceState(history.state, '', `#${serie.works[next].id}`);
    showWork(serie, next);
  }

  function closeWork() {
    location.hash = current.serie.id;
  }

  function route() {
    const id = decodeURIComponent(location.hash.slice(1));
    const serie = series.find((item) => item.id === id) || series.find((item) => item.works.some((work) => work.id === id));
    const index = serie ? serie.works.findIndex((work) => work.id === id) : -1;
    const changed = shown !== (serie || null) || !main.querySelector('.index, .serie-head');
    if (changed) {
      if (serie) renderSerie(serie); else renderOverview();
      window.scrollTo(0, 0);
    }
    if (index >= 0) {
      showWork(serie, index);
    } else {
      if (dialog.open) dialog.close();
      current = null;
      document.title = `${serie ? `${serie.title} | ` : ''}Series | Machiel van Soest`;
    }
  }

  function openDraftImages() {
    const opened = new Promise((resolve) => {
      const request = indexedDB.open('machiel-series', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('images');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
    return async (path) => {
      const db = await opened;
      if (!db) return null;
      return new Promise((resolve) => {
        const request = db.transaction('images').objectStore('images').get(path);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => resolve(null);
      });
    };
  }

  async function load() {
    if (draft) {
      const stored = JSON.parse(localStorage.getItem('machiel-series-concept') || 'null');
      if (stored?.data) {
        draftImage = openDraftImages();
        $('draftBar').hidden = false;
        return stored.data;
      }
    }
    const response = await fetch(`${ROOT}content/series.json`, { cache: 'no-cache' });
    if (!response.ok) throw new Error('Series niet beschikbaar');
    return response.json();
  }

  $('workPrev').addEventListener('click', () => step(-1));
  $('workNext').addEventListener('click', () => step(1));
  $('workClose').addEventListener('click', closeWork);
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); closeWork(); });
  dialog.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
  });
  let touchX = null;
  const stage = dialog.querySelector('.work-stage');
  stage.addEventListener('touchstart', (event) => { touchX = event.touches.length === 1 ? event.touches[0].clientX : null; }, { passive: true });
  stage.addEventListener('touchend', (event) => {
    if (touchX === null) return;
    const moved = event.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(moved) > 50) step(moved > 0 ? -1 : 1);
  });

  load().then((data) => {
    series = data.series
      .filter((serie) => serie.visible !== false)
      .map((serie) => ({ ...serie, works: serie.works.filter((work) => work.visible !== false && work.images?.length) }))
      .filter((serie) => serie.works.length);
    window.addEventListener('hashchange', route);
    route();
  }).catch(() => { $('message').textContent = 'De series konden niet worden geladen. Ververs de pagina om het opnieuw te proberen.'; });
})();
