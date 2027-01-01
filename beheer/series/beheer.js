// Beheert content/series.json. Alles wat je invult blijft als concept in deze browser
// tot je publiceert; dan gaan tekst en nieuwe foto's in een keer naar GitHub.
(() => {
  const CONTENT_PATH = 'content/series.json';
  const DRAFT = 'machiel-series-concept';
  const GITHUB = 'machiel-actueel-github'; // gedeeld met beheer/actueel
  const DEFAULT_GITHUB = { owner: 'mchlmchl312', repo: 'name', branch: 'main' };
  const ROOT = '../../';
  const DOC = [['year', 'Jaar'], ['technique', 'Techniek'], ['size', 'Formaat']];
  const EXAMPLE = { year: 'bijv. 2026', technique: 'bijv. Olieverf op doek', size: 'bijv. 50 × 50 cm' };
  const $ = (id) => document.getElementById(id);

  let data = { version: 1, series: [] };
  let baseSha = null; // versie op GitHub waar dit concept op gebaseerd is
  let dirty = false;
  let busy = false;
  let selected = null;
  let onlyTodo = false;

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== ''));
    return node;
  }
  const clean = (value) => (typeof value === 'string' ? value.trim() : '');
  const number = (work) => Number(work.id.match(/(\d+)$/)?.[1] || 0);
  const serie = () => data.series.find((item) => item.id === selected) || data.series[0];
  const missing = (owner, work) => DOC.filter(([key]) => !clean(work[key]) && !clean(owner[key])).map(([, label]) => label.toLowerCase());
  const slugify = (value) => String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  /* ---------- nieuwe foto's: in IndexedDB tot ze gepubliceerd zijn ---------- */
  const images = (() => {
    const opened = new Promise((resolve, reject) => {
      const request = indexedDB.open('machiel-series', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('images');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('Deze browser kan geen concepten met foto\'s bewaren.'));
    });
    const run = async (mode, action) => {
      const db = await opened;
      return new Promise((resolve, reject) => {
        const transaction = db.transaction('images', mode);
        const request = action(transaction.objectStore('images'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error('Foto bewaren is niet gelukt.'));
      });
    };
    return {
      get: (path) => run('readonly', (store) => store.get(path)),
      put: (path, blob) => run('readwrite', (store) => store.put(blob, path)),
      keys: () => run('readonly', (store) => store.getAllKeys()),
      clear: () => run('readwrite', (store) => store.clear()),
    };
  })();

  let pending = new Set(); // paden van foto's die nog niet op GitHub staan
  const local = new Map(); // net gepubliceerd: de website heeft ze soms pas na een paar minuten
  function picture(path) {
    const img = el('img', { alt: '', loading: 'lazy', decoding: 'async' });
    if (local.has(path)) img.src = local.get(path);
    else if (pending.has(path)) images.get(path).then((blob) => { if (blob) img.src = URL.createObjectURL(blob); });
    else img.src = /^https?:/.test(path) ? path : ROOT + path.split('/').map(encodeURIComponent).join('/');
    return img;
  }

  async function resize(bitmap, max, quality) {
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Foto verkleinen is niet gelukt.'))), 'image/jpeg', quality));
  }

  let counter = 0;
  async function addImage(owner, file) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      throw new Error(`${file.name} kan niet worden gelezen. Bewaar de foto als JPG of PNG en probeer het opnieuw.`);
    }
    const stem = `${slugify(file.name.replace(/\.[^.]+$/, '')) || 'foto'}-${Date.now()}${counter++}`;
    const src = `series/werken/${owner.id}/${stem}.jpg`;
    const thumb = `series/thumbs/${owner.id}/${stem}.jpg`;
    const ratio = Math.round((bitmap.width / bitmap.height) * 100) / 100;
    const [large, small] = await Promise.all([resize(bitmap, 2000, 0.87), resize(bitmap, 600, 0.78)]);
    bitmap.close();
    await images.put(src, large);
    await images.put(thumb, small);
    pending.add(src).add(thumb);
    return { src, thumb, r: ratio };
  }

  /* ---------- concept ---------- */
  function setStatus(text) { $('status').textContent = text; }

  function notice(text, actions = []) {
    $('notice').hidden = !text;
    $('noticeText').textContent = text || '';
    $('noticeActions').replaceChildren(...actions.map(([label, run]) => {
      const button = el('button', { type: 'button', className: 'secondary', textContent: label });
      button.addEventListener('click', () => { notice(''); run(); });
      return button;
    }));
  }

  function showState() {
    $('publish').disabled = busy || !dirty;
    $('discard').hidden = !dirty;
    if (!busy) setStatus(dirty ? 'Concept bewaard in deze browser, nog niet gepubliceerd.' : 'Alles is gepubliceerd.');
  }

  function changed() {
    dirty = true;
    try {
      localStorage.setItem(DRAFT, JSON.stringify({ baseSha, data }));
    } catch {
      notice('Het concept kan niet in deze browser worden bewaard. Publiceer voordat je deze pagina sluit.');
    }
    showState();
  }

  async function clearDraft() {
    localStorage.removeItem(DRAFT);
    await images.clear();
    pending = new Set();
    dirty = false;
  }

  /* ---------- scherm ---------- */
  function field(target, key, label, options = {}) {
    const input = el(options.rows ? 'textarea' : 'input', { value: target[key] || '', placeholder: options.placeholder || '' });
    if (options.rows) input.rows = options.rows;
    input.addEventListener('input', () => {
      if (input.value.trim()) target[key] = input.value; else delete target[key];
      changed();
      options.after?.();
    });
    return el('label', { className: options.wide ? 'wide' : '' }, label, input);
  }

  function check(target, label, after) {
    const input = el('input', { type: 'checkbox', checked: target.visible !== false });
    input.addEventListener('change', () => {
      if (input.checked) delete target.visible; else target.visible = false;
      changed();
      after();
    });
    return el('label', { className: 'check' }, input, label);
  }

  function renderList() {
    $('seriesList').replaceChildren(...data.series.map((item) => {
      const ready = item.works.filter((work) => !missing(item, work).length).length;
      const button = el('button', { type: 'button', className: item.visible === false ? 'off' : '' }, item.title || 'Zonder titel', el('small', { textContent: `${ready} van ${item.works.length}`, title: 'Volledig gedocumenteerd' }));
      if (item === serie()) button.setAttribute('aria-current', 'true');
      button.addEventListener('click', () => { selected = item.id; render(); window.scrollTo(0, 0); });
      return el('li', {}, button);
    }));
  }

  function move(list, item, direction) {
    const from = list.indexOf(item);
    const to = from + direction;
    if (to < 0 || to >= list.length) return false;
    list.splice(from, 1);
    list.splice(to, 0, item);
    changed();
    return true;
  }

  function nextNumber(owner) {
    return Math.max(0, ...owner.works.map(number)) + 1;
  }
  const workId = (owner, n) => `${owner.id}-${String(n).padStart(2, '0')}`;

  function renderItem(owner, work) {
    const item = el('article', { className: 'item' });
    const todo = el('span');
    const heading = el('strong');
    const refresh = () => {
      const open = missing(owner, work);
      heading.textContent = clean(work.title) || `${owner.title} ${number(work)}`;
      todo.className = open.length ? 'todo' : 'done';
      todo.textContent = open.length ? `Nog invullen: ${open.join(', ')}` : 'Gedocumenteerd';
      item.classList.toggle('off', work.visible === false);
    };
    const update = () => { refresh(); renderList(); };

    const redraw = () => item.replaceWith(renderItem(owner, work));
    const extra = el('div', { className: 'extra' }, ...work.images.slice(1).map((photo) => {
      const button = el('button', { type: 'button', title: 'Maak hoofdfoto', ariaLabel: 'Maak hoofdfoto' }, picture(photo.thumb || photo.src));
      button.addEventListener('click', () => {
        work.images = [photo, ...work.images.filter((other) => other !== photo)];
        changed();
        redraw();
      });
      return button;
    }));
    const upload = el('input', { type: 'file', accept: 'image/*', multiple: true });
    upload.addEventListener('change', () => guard(async () => {
      for (const file of [...upload.files]) work.images.push(await addImage(owner, file));
      changed();
      redraw();
    }, 'Foto verwerken…'));
    const photoTools = [el('label', { className: 'add-photo' }, '+ Foto toevoegen', upload)];
    if (work.images.length > 1) {
      const drop = el('button', { type: 'button', className: 'text', textContent: 'Hoofdfoto weghalen' });
      drop.addEventListener('click', () => { work.images.shift(); changed(); redraw(); });
      photoTools.push(drop);
    }

    const arrows = [['↑', -1, 'Omhoog'], ['↓', 1, 'Omlaag']].map(([sign, direction, label]) => {
      const button = el('button', { type: 'button', className: 'secondary', textContent: sign, ariaLabel: label });
      button.addEventListener('click', () => {
        const neighbour = direction < 0 ? item.previousElementSibling : item.nextElementSibling;
        if (!neighbour || !move(owner.works, work, direction)) return;
        if (direction < 0) neighbour.before(item); else neighbour.after(item);
        button.focus();
      });
      return button;
    });
    const first = el('button', { type: 'button', className: 'text', textContent: 'Vooraan' });
    first.addEventListener('click', () => { if (move(owner.works, work, -owner.works.indexOf(work))) item.parentElement.prepend(item); });

    const target = el('select', { ariaLabel: 'Verplaats naar andere serie' }, el('option', { value: '', textContent: 'Verplaats naar…' }),
      ...data.series.filter((other) => other !== owner).map((other) => el('option', { value: other.id, textContent: other.title })));
    target.addEventListener('change', () => {
      const other = data.series.find((candidate) => candidate.id === target.value);
      if (!other) return;
      owner.works.splice(owner.works.indexOf(work), 1);
      work.id = workId(other, nextNumber(other));
      other.works.unshift(work);
      changed();
      render();
      setStatus(`Verplaatst naar ${other.title}.`);
    });
    const remove = el('button', { type: 'button', className: 'text', textContent: 'Verwijderen' });
    remove.addEventListener('click', () => {
      const index = owner.works.indexOf(work);
      owner.works.splice(index, 1);
      changed();
      render();
      notice(`${heading.textContent} is uit de serie gehaald.`, [['Ongedaan maken', () => { owner.works.splice(index, 0, work); changed(); render(); }]]);
    });

    item.append(
      el('div', { className: 'photo' }, picture(work.images[0].thumb || work.images[0].src), extra, ...photoTools),
      el('div', {},
        el('div', { className: 'item-top' }, heading, todo),
        el('div', { className: 'fields' },
          field(work, 'title', 'Titel', { wide: true, placeholder: `${owner.title} ${number(work)}`, after: update }),
          ...DOC.map(([key, label]) => field(work, key, label, { placeholder: clean(owner[key]) ? `${owner[key]} (van serie)` : EXAMPLE[key], after: update })),
          field(work, 'note', 'Notitie', { wide: true, rows: 2, placeholder: 'Materiaal, aanleiding, tentoonstelling' })),
        el('div', { className: 'actions' }, check(work, 'Zichtbaar', refresh), ...(onlyTodo ? [] : [...arrows, first]), target, remove)));
    refresh();
    return item;
  }

  function renderLinks(owner) {
    const input = el('textarea', { rows: 2, value: (owner.links || []).map((link) => `${link.label} | ${link.href}`).join('\n') });
    input.addEventListener('input', () => {
      owner.links = input.value.split('\n').map((line) => line.split('|').map((part) => part.trim())).filter(([label, href]) => label && href).map(([label, href]) => ({ label, href }));
      changed();
    });
    return el('label', { className: 'wide' }, 'Links, per regel: naam | adres', input);
  }

  let seriesOpen = false;
  function render() {
    renderList();
    const owner = serie();
    if (!owner) { $('main').replaceChildren(el('p', { textContent: 'Nog geen series. Maak er links een aan.' })); return; }
    const title = el('h1', { textContent: owner.title });
    const items = el('div', {});
    const fill = () => {
      const list = onlyTodo ? owner.works.filter((work) => missing(owner, work).length) : owner.works;
      items.replaceChildren(...(list.length ? list.map((work) => renderItem(owner, work)) : [el('p', { className: 'hint', textContent: owner.works.length ? 'Alles in deze serie is gedocumenteerd.' : 'Deze serie heeft nog geen werken. Voeg hierboven foto\'s toe.' })]));
    };

    const upload = el('input', { type: 'file', accept: 'image/*', multiple: true });
    const drop = el('label', { className: 'drop' }, 'Nieuwe werken toevoegen', el('span', { textContent: 'Kies of sleep foto\'s. Elke foto wordt een werk en komt vooraan in de serie.' }), upload);
    const addFiles = (files) => guard(async () => {
      const added = [];
      try {
        for (const [index, file] of files.entries()) {
          setStatus(`Foto ${index + 1} van ${files.length} verwerken…`);
          added.push({ id: workId(owner, nextNumber(owner) + added.length), images: [await addImage(owner, file)] });
        }
      } finally {
        if (added.length) { owner.works.unshift(...added); changed(); render(); }
      }
    }, 'Foto\'s verwerken…');
    upload.addEventListener('change', () => addFiles([...upload.files]));
    drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (event) => {
      event.preventDefault();
      drop.classList.remove('over');
      addFiles([...event.dataTransfer.files]);
    });

    const settings = el('details', { className: 'panel', open: seriesOpen }, el('summary', { textContent: 'Over deze serie en gegevens voor alle werken' }),
      el('p', { className: 'hint', textContent: 'Jaar, techniek en formaat die je hier invult gelden voor elk werk waar dat veld leeg is.' }),
      el('div', { className: 'grid' },
        field(owner, 'title', 'Naam van de serie', { after: () => { title.textContent = owner.title || ''; renderList(); } }),
        field(owner, 'subtitle', 'Thema'),
        field(owner, 'context', 'Plaats in PTP / UNE', { placeholder: 'bijv. Pressure / Now' }),
        ...DOC.map(([key, label]) => field(owner, key, `${label} (hele serie)`, { placeholder: EXAMPLE[key], after: () => { renderList(); } })),
        field(owner, 'intro', 'Introductie', { wide: true, rows: 3 }),
        renderLinks(owner)),
      check(owner, 'Serie tonen op de website', renderList));
    settings.addEventListener('toggle', () => { seriesOpen = settings.open; });
    // Na het invullen van seriegegevens kloppen de meldingen per werk weer.
    settings.addEventListener('change', () => {
      // Een nieuwe serie krijgt een adres dat bij de naam past, zolang er nog geen werken in zitten.
      const id = slugify(owner.title);
      if (!owner.works.length && /^serie\d+$/.test(owner.id) && id && !data.series.some((item) => item.id === id)) {
        owner.id = id;
        selected = id;
        changed();
      }
      renderList();
      fill();
    });

    const tools = el('div', { className: 'tools' }, ...[['Serie omhoog', -1], ['Serie omlaag', 1]].map(([label, direction]) => {
      const button = el('button', { type: 'button', className: 'text', textContent: label });
      button.addEventListener('click', () => { if (move(data.series, owner, direction)) renderList(); });
      return button;
    }));
    if (!owner.works.length) {
      const remove = el('button', { type: 'button', className: 'text', textContent: 'Lege serie verwijderen' });
      remove.addEventListener('click', () => { data.series.splice(data.series.indexOf(owner), 1); selected = null; changed(); render(); });
      tools.append(remove);
    }

    const filter = el('input', { type: 'checkbox', checked: onlyTodo });
    filter.addEventListener('change', () => { onlyTodo = filter.checked; fill(); });

    $('main').replaceChildren(el('div', { className: 'head' }, title, tools), settings, drop, el('label', { className: 'check' }, filter, 'Toon alleen werken waar nog iets ontbreekt'), items);
    fill();
  }

  /* ---------- GitHub ---------- */
  function github() {
    try {
      const stored = JSON.parse(localStorage.getItem(GITHUB) || 'null');
      return stored?.token ? { ...DEFAULT_GITHUB, ...stored } : null;
    } catch {
      return null;
    }
  }

  async function api(path, options = {}) {
    const settings = github();
    const response = await fetch(`https://api.github.com/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/${path}`, {
      method: options.method || 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${settings.token}`, 'X-GitHub-Api-Version': '2022-11-28' },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const error = new Error(response.status === 401 || response.status === 403
        ? 'GitHub weigert de toegangssleutel. Maak een nieuwe sleutel met Contents: read and write en vul die in bij GitHub koppelen.'
        : `GitHub meldt: ${body.message || response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  const decode = (base64) => new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\s/g, '')), (char) => char.charCodeAt(0)));
  const toBase64 = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('Foto lezen is niet gelukt.'));
    reader.readAsDataURL(blob);
  });

  // Hetzelfde kenmerk dat git aan een bestand geeft, zodat ook zonder koppeling te zien is welke versie dit is.
  async function gitSha(text) {
    const body = new TextEncoder().encode(text);
    const head = new TextEncoder().encode(`blob ${body.length}\0`);
    const bytes = new Uint8Array(head.length + body.length);
    bytes.set(head);
    bytes.set(body, head.length);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-1', bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  async function online() {
    const settings = github();
    if (settings) {
      const file = await api(`contents/${CONTENT_PATH}?ref=${encodeURIComponent(settings.branch)}`);
      return { sha: file.sha, data: JSON.parse(decode(file.content)) };
    }
    const response = await fetch(`${ROOT}${CONTENT_PATH}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('De series konden niet worden geladen.');
    const text = await response.text();
    return { sha: await gitSha(text), data: JSON.parse(text) };
  }

  // Een werk per regel: zo blijft in GitHub goed te zien wat er veranderd is.
  function serialize() {
    const blocks = data.series.map(({ works, ...rest }) => {
      const lines = Object.entries(rest).map(([key, value]) => `      ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
      const list = works.map((work) => `        ${JSON.stringify(work)}`).join(',\n');
      lines.push(`      "works": [${list ? `\n${list}\n      ` : ''}]`);
      return `    {\n${lines.join(',\n')}\n    }`;
    });
    return `{\n  "version": 1,\n  "series": [\n${blocks.join(',\n')}\n  ]\n}\n`;
  }

  async function publish(overwrite = false) {
    if (!github()) {
      $('github').open = true;
      $('token').focus();
      throw new Error('Vul eerst bij GitHub koppelen de toegangssleutel in.');
    }
    const branch = encodeURIComponent(github().branch);
    setStatus('Online versie controleren…');
    const ref = await api(`git/ref/heads/${branch}`);
    const head = ref.object.sha;
    const live = await api(`contents/${CONTENT_PATH}?ref=${head}`);
    if (!overwrite && baseSha && live.sha !== baseSha) {
      notice('De online versie is veranderd nadat je aan dit concept begon, bijvoorbeeld op een ander apparaat. Er is niets gepubliceerd.', [
        ['Mijn concept toch publiceren', () => guard(() => publish(true), 'Publiceren…')],
        ['Online versie laden, concept weggooien', () => guard(discard, 'Laden…')],
      ]);
      return;
    }

    const used = data.series.flatMap((item) => item.works.flatMap((work) => work.images.flatMap((photo) => [photo.src, photo.thumb]))).filter((path) => pending.has(path));
    const tree = [];
    for (const [index, path] of used.entries()) {
      setStatus(`Foto's uploaden, ${Math.round((index / used.length) * 100)}%`);
      const blob = await images.get(path);
      if (!blob) throw new Error(`De foto ${path.split('/').pop()} staat niet meer in deze browser. Voeg hem opnieuw toe.`);
      const uploaded = await api('git/blobs', { method: 'POST', body: { content: await toBase64(blob), encoding: 'base64' } });
      tree.push({ path, mode: '100644', type: 'blob', sha: uploaded.sha });
      local.set(path, URL.createObjectURL(blob));
    }
    setStatus('Publiceren…');
    const content = serialize();
    const json = await api('git/blobs', { method: 'POST', body: { content, encoding: 'utf-8' } });
    tree.push({ path: CONTENT_PATH, mode: '100644', type: 'blob', sha: json.sha });
    const parent = await api(`git/commits/${head}`);
    const newTree = await api('git/trees', { method: 'POST', body: { base_tree: parent.tree.sha, tree } });
    const commit = await api('git/commits', { method: 'POST', body: { message: 'Update series', tree: newTree.sha, parents: [head] } });
    await api(`git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit.sha } });

    baseSha = json.sha;
    await clearDraft();
    render();
    notice('Gepubliceerd. De website toont de nieuwe versie meestal binnen een paar minuten.');
  }

  async function discard() {
    const fresh = await online();
    await clearDraft();
    ({ data, sha: baseSha } = fresh);
    render();
  }

  async function guard(action, text) {
    if (busy) return;
    busy = true;
    $('publish').disabled = true;
    setStatus(text);
    try {
      await action();
    } catch (error) {
      notice(error instanceof TypeError ? 'Geen verbinding. Je concept is bewaard; probeer het later opnieuw.' : error.message);
    } finally {
      busy = false;
      showState();
    }
  }

  /* ---------- knoppen en start ---------- */
  $('publish').addEventListener('click', () => guard(() => publish(), 'Publiceren…'));
  $('discard').addEventListener('click', () => notice('Alle wijzigingen en nieuwe foto\'s die je nog niet hebt gepubliceerd gaan weg.', [
    ['Concept weggooien', () => guard(discard, 'Laden…')],
    ['Bewaren', () => {}],
  ]));
  $('addSeries').addEventListener('click', () => {
    const taken = new Set(data.series.map((item) => item.id));
    let n = data.series.length + 1;
    while (taken.has(`serie${n}`)) n++;
    data.series.push({ id: `serie${n}`, title: 'Nieuwe serie', works: [] });
    selected = `serie${n}`;
    seriesOpen = true;
    changed();
    render();
  });
  function fillGithub() {
    const settings = github() || DEFAULT_GITHUB;
    ['owner', 'repo', 'branch', 'token'].forEach((key) => { $(key).value = settings[key] || ''; });
    $('github').open = !github();
  }
  $('saveGithub').addEventListener('click', () => {
    const settings = Object.fromEntries(['owner', 'repo', 'branch', 'token'].map((key) => [key, $(key).value.trim() || DEFAULT_GITHUB[key] || '']));
    if (!settings.token) { notice('Vul de toegangssleutel in.'); return; }
    localStorage.setItem(GITHUB, JSON.stringify(settings));
    fillGithub();
    setStatus('Koppeling opgeslagen in deze browser.');
  });

  async function start() {
    fillGithub();
    const stored = JSON.parse(localStorage.getItem(DRAFT) || 'null');
    if (stored?.data) {
      ({ data, baseSha } = stored);
      pending = new Set(await images.keys());
      dirty = true;
    } else {
      ({ data, sha: baseSha } = await online());
    }
    render();
    showState();
  }
  start().catch((error) => {
    $('main').replaceChildren(el('p', { textContent: 'De series konden niet worden geladen. Controleer de verbinding en ververs de pagina.' }));
    notice(error.message);
  });
})();
