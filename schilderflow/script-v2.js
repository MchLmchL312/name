/* ==========================================================================
   Schilder Flow — foto-analyse voor schilders. Volledig client-side.
   Tools: Kleur · Waarden (value study) · Temperatuur · Vorm · Notan
   ========================================================================== */

(() => {
  "use strict";

  const MAX_DIM = 640; // werkresolutie
  const EXPORT_DIM = 2000; // langste zijde van een geëxporteerd beeld (nooit groter dan de foto zelf)

  /* ---------------------- DOM ---------------------- */
  const photoInput = document.getElementById("photo-input");
  const dropzone = document.getElementById("dropzone");
  const uploadSection = document.getElementById("upload-section");
  const workspace = document.getElementById("workspace");
  const thumb = document.getElementById("thumb");
  const changePhotoBtn = document.getElementById("change-photo");
  const headerPhoto = document.getElementById("header-photo");
  const pageTitle = document.getElementById("page-title");
  const sourceCanvas = document.getElementById("source-canvas");
  const sourceCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });

  let srcData = null;      // Uint8ClampedArray van de originele (geschaalde) foto
  let W = 0, H = 0;
  let S = 1;               // maat ten opzichte van de werkresolutie; alleen tijdens het exporteren groter dan 1
  let groot = null;        // tijdens het exporteren: hier zet paint() het resultaat in plaats van op het scherm
  let bronBeeld = null;    // de geladen foto op volle grootte (voor het exporteren)
  let smoothCache = {};    // "none"|"subtle"|"strong" -> Uint8ClampedArray
  let labCache = {};       // "none"|"subtle"|"strong" -> {L,a,b} Float32Arrays
  const rendered = {};     // tool -> laatst getekende ImageData (voor vergelijk/export)
  const paintedFor = {};   // tool -> srcData waarvoor het laatst getekend is (Alle stappen)
  let sourceFile = null;   // het geladen bestand zelf (gaat als 00-bron mee in Alle stappen)

  /* ---------------------- Algemene helpers ---------------------- */

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  const rgbToHex = (r, g, b) =>
    "#" + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");

  const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

  function debounce(fn, wait) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), wait); };
  }

  /* --- sRGB -> CIE Lab (voor de temperatuurkaart) --- */
  const srgbLUT = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    srgbLUT[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  const labF = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

  function rgbToLab(r, g, b) {
    const R = srgbLUT[r], G = srgbLUT[g], B = srgbLUT[b];
    const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
    const y = (R * 0.2126 + G * 0.7152 + B * 0.0722);
    const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
    const fx = labF(x), fy = labF(y), fz = labF(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  /* --- CIE Lab -> sRGB (voor "Kleurtint tonen") ---
     Valt de kleur buiten sRGB, dan gaat alleen de verzadiging (chroma) omlaag:
     lichtheid L* en tint blijven gelijk, dus ook de toonwaarde. */
  const labInvF = t => { const t3 = t * t * t; return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787; };
  const linToSrgb = v => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  const labLin = [0, 0, 0];
  function labToLinear(L, a, b) {
    const fy = (L + 16) / 116;
    const x = labInvF(fy + a / 500) * 0.95047, y = labInvF(fy), z = labInvF(fy - b / 200) * 1.08883;
    labLin[0] = 3.2406 * x - 1.5372 * y - 0.4986 * z;
    labLin[1] = -0.9689 * x + 1.8758 * y + 0.0415 * z;
    labLin[2] = 0.0557 * x - 0.2040 * y + 1.0570 * z;
    return labLin;
  }
  const inGamut = c => c[0] > -1e-4 && c[0] < 1 + 1e-4 && c[1] > -1e-4 && c[1] < 1 + 1e-4 && c[2] > -1e-4 && c[2] < 1 + 1e-4;
  function labToRgb(L, a, b) {
    let c = labToLinear(L, a, b);
    if (!inGamut(c)) {
      let lo = 0, hi = 1;                          // bisectie op de verzadiging
      for (let k = 0; k < 8; k++) {
        const m = (lo + hi) / 2;
        if (inGamut(labToLinear(L, a * m, b * m))) lo = m; else hi = m;
      }
      c = labToLinear(L, a * lo, b * lo);
    }
    return [linToSrgb(clamp(c[0], 0, 1)), linToSrgb(clamp(c[1], 0, 1)), linToSrgb(clamp(c[2], 0, 1))];
  }
  /* Grijswaarde = lichtheid L* uit CIE Lab, in heel Schilder Flow dezelfde maat.
     Intern op een schaal van 0-255 (L* x 2,55), zodat histogrammen en schuifjes
     hetzelfde bereik houden. greyForL geeft het sRGB-grijs met die lichtheid. */
  const lightness255 = (r, g, b) => {
    const Y = 0.2126 * srgbLUT[r] + 0.7152 * srgbLUT[g] + 0.0722 * srgbLUT[b];
    return (Y > 0.008856 ? 116 * Math.cbrt(Y) - 16 : 903.3 * Y) * 2.55;
  };
  const greyForL = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) greyForL[v] = Math.round(linToSrgb(labInvF((v / 2.55 + 16) / 116)));

  /* ---------------------- Verzachten (box blur) ---------------------- */

  function boxBlurPass(src, dst, w, h, r, horizontal) {
    const win = 2 * r + 1;
    const outerN = horizontal ? h : w;
    const innerN = horizontal ? w : h;
    for (let o = 0; o < outerN; o++) {
      for (let c = 0; c < 3; c++) {
        const idxOf = i => (horizontal ? (o * w + i) : (i * w + o)) * 4 + c;
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += src[idxOf(clamp(i, 0, innerN - 1))];
        for (let i = 0; i < innerN; i++) {
          dst[idxOf(i)] = sum / win;
          sum += src[idxOf(clamp(i + r + 1, 0, innerN - 1))] - src[idxOf(clamp(i - r, 0, innerN - 1))];
        }
      }
    }
  }

  function boxBlur(src, w, h, r) {
    if (r <= 0) return src;
    const tmp = new Uint8ClampedArray(src.length);
    const out = new Uint8ClampedArray(src.length);
    boxBlurPass(src, tmp, w, h, r, true);
    boxBlurPass(tmp, out, w, h, r, false);
    for (let i = 3; i < out.length; i += 4) out[i] = 255;
    return out;
  }

  /* Box blur op één kanaal (voor de tekentools). */
  function boxBlur1(src, w, h, r) {
    if (r <= 0) return src;
    const tmp = new Float32Array(src.length);
    const out = new Float32Array(src.length);
    const win = 2 * r + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += src[row + clamp(x, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / win;
        sum += src[row + clamp(x + r + 1, 0, w - 1)] - src[row + clamp(x - r, 0, w - 1)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += tmp[clamp(y, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = sum / win;
        sum += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
      }
    }
    return out;
  }

  function greyBuffer(data) {
    const g = new Float32Array(W * H);
    for (let p = 0, i = 0; p < W * H; p++, i += 4) g[p] = lightness255(data[i], data[i + 1], data[i + 2]);
    return g;
  }

  function smoothRadius(level) {
    const base = Math.max(W, H);
    if (level === "subtle") return Math.max(1, Math.round(base / 320));
    if (level === "strong") return Math.max(2, Math.round(base / 110));
    return 0;
  }

  // Geeft de (eventueel verzachte) bronpixels terug; resultaat wordt gecached.
  function getSource(level) {
    if (!srcData) return null;
    if (smoothCache[level]) return smoothCache[level];
    // groot exporteren: net zo weinig detail als op het scherm, alleen met scherpere randen
    const r = Math.max(smoothRadius(level), groot ? Math.round((S - 1) / 2) : 0);
    let out = r <= 0 ? srcData : boxBlur(srcData, W, H, r);
    if (r > 0) out = boxBlur(out, W, H, Math.max(1, Math.round(r / 2))); // 2e pass ≈ gaussiaans
    smoothCache[level] = out;
    return out;
  }

  /* ---------------------- Clustering ---------------------- */

  const dist2 = (a, b) => {
    const dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
    return dr * dr + dg * dg + db * db;
  };

  function sampleRGB(data, maxSamples) {
    const total = W * H;
    const stride = Math.max(1, Math.floor(total / maxSamples));
    const out = [];
    for (let i = 0; i < total; i += stride) {
      const idx = i * 4;
      out.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
    return out;
  }

  function kMeansRGB(samples, k, iterations = 8) {
    k = Math.min(k, samples.length);
    // vaste startwaarde: dezelfde foto en instellingen geven altijd hetzelfde resultaat
    let zaad = 20261224;
    const willekeurig = () => {
      zaad = (zaad + 0x6D2B79F5) | 0;
      let t = Math.imul(zaad ^ (zaad >>> 15), 1 | zaad);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const centroids = [samples[Math.floor(samples.length / 2)].slice()];
    while (centroids.length < k) {
      let bestIdx = 0, bestDist = -1;
      const tries = Math.min(samples.length, 500);
      for (let t = 0; t < tries; t++) {
        const idx = Math.floor(willekeurig() * samples.length);
        let minD = Infinity;
        for (const c of centroids) { const d = dist2(samples[idx], c); if (d < minD) minD = d; }
        if (minD > bestDist) { bestDist = minD; bestIdx = idx; }
      }
      centroids.push(samples[bestIdx].slice());
    }

    const assign = new Int32Array(samples.length);
    for (let it = 0; it < iterations; it++) {
      for (let i = 0; i < samples.length; i++) {
        let best = 0, bestD = Infinity;
        for (let c = 0; c < centroids.length; c++) {
          const d = dist2(samples[i], centroids[c]);
          if (d < bestD) { bestD = d; best = c; }
        }
        assign[i] = best;
      }
      const sums = centroids.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < samples.length; i++) {
        const c = assign[i], s = sums[c];
        s[0] += samples[i][0]; s[1] += samples[i][1]; s[2] += samples[i][2]; s[3]++;
      }
      for (let c = 0; c < centroids.length; c++) {
        if (sums[c][3] > 0) {
          centroids[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
        }
      }
    }
    const counts = new Array(centroids.length).fill(0);
    for (let i = 0; i < samples.length; i++) counts[assign[i]]++;
    return centroids.map((c, i) => ({ r: c[0], g: c[1], b: c[2], count: counts[i] }));
  }

  /* --- 1D k-means op het luminantie-histogram ("Slim groeperen") --- */
  function kMeans1D(hist, k, iterations = 25) {
    let total = 0;
    for (let i = 0; i < 256; i++) total += hist[i];
    if (total === 0) return [128];

    // start: kwantielen van de verdeling (i.p.v. gelijke stukken van 0-255)
    const centroids = [];
    let cum = 0;
    for (let v = 0; v < 256 && centroids.length < k; v++) {
      cum += hist[v];
      while (centroids.length < k && cum >= ((2 * centroids.length + 1) * total) / (2 * k)) {
        centroids.push(v);
      }
    }
    while (centroids.length < k) centroids.push(255);

    for (let it = 0; it < iterations; it++) {
      centroids.sort((a, b) => a - b);
      const sums = new Float64Array(k), counts = new Float64Array(k);
      let c = 0;
      for (let v = 0; v < 256; v++) {
        if (hist[v] === 0) continue;
        while (c < k - 1 && Math.abs(v - centroids[c + 1]) <= Math.abs(v - centroids[c])) c++;
        sums[c] += v * hist[v];
        counts[c] += hist[v];
      }
      let moved = false;
      for (let i = 0; i < k; i++) {
        if (counts[i] > 0) {
          const nc = sums[i] / counts[i];
          if (Math.abs(nc - centroids[i]) > 0.02) moved = true;
          centroids[i] = nc;
        }
      }
      if (!moved) break;
    }
    return centroids.sort((a, b) => a - b);
  }

  /* ---------------------- Foto laden ---------------------- */

  const melding = document.getElementById("melding");
  let meldingTimer = 0;
  function toonMelding(tekst) {
    melding.textContent = tekst;
    melding.classList.remove("hidden");
    clearTimeout(meldingTimer);
    meldingTimer = setTimeout(() => melding.classList.add("hidden"), 9000);
  }
  const FOTO_FOUT = "Deze foto kan de browser niet openen. Kies een JPG of PNG. Is het een iPhone-foto (HEIC)? Sla die eerst op als JPG.";

  /* De laatste foto blijft in deze browser staan (IndexedDB "schilderflow-analyse"), zodat je verder kunt
     waar je was. Projecten (projecten/) bewaart hem vandaaruit samen met je instellingen. */
  const verderVak = document.getElementById("verder");
  let hersteld = null;                        // het bestand dat uit de opslag komt, hoeft er niet weer in
  function metBewaard(soort, doe) {
    return new Promise((klaar, fout) => {
      const open = indexedDB.open("schilderflow-analyse", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("werk");
      open.onerror = () => fout(open.error);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const tx = db.transaction("werk", soort), vraag = doe(tx.objectStore("werk"));
          tx.oncomplete = () => { db.close(); klaar(vraag.result); };
          tx.onerror = tx.onabort = () => { db.close(); fout(tx.error); };
        } catch (e) { db.close(); fout(e); }
      };
    });
  }
  function bewaarFoto(naam, src) {
    saveSettings();
    metBewaard("readwrite", werk => { werk.put({ naam, src }, "foto"); return werk.put({ naam, t: thumb.src }, "klein"); })
      .then(toonVerder).catch(() => { /* geen opslag */ });
  }
  function toonVerder() {
    return metBewaard("readonly", werk => werk.get("klein")).then(k => {
      verderVak.classList.toggle("hidden", !k);
      if (!k) return;
      verderVak.querySelector("img").src = k.t;
      verderVak.querySelector("b").textContent = k.naam;
    }).catch(() => { /* geen opslag */ });
  }
  function verderMetFoto() {
    return metBewaard("readonly", werk => werk.get("foto")).then(f => {
      if (f) { hersteld = alsBestand(f.src, f.naam); handleFile(hersteld); }
    }).catch(() => { /* geen opslag */ });
  }
  function alsBestand(src, naam) {            // data-URL -> bestand
    const [kop, b64] = src.split(","), bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], naam, { type: kop.slice(5).split(";")[0] || "image/jpeg" });
  }

  function handleFile(file) {
    if (!file) return;
    photoInput.value = "";                    // zo kun je hetzelfde bestand opnieuw kiezen
    if (!file.type.startsWith("image/")) { toonMelding(FOTO_FOUT); return; }
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onerror = () => toonMelding(FOTO_FOUT);
      img.onload = () => {
        melding.classList.add("hidden");
        const scale = Math.min(1, MAX_DIM / Math.max(img.width, img.height));
        W = Math.max(1, Math.round(img.width * scale));
        H = Math.max(1, Math.round(img.height * scale));
        sourceCanvas.width = W;
        sourceCanvas.height = H;
        sourceCtx.fillStyle = "#fff";         // doorzichtige delen (PNG) tellen als wit, niet als zwart
        sourceCtx.fillRect(0, 0, W, H);
        sourceCtx.drawImage(img, 0, 0, W, H);
        srcData = sourceCtx.getImageData(0, 0, W, H).data;
        sourceFile = file;

        bronBeeld = img;
        smoothCache = {};
        labCache = {};
        valueState.dirty = true;
        selectedLevels.clear();
        satSelected.clear();

        thumb.src = sourceCanvas.toDataURL("image/jpeg", 0.85);
        uploadSection.classList.add("hidden");
        workspace.classList.remove("hidden");
        headerPhoto.classList.remove("hidden");
        document.body.classList.add("has-photo");
        if (view !== "analyse") showView("analyse");
        setTitle(activeTab);
        drawOriginals();
        renderActiveTab();
        renderAllThumbs();
        if (file !== hersteld) bewaarFoto(file.name, e.target.result);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  /* Bovenste tabbladen: Foto-analyse | Gereedschap */
  const toolsSection = document.getElementById("tools-section");
  const theorySection = document.getElementById("theory-section");
  let view = "analyse";
  function showView(v) {
    view = v;
    document.querySelectorAll(".top-tab").forEach(b => b.classList.toggle("active", b.dataset.view === v));
    const tools = v !== "analyse";            // Gereedschap of Lessen
    document.body.classList.toggle("view-tools", tools);
    document.body.classList.toggle("view-theorie", v === "theorie");
    toolsSection.classList.toggle("hidden", v !== "tools");
    theorySection.classList.toggle("hidden", v !== "theorie");
    lessonsSection.classList.toggle("hidden", v !== "lessen");
    if (v !== "lessen") stopLesson();
    uploadSection.classList.toggle("hidden", tools || !!srcData);
    workspace.classList.toggle("hidden", tools || !srcData);
    headerPhoto.classList.toggle("hidden", tools || !srcData);
    if (v === "tools") pageTitle.textContent = "Gereedschap";
    else if (v === "theorie") {
      const act = document.querySelector(".th-btn.active");
      pageTitle.textContent = !act || act.dataset.th === "inleiding" ? "Theorie"
        : "Theorie \u00B7 " + act.querySelector(".tile-label").textContent;
    }
    else if (v === "lessen") pageTitle.textContent = "Lessen";
    else if (srcData) setTitle(activeTab);
    else pageTitle.textContent = "Schilder Flow";
  }
  document.querySelectorAll(".top-tab").forEach(b => b.addEventListener("click", () => showView(b.dataset.view)));

  /* Theorie: zelfde indeling als de foto-analyse, met een voorbeeldfoto.
     De uitleg per onderdeel komt uit het Info-blok van het analyse-paneel. */
  document.querySelectorAll(".th-info").forEach(el => {
    const src = document.querySelector(`#panel-${el.dataset.from} .info-block`);
    if (src) el.innerHTML = '<div class="info-block">' + src.innerHTML + "</div>";
  });
  document.querySelectorAll(".th-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".th-btn").forEach(b => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".th-panel").forEach(p => p.classList.toggle("active", p.id === "th-" + btn.dataset.th));
      const lbl = btn.querySelector(".tile-label").textContent;
      pageTitle.textContent = btn.dataset.th === "inleiding" ? "Theorie" : "Theorie \u00B7 " + lbl;
    });
  });

  /* Startscherm: de hele flow alvast als tegels, gekopieerd uit de Theorie-tegels
     (zelfde voorbeeldbeeld en korte uitleg). Klik = uitleg op het tabblad Theorie. */
  const flowTiles = document.getElementById("flow-tiles");
  if (flowTiles) {
    let step = 0;
    document.querySelectorAll(".th-btn").forEach(btn => {
      if (btn.dataset.th === "inleiding") return;
      const tile = btn.cloneNode(true);
      tile.className = "flow-tile";
      tile.type = "button";
      const num = document.createElement("span");
      num.className = "flow-num";
      num.textContent = "Stap " + (++step);
      tile.insertBefore(num, tile.querySelector(".tile-label"));
      tile.addEventListener("click", () => { showView("theorie"); btn.click(); });
      flowTiles.appendChild(tile);
    });
  }

  /* Lessen: YouTube-video's. De speler wordt pas geladen als je op afspelen klikt. */
  const lessonsSection = document.getElementById("lessons-section");
  const lessonStage = document.getElementById("lesson-stage");   // alleen zichtbaar als er een video in de app speelt
  const lessonPlayer = document.getElementById("lesson-player");
  const lessonNow = document.getElementById("lesson-now");
  const lessonYt = document.getElementById("lesson-yt");
  const lessonTiles = [...document.querySelectorAll(".lesson-tile")];
  let lessonId = lessonTiles[0] ? lessonTiles[0].dataset.video : "";

  function posterHTML(id) {
    return `<button class="lesson-poster" title="Afspelen"><img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="">` +
           `<span class="lesson-play big">\u25B6</span><span class="lesson-extern-note">Speelt af op YouTube \u2197</span></button>`;
  }
  // YouTube weigert ingesloten video's in een pagina die als bestand is geopend
  // (file://, "Fout 153"). Dan openen we de video op YouTube zelf.
  const LESSON_EXTERN = location.protocol === "file:";
  if (LESSON_EXTERN) document.body.classList.add("lesson-extern");

  function playLesson() {
    if (LESSON_EXTERN) {
      window.open("https://www.youtube.com/watch?v=" + lessonId, "_blank", "noopener");
      return;
    }
    lessonStage.hidden = false;
    lessonPlayer.innerHTML =
      `<iframe src="https://www.youtube-nocookie.com/embed/${lessonId}?autoplay=1&rel=0" title="Les" ` +
      `allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen ` +
      `referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  }
  function stopLesson() {
    if (lessonPlayer.querySelector("iframe")) {
      lessonPlayer.innerHTML = posterHTML(lessonId);
    }
    lessonStage.hidden = true;
  }
  function selectLesson(tile, autoplay) {
    lessonId = tile.dataset.video;
    lessonTiles.forEach(t => t.classList.toggle("active", t === tile));
    lessonNow.textContent = tile.querySelector(".lesson-num").textContent + " \u00B7 " + tile.dataset.title;
    lessonYt.href = "https://youtu.be/" + lessonId;
    if (autoplay) playLesson(); else lessonPlayer.innerHTML = posterHTML(lessonId);
  }
  lessonPlayer.addEventListener("click", e => { if (e.target.closest(".lesson-poster")) playLesson(); });
  lessonTiles.forEach(t => t.addEventListener("click", () => {
    selectLesson(t, true);
    if (!LESSON_EXTERN) lessonPlayer.scrollIntoView({ behavior: "smooth", block: "start" });
  }));

  photoInput.addEventListener("change", e => handleFile(e.target.files[0]));
  changePhotoBtn.addEventListener("click", () => {
    photoInput.value = "";
    srcData = null;
    workspace.classList.add("hidden");
    uploadSection.classList.remove("hidden");
    headerPhoto.classList.add("hidden");
    document.body.classList.remove("has-photo");
    pageTitle.textContent = "Schilder Flow";
  });

  ["dragenter", "dragover"].forEach(ev =>
    dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add("drag-over"); }));
  ["dragleave", "drop"].forEach(ev =>
    dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.remove("drag-over"); }));
  dropzone.addEventListener("drop", e => {
    if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });
  /* Buiten het vak (bijvoorbeeld als er al een foto open staat): ook laden.
     Zonder preventDefault opent Chrome de foto zelf en is de app weg. */
  const metBestand = e => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  document.addEventListener("dragover", e => { if (metBestand(e)) e.preventDefault(); });
  document.addEventListener("drop", e => {
    if (!metBestand(e)) return;
    e.preventDefault();
    if (!dropzone.contains(e.target)) handleFile(e.dataTransfer.files[0]);
  });

  /* ---------------------- Tabs ---------------------- */

  const panels = {
    kleur: document.getElementById("panel-kleur"),
    value: document.getElementById("panel-value"),
    temperature: document.getElementById("panel-temperature"),
    shape: document.getElementById("panel-shape"),
    drawing: document.getElementById("panel-drawing"),
    notan: document.getElementById("panel-notan"),
    saturation: document.getElementById("panel-saturation"),
    edges: document.getElementById("panel-edges"),
    focus: document.getElementById("panel-focus"),
    accent: document.getElementById("panel-accent"),
  };
  const renderers = {
    kleur: renderKleur,
    value: () => { valueState.dirty = true; renderValue(); },
    temperature: renderTemperature,
    shape: renderShape,
    drawing: renderDrawing,
    notan: renderNotan,
    saturation: renderSaturation,
    edges: renderEdges,
    focus: renderFocus,
    accent: renderAccent,
  };
  const STEPS = ["kleur", "drawing", "notan", "value", "temperature", "saturation", "shape", "edges", "focus", "accent"];
  let activeTab = "kleur";

  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      Object.values(panels).forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      activeTab = btn.dataset.tab;
      panels[activeTab].classList.add("active");
      setTitle(activeTab);
      renderActiveTab();
    });
  });

  function renderActiveTab() { if (srcData) renderers[activeTab](); }

  /* Origineel naast elk resultaat (standaard aan, te verbergen via de onderbalk). */
  document.querySelectorAll(".viewer > .canvas-wrap").forEach(wrap => {
    const o = document.createElement("div");
    o.className = "canvas-wrap orig-wrap";
    o.innerHTML = '<canvas class="orig-canvas"></canvas><span class="orig-badge">Origineel</span>';
    wrap.parentNode.insertBefore(o, wrap);
  });

  function drawOriginals() {
    document.body.classList.toggle("landscape", W > H);
    document.querySelectorAll(".orig-canvas").forEach(cv => {
      cv.width = W; cv.height = H;
      cv.getContext("2d").drawImage(sourceCanvas, 0, 0);
    });
  }

  const origBtn = document.getElementById("orig-btn");
  let showOrig = true;
  try { showOrig = localStorage.getItem("sf-origineel") !== "uit"; } catch (e) { /* geen opslag */ }
  const applyOrig = () => {
    document.body.classList.toggle("hide-orig", !showOrig);
    origBtn.classList.toggle("active", showOrig);
  };
  applyOrig();
  origBtn.addEventListener("click", () => {
    showOrig = !showOrig;
    applyOrig();
    try { localStorage.setItem("sf-origineel", showOrig ? "aan" : "uit"); } catch (e) { /* geen opslag */ }
  });

  function setTitle(tab) {
    const btn = document.querySelector(`.tab-btn[data-tab="${tab}"]`);
    pageTitle.textContent = btn ? btn.dataset.title : "Schilder Flow";
    updateBar(tab);
  }

  /* Voorbeeldtegels in de zijbalk: na het laden eenmalig elk onderdeel
     doorrekenen (na elkaar, zodat het actieve beeld eerst verschijnt). */
  function renderAllThumbs() {
    const queue = STEPS.filter(t => t !== activeTab);
    const next = () => {
      const t = queue.shift();
      if (!t || !srcData) return;
      renderers[t]();
      setTimeout(next, 30);
    };
    setTimeout(next, 60);
  }

  function updateThumb(tool, cv) {
    const tc = document.querySelector(`canvas[data-thumb="${tool}"]`);
    if (!tc) return;
    const rect = tc.getBoundingClientRect();
    const tw = Math.max(1, Math.round((rect.width || 280) * (window.devicePixelRatio || 1)));
    const th = Math.max(1, Math.round((rect.height || 56) * (window.devicePixelRatio || 1)));
    tc.width = tw; tc.height = th;
    // strook uit het midden van het beeld, passend in de tegel
    const ratio = tw / th;
    let sw = cv.width, sh = sw / ratio;
    if (sh > cv.height) { sh = cv.height; sw = sh * ratio; }
    const sx = (cv.width - sw) / 2, sy = (cv.height - sh) / 2;
    tc.getContext("2d").drawImage(cv, sx, sy, sw, sh, 0, 0, tw, th);
  }

  /* ---------------------- Gedeeld: verzacht-keuze ---------------------- */

  const smoothing = { value: "none", temperature: "none", saturation: "none", shape: "none", notan: "none" };

  document.querySelectorAll(".segmented[data-smooth]").forEach(seg => {
    const tool = seg.dataset.smooth;
    seg.querySelectorAll(".seg-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        seg.querySelectorAll(".seg-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        smoothing[tool] = btn.dataset.val;
        if (tool === "value") valueState.dirty = true;
        renderers[tool]();
      });
    });
  });

  /* ---------------------- Gedeeld: tekenen & vergelijken ---------------------- */

  function paint(canvasId, imageData, tool) {
    if (groot) { groot[tool] = imageData; return; }
    const cv = document.getElementById(canvasId);
    cv.width = W; cv.height = H;
    cv.getContext("2d").putImageData(imageData, 0, 0);
    rendered[tool] = imageData;
    paintedFor[tool] = srcData;
    updateThumb(tool, cv);
  }

  document.querySelectorAll(".compare-btn").forEach(btn => {
    const cv = document.getElementById(btn.dataset.canvas);
    const tool = btn.dataset.canvas.replace("-canvas", "");
    const showOriginal = e => {
      e.preventDefault();
      if (!srcData) return;
      const orig = new ImageData(new Uint8ClampedArray(srcData), W, H);
      cv.getContext("2d").putImageData(orig, 0, 0);
    };
    const restore = () => {
      if (rendered[tool]) cv.getContext("2d").putImageData(rendered[tool], 0, 0);
    };
    btn.addEventListener("pointerdown", showOriginal);
    ["pointerup", "pointerleave", "pointercancel"].forEach(ev => btn.addEventListener(ev, restore));
  });

  /* ====================== 1. KLEUR (bewust simpel) ====================== */

  const kleurCount = document.getElementById("kleur-count");
  const kleurCountVal = document.getElementById("kleur-count-val");
  const kleurPalette = document.getElementById("kleur-palette");

  kleurCount.addEventListener("input", () => {
    kleurCountVal.textContent = kleurCount.value;
    debouncedKleur();
  });
  const debouncedKleur = debounce(() => { if (activeTab === "kleur") renderKleur(); }, 130);

  // Groeperen gebeurt in CIE Lab: kleuren die voor het oog op elkaar lijken komen bij elkaar.
  let kleurGroepen = [];                    // [{ lab, rgb }], van veel naar weinig

  function renderKleur() {
    const data = getSource("none");
    if (!groot) {
      // links: de originele foto zelf, in kleur
      paint("kleur-canvas", new ImageData(new Uint8ClampedArray(srcData), W, H), "kleur");
      const monsters = sampleRGB(srcData, 1600).map(c => rgbToLab(c[0], c[1], c[2]));
      kleurGroepen = kMeansRGB(monsters, +kleurCount.value).sort((a, b) => b.count - a.count)
        .map(c => ({ lab: [c.r, c.g, c.b], rgb: labToRgb(c.r, c.g, c.b) }));
    }

    // rechts: de foto opgebouwd uit alleen de gekozen kleuren
    const out = new ImageData(W, H);
    const dst = out.data;
    for (let i = 0; i < dst.length; i += 4) {
      const px = rgbToLab(data[i], data[i + 1], data[i + 2]);
      let best = 0, bestD = Infinity;
      for (let c = 0; c < kleurGroepen.length; c++) {
        const d = dist2(px, kleurGroepen[c].lab);
        if (d < bestD) { bestD = d; best = c; }
      }
      const rgb = kleurGroepen[best].rgb;
      dst[i] = rgb[0]; dst[i + 1] = rgb[1]; dst[i + 2] = rgb[2];
      dst[i + 3] = 255;
    }
    paint("kleur-result-canvas", out, "kleur-result");
    if (groot) return;

    kleurPalette.innerHTML = "";
    kleurGroepen.forEach(({ rgb }) => {
      const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
      const card = document.createElement("div");
      card.className = "swatch-card";
      card.innerHTML = `<div class="swatch-color" style="background:${hex}"></div>
                        <span class="swatch-hex">${hex}</span>`;
      kleurPalette.appendChild(card);
    });
  }

  /* ====================== 2. WAARDEN (value study) ====================== */

  const valueLevels = document.getElementById("value-levels");
  const valueLevelsVal = document.getElementById("value-levels-val");
  const valueBrightness = document.getElementById("value-brightness");
  const valueBrightnessVal = document.getElementById("value-brightness-val");
  const valueShowHue = document.getElementById("value-showhue");
  const valueSwatches = document.getElementById("value-swatches");

  const valueState = { dirty: true, levelIdx: null, centroids: [], lut: null, data: null, ab: null, abSrc: null };
  const selectedLevels = new Set();

  // Methode: "smart" zoekt de natuurlijke groepen in deze foto, "equal" verdeelt
  // zwart-wit in even grote stappen (zelfde grenzen als Gelijke stappen in de Schildermachine).
  const valueMethodSeg = document.getElementById("value-method");
  const valueMethodNote = document.getElementById("value-method-note");
  let valueMethod = "smart";
  const VALUE_METHOD_NOTES = {
    smart: "Zoekt de natuurlijke groepen in de grijswaarden van deze foto. De niveaus liggen waar de foto zijn tonen heeft.",
    equal: "Verdeelt de schaal van zwart tot wit in stappen die voor het oog even groot zijn. Elk niveau heeft bij elke foto dezelfde grijswaarde: handig bij een vaste, vooraf gemengde waardeschaal.",
  };
  valueMethodSeg.querySelectorAll(".seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      valueMethodSeg.querySelectorAll(".seg-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      valueMethod = btn.dataset.val;
      valueMethodNote.textContent = VALUE_METHOD_NOTES[valueMethod];
      valueState.dirty = true;
      if (srcData) renderValue();
    });
  });

  valueLevels.addEventListener("input", () => {
    valueLevelsVal.textContent = valueLevels.value;
    valueState.dirty = true;
    selectedLevels.clear();
    debouncedValue();
  });
  valueBrightness.addEventListener("input", () => {
    valueBrightnessVal.textContent = valueBrightness.value;
    debouncedValuePaint();
  });
  valueShowHue.addEventListener("click", () => {
    valueShowHue.classList.toggle("active");
    paintValue();
  });

  const debouncedValue = debounce(() => { if (activeTab === "value") renderValue(); }, 130);
  const debouncedValuePaint = debounce(() => {
    if (activeTab !== "value") return;
    paintValue();
    buildValueSwatches();   // de swatches verschuiven mee met de helderheid
  }, 60);

  function renderValue() {
    if (valueState.dirty) computeValue();
    paintValue();
    if (!groot) buildValueSwatches();
  }

  // Slim groeperen zoekt natuurlijke waardegrenzen; gelijke stappen verdeelt 0-255 gelijk.
  function computeValue() {
    const data = getSource(smoothing.value);
    const hist = new Float64Array(256);
    const lumBuf = new Uint8Array(W * H);
    for (let p = 0, i = 0; p < W * H; p++, i += 4) {
      const l = Math.round(lightness255(data[i], data[i + 1], data[i + 2]));
      lumBuf[p] = l;
      hist[l]++;
    }
    const k = +valueLevels.value;
    let lut = new Uint8Array(256);     // opzoektabel luminantie -> waardeniveau
    let centroids;
    if (groot) {
      ({ lut, centroids } = valueState);                 // dezelfde niveaus als op het scherm
    } else if (valueMethod === "equal") {
      // niveaus 0 .. 255 in gelijke stappen; grens i ligt op floor(255 * (i + 1) / k)
      centroids = Array.from({ length: k }, (_, i) => Math.floor((i * 255) / (k - 1)));
      for (let v = 0; v < 256; v++) {
        let lvl = 0;
        for (let i = 0; i < k - 1; i++) if (v > Math.floor((255 * (i + 1)) / k)) lvl++;
        lut[v] = lvl;
      }
    } else {
      centroids = kMeans1D(hist, k);
      for (let v = 0; v < 256; v++) {
        let best = 0, bestD = Infinity;
        for (let c = 0; c < centroids.length; c++) {
          const d = Math.abs(v - centroids[c]);
          if (d < bestD) { bestD = d; best = c; }
        }
        lut[v] = best;
      }
    }
    const levelIdx = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) levelIdx[p] = lut[lumBuf[p]];

    valueState.levelIdx = levelIdx;
    valueState.centroids = centroids;
    valueState.lut = lut;
    valueState.data = data;
    valueState.dirty = false;
  }

  function paintValue() {
    if (!valueState.levelIdx) return;
    const { levelIdx, centroids, data } = valueState;
    const bright = +valueBrightness.value;
    const showHue = valueShowHue.classList.contains("active");
    const hasSel = selectedLevels.size > 0;

    const out = new ImageData(W, H);
    const dst = out.data;
    const levelVal = centroids.map(c => clamp(c + bright, 0, 255));

    // Kleurtint: a* en b* van de foto, één keer per bronbeeld uitgerekend
    let ab = null;
    if (showHue) {
      if (valueState.abSrc !== data) {
        valueState.ab = new Float32Array(W * H * 2);
        for (let p = 0, i = 0; p < W * H; p++, i += 4) {
          const lab = rgbToLab(data[i], data[i + 1], data[i + 2]);
          valueState.ab[p * 2] = lab[1]; valueState.ab[p * 2 + 1] = lab[2];
        }
        valueState.abSrc = data;
      }
      ab = valueState.ab;
    }

    for (let p = 0, i = 0; p < W * H; p++, i += 4) {
      const lvl = levelIdx[p];
      const v = levelVal[lvl];
      let r, g, b;
      if (showHue) {
        // de kleur van de foto, met precies de lichtheid van het grijs van dit niveau
        const rgb = labToRgb(v / 2.55, ab[p * 2], ab[p * 2 + 1]);
        r = rgb[0]; g = rgb[1]; b = rgb[2];
      } else { r = g = b = greyForL[Math.round(v)]; }

      if (hasSel && !selectedLevels.has(lvl)) {
        // niet-geselecteerde gebieden vervagen zodat de selectie eruit springt
        r = r * 0.18 + 232 * 0.82;
        g = g * 0.18 + 230 * 0.82;
        b = b * 0.18 + 227 * 0.82;
      }
      dst[i] = r; dst[i + 1] = g; dst[i + 2] = b; dst[i + 3] = 255;
    }
    paint("value-canvas", out, "value");
  }

  function buildValueSwatches() {
    const bright = +valueBrightness.value;
    valueSwatches.innerHTML = "";
    valueState.centroids.forEach((c, i) => {
      const v = clamp(c + bright, 0, 255);
      const num = Math.round((v / 255) * 100);            // = L*
      const grey = greyForL[Math.round(v)];
      const btn = document.createElement("button");
      btn.className = "value-swatch" + (selectedLevels.has(i) ? " selected" : "");
      btn.innerHTML = `<div class="vs-color" style="background:${rgbToHex(grey, grey, grey)}"></div>
                       <span class="vs-num">${num}</span>`;
      btn.addEventListener("click", () => {
        if (selectedLevels.has(i)) selectedLevels.delete(i); else selectedLevels.add(i);
        btn.classList.toggle("selected");
        paintValue();
      });
      valueSwatches.appendChild(btn);
    });
  }

  /* ====================== 3. TEMPERATUUR ====================== */

  const tempBalance = document.getElementById("temp-balance");
  const tempBalanceVal = document.getElementById("temp-balance-val");
  const tempInvert = document.getElementById("temp-invert");

  tempBalance.addEventListener("input", () => {
    tempBalanceVal.textContent = tempBalance.value;
    debouncedTemp();
  });
  tempInvert.addEventListener("click", () => {
    tempInvert.classList.toggle("active");
    renderTemperature();
  });
  const debouncedTemp = debounce(() => { if (activeTab === "temperature") renderTemperature(); }, 90);

  // Lab wordt per verzacht-niveau één keer berekend en bewaard: schuiven met
  // de balans is daarna vrijwel gratis.
  function getTempField(level) {
    if (labCache[level]) return labCache[level];
    const data = getSource(level);
    const n = W * H;
    const Lv = new Float32Array(n), Tv = new Float32Array(n);
    const ang = (55 * Math.PI) / 180;              // warme richting in het a*b*-vlak
    const ca = Math.cos(ang), sa = Math.sin(ang);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const lab = rgbToLab(data[i], data[i + 1], data[i + 2]);
      Lv[p] = lab[0];
      Tv[p] = lab[1] * ca + lab[2] * sa;           // >0 warm, <0 koel
    }
    labCache[level] = { L: Lv, T: Tv };
    return labCache[level];
  }

  function renderTemperature() {
    const field = getTempField(smoothing.temperature);
    const balance = +tempBalance.value * 0.28;     // verschuift de warm/koel-grens
    const invert = tempInvert.classList.contains("active");

    const out = new ImageData(W, H);
    const dst = out.data;
    const WARM = [232, 85, 31], COOL = [31, 95, 208], NEUTRAL = [143, 139, 136];

    for (let p = 0, i = 0; p < W * H; p++, i += 4) {
      let t = field.T[p] - balance;
      if (invert) t = -t;
      const strength = clamp(Math.abs(t) / 26, 0, 1);
      const target = t >= 0 ? WARM : COOL;

      // basiskleur: van neutraal grijs naar volle warme/koele kleur
      const baseR = NEUTRAL[0] + (target[0] - NEUTRAL[0]) * strength;
      const baseG = NEUTRAL[1] + (target[1] - NEUTRAL[1]) * strength;
      const baseB = NEUTRAL[2] + (target[2] - NEUTRAL[2]) * strength;

      // lichtheid van het origineel behouden, zodat de vormen leesbaar blijven
      const shade = 0.42 + 0.86 * clamp(field.L[p] / 100, 0, 1);

      dst[i] = clamp(baseR * shade, 0, 255);
      dst[i + 1] = clamp(baseG * shade, 0, 255);
      dst[i + 2] = clamp(baseB * shade, 0, 255);
      dst[i + 3] = 255;
    }
    paint("temperature-canvas", out, "temperature");
  }

  /* ====================== VERZADIGING ====================== */
  /* Kleurkracht per pixel als chroma C* = √(a*² + b*²) uit CIE Lab: zo ziet het oog
     het. (De "verzadiging" uit HSV noemt bijna-zwarte pixels vaak fel; die is hier
     onbruikbaar.) Twee weergaven: in stappen van neutraal naar fel, of alleen de
     kleuraccenten boven een drempel. */

  const satLevels = document.getElementById("sat-levels");
  const satThresh = document.getElementById("sat-thresh");
  const satKeepL = document.getElementById("sat-keepl");
  const satSwatches = document.getElementById("sat-swatches");
  const satStat = document.getElementById("sat-stat");
  const satModeSeg = document.getElementById("sat-mode");
  let satCache = {};                       // verzacht-niveau -> { src, C, L, cmax }
  const satSelected = new Set();
  let satMode = "steps";

  const SAT_STOPS = [[155, 161, 168], [233, 196, 106], [240, 140, 46], [208, 38, 38]];
  // 'Neutraal' is een vaste grens: kleurkracht C* onder 8 oogt (bijna) grijs, bij
  // elke foto. De andere stappen verdelen de kleuren van deze foto van gedempt
  // tot fel (tot het 98e percentiel), en zijn dus wel per foto.
  const SAT_NEUTRAAL = 8;
  function satRamp(t) {                    // t 0..1: neutraal grijs -> geel -> oranje -> rood
    const x = clamp(t, 0, 1) * (SAT_STOPS.length - 1), i = Math.min(SAT_STOPS.length - 2, Math.floor(x)), f = x - i;
    const a = SAT_STOPS[i], b = SAT_STOPS[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }

  satModeSeg.querySelectorAll(".seg-btn").forEach(btn => btn.addEventListener("click", () => {
    satModeSeg.querySelectorAll(".seg-btn").forEach(b => b.classList.toggle("active", b === btn));
    satMode = btn.dataset.val;
    document.querySelectorAll(".sat-steps-only").forEach(el => el.classList.toggle("hidden", satMode !== "steps"));
    document.querySelectorAll(".sat-accent-only").forEach(el => el.classList.toggle("hidden", satMode !== "accent"));
    renderSaturation();
  }));
  [satLevels, satThresh].forEach(inp => inp.addEventListener("input", () => {
    document.getElementById(inp.id + "-val").textContent = inp.value;
    if (inp === satLevels) satSelected.clear();
    debouncedSat();
  }));
  satKeepL.addEventListener("click", () => { satKeepL.classList.toggle("active"); renderSaturation(); });
  const debouncedSat = debounce(() => { if (activeTab === "saturation") renderSaturation(); }, 70);

  function satField(level) {
    const c = satCache[level];
    if (c && c.src === srcData) return c;
    const data = getSource(level), n = W * H;
    const C = new Float32Array(n), L = new Float32Array(n);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const lab = rgbToLab(data[i], data[i + 1], data[i + 2]);
      C[p] = Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]);
      L[p] = lab[0] * 2.55;
    }
    // bovengrens: het 98e percentiel, zodat een paar uitschieters de schaal niet bepalen
    const sorted = Float32Array.from(C).sort();
    const cmax = Math.max(SAT_NEUTRAAL + 10, sorted[Math.floor(n * 0.98)]);
    return (satCache[level] = { src: srcData, data, C, L, cmax });
  }

  function renderSaturation() {
    const { data, C, L, cmax } = satField(smoothing.saturation);
    const n = W * H, out = new ImageData(W, H), d = out.data;
    if (satMode === "steps") {
      const N = +satLevels.value, keepL = satKeepL.classList.contains("active");
      const cols = Array.from({ length: N }, (_, k) => satRamp(N === 1 ? 0 : k / (N - 1)));
      const counts = new Array(N).fill(0), hasSel = satSelected.size > 0;
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        const k = C[p] < SAT_NEUTRAAL ? 0 : 1 + Math.min(N - 2, Math.floor((C[p] - SAT_NEUTRAAL) / (cmax - SAT_NEUTRAAL) * (N - 1)));
        counts[k]++;
        let [r, g, b] = cols[k];
        if (keepL) { const s = 0.45 + 0.8 * (L[p] / 255); r *= s; g *= s; b *= s; }
        if (hasSel && !satSelected.has(k)) { r = r * 0.18 + 232 * 0.82; g = g * 0.18 + 230 * 0.82; b = b * 0.18 + 227 * 0.82; }
        d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
      }
      if (groot) { paint("saturation-canvas", out, "saturation"); return; }
      const names = N === 2 ? ["neutraal", "kleurig"] : N === 3 ? ["neutraal", "gedempt", "fel"]
        : Array.from({ length: N }, (_, k) => k === 0 ? "neutraal" : k === N - 1 ? "fel" : "");
      satSwatches.innerHTML = "";
      cols.forEach((c, k) => {
        const btn = document.createElement("button");
        btn.className = "value-swatch" + (satSelected.has(k) ? " selected" : "");
        btn.title = "Tik om deze gebieden te markeren";
        btn.innerHTML = `<div class="vs-color" style="background:${rgbToHex(c[0], c[1], c[2])}"></div>` +
          `<span class="vs-num">${Math.round(counts[k] / n * 100)}%${names[k] ? " · " + names[k] : ""}</span>`;
        btn.addEventListener("click", () => {
          if (satSelected.has(k)) satSelected.delete(k); else satSelected.add(k);
          renderSaturation();
        });
        satSwatches.appendChild(btn);
      });
      satStat.textContent = `${Math.round(counts[0] / n * 100)}% van het beeld is (bijna) neutraal: kleurkracht C* onder ${SAT_NEUTRAAL}.`;
    } else {
      const t = +satThresh.value / 100 * cmax;
      let above = 0;
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        if (C[p] >= t) {
          above++;
          d[i] = data[i]; d[i + 1] = data[i + 1]; d[i + 2] = data[i + 2];
        } else {
          const v = 70 + L[p] * 0.62;                  // grijs, iets vlakker zodat de kleur eruit springt
          d[i] = d[i + 1] = d[i + 2] = v;
        }
        d[i + 3] = 255;
      }
      if (!groot) satStat.textContent = `${Math.round(above / n * 100)}% van het beeld is feller dan de drempel.`;
    }
    paint("saturation-canvas", out, "saturation");
  }

  /* ====================== 4. VORM ====================== */

  const shapeDetails = document.getElementById("shape-details");
  const shapeDetailsVal = document.getElementById("shape-details-val");
  const shapeMethodSeg = document.getElementById("shape-method");
  const shapeMethodNote = document.getElementById("shape-method-note");
  const shapeBusy = document.getElementById("shape-busy");
  let shapeMethod = "cluster";

  const METHOD_NOTES = {
    cluster: "Groepeert vergelijkbare kleuren tot duidelijke vlakken. Betrouwbare allrounder voor mooie, schilderbare massa's.",
    graph: "Zoekt de natuurlijke randen en grenzen in de foto. Volgt vormen nauwkeuriger, maar rekent langer.",
    posterize: "Reduceert de kleuren tot vaste stappen, voor een poster-achtig effect.",
  };

  shapeMethodSeg.querySelectorAll(".seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      shapeMethodSeg.querySelectorAll(".seg-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      shapeMethod = btn.dataset.val;
      shapeMethodNote.textContent = METHOD_NOTES[shapeMethod];
      renderShape();
    });
  });
  shapeDetails.addEventListener("input", () => {
    shapeDetailsVal.textContent = shapeDetails.value;
    debouncedShape();
  });
  const debouncedShape = debounce(() => { if (activeTab === "shape") renderShape(); }, 160);

  function renderShape() {
    if (groot) { paint("shape-canvas", vergrootVlakken(rendered.shape), "shape"); return; }
    const details = +shapeDetails.value;
    if (shapeMethod === "graph") {
      shapeBusy.classList.remove("hidden");
      // even ademruimte zodat de "bezig"-melding echt getekend wordt
      requestAnimationFrame(() => requestAnimationFrame(() => {
        try { paint("shape-canvas", shapeGraph(details), "shape"); }
        finally { shapeBusy.classList.add("hidden"); }
      }));
      return;
    }
    paint("shape-canvas", shapeMethod === "cluster" ? shapeCluster(details) : shapePosterize(details), "shape");
  }

  /* Groot exporteren: dezelfde vlakken als op het scherm, met gladde randen. Elke pixel
     krijgt de kleur die rond die plek het zwaarst telt (gewicht volgens een klokvorm). */
  function vergrootVlakken(klein) {
    const w = klein.width, h = klein.height, bron = new Uint32Array(klein.data.buffer);
    const uit = new ImageData(W, H), doel = new Uint32Array(uit.data.buffer);
    const vlak = new Uint8Array(w * h);                 // 1 = rondom dezelfde kleur, dan valt er niets te kiezen
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const p = y * w + x, k = bron[p];
      let gelijk = 1;
      for (let dy = -2; dy <= 2 && gelijk; dy++) for (let dx = -2; dx <= 2; dx++) {
        if (bron[p + dy * w + dx] !== k) { gelijk = 0; break; }
      }
      vlak[p] = gelijk;
    }
    const kleur = new Uint32Array(25), som = new Float64Array(25);
    for (let y = 0; y < H; y++) {
      const fy = (y + 0.5) * h / H - 0.5, y0 = clamp(Math.round(fy), 0, h - 1);
      for (let x = 0; x < W; x++) {
        const fx = (x + 0.5) * w / W - 0.5, x0 = clamp(Math.round(fx), 0, w - 1), p0 = y0 * w + x0;
        if (vlak[p0]) { doel[y * W + x] = bron[p0]; continue; }
        let aantal = 0;
        for (let sy = Math.max(0, y0 - 2); sy <= Math.min(h - 1, y0 + 2); sy++) {
          for (let sx = Math.max(0, x0 - 2); sx <= Math.min(w - 1, x0 + 2); sx++) {
            const k = bron[sy * w + sx], g = Math.exp(-((sx - fx) ** 2 + (sy - fy) ** 2) / 1.8);
            let j = 0;
            while (j < aantal && kleur[j] !== k) j++;
            if (j === aantal) { kleur[aantal] = k; som[aantal++] = 0; }
            som[j] += g;
          }
        }
        let best = 0;
        for (let j = 1; j < aantal; j++) if (som[j] > som[best]) best = j;
        doel[y * W + x] = kleur[best];
      }
    }
    return uit;
  }

  /* Clusteren, zoals "Simplify" in Color Study: geen losse pixels maar grote,
     schilderbare vlakken. Vier stappen:
     1. Kuwahara-filter: vervaagt binnen vlakken maar houdt randen scherp
     2. k-means in Lab (waarneming i.p.v. RGB) op het gefilterde beeld
     3. meerderheidsfilter op de vlakindeling: strijkt de randen glad
     4. snippers kleiner dan een minimummaat opgaan in hun grootste buur
     Elk vlak krijgt daarna zijn gemiddelde kleur. */
  function shapeCluster(details) {
    const data = getSource(smoothing.shape);
    const n = W * H;
    const big = Math.max(W, H);

    const kr = Math.max(2, Math.round(big / (60 + details * 16)));   // 1: ~8px · 10: ~3px
    const filt = kuwahara(data, W, H, kr);

    // Lab-waarden van het gefilterde beeld
    const lab = new Float32Array(n * 3);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const c = rgbToLab(filt[i], filt[i + 1], filt[i + 2]);
      lab[p * 3] = c[0]; lab[p * 3 + 1] = c[1]; lab[p * 3 + 2] = c[2];
    }
    const k = 3 + Math.round((details - 1) * 1.45);                   // 3 .. 16 kleurgroepen
    const stride = Math.max(1, Math.floor(n / 2400));
    const samples = [];
    for (let p = 0; p < n; p += stride) samples.push([lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2]]);
    const centers = kMeansRGB(samples, k, 10).map(c => [c.r, c.g, c.b]);
    const K = centers.length;

    let label = new Uint8Array(n);
    for (let p = 0; p < n; p++) {
      const L = lab[p * 3], A = lab[p * 3 + 1], B = lab[p * 3 + 2];
      let best = 0, bestD = Infinity;
      for (let c = 0; c < K; c++) {
        const dl = L - centers[c][0], da = A - centers[c][1], db = B - centers[c][2];
        const d = dl * dl + da * da + db * db;
        if (d < bestD) { bestD = d; best = c; }
      }
      label[p] = best;
    }

    const mr = Math.max(1, Math.round(kr * 0.5));
    label = modeFilter(label, K, W, H, mr);
    if (details <= 4) label = modeFilter(label, K, W, H, mr);        // weinig detail: extra glad

    const minSize = Math.max(10, Math.round(n * 0.0025 / details));  // 1: ~0,25% · 10: ~0,025%
    for (let pass = 0; pass < 3; pass++) if (!mergeSmallRegions(label, W, H, minSize)) break;

    // gemiddelde kleur per groep
    const sum = new Float64Array(K * 3), cnt = new Float64Array(K);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const c = label[p];
      sum[c * 3] += filt[i]; sum[c * 3 + 1] += filt[i + 1]; sum[c * 3 + 2] += filt[i + 2]; cnt[c]++;
    }
    const out = new ImageData(W, H);
    const dst = out.data;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const c = label[p], m = cnt[c] || 1;
      dst[i] = sum[c * 3] / m; dst[i + 1] = sum[c * 3 + 1] / m; dst[i + 2] = sum[c * 3 + 2] / m;
      dst[i + 3] = 255;
    }
    return out;
  }

  /* Kuwahara: per pixel het gemiddelde van het rustigste van vier kwadranten.
     Met integraalbeelden, dus even snel bij elke straal. */
  function kuwahara(data, w, h, r) {
    const W1 = w + 1;
    const iR = new Float64Array(W1 * (h + 1)), iG = new Float64Array(W1 * (h + 1));
    const iB = new Float64Array(W1 * (h + 1)), iL = new Float64Array(W1 * (h + 1));
    const iL2 = new Float64Array(W1 * (h + 1));
    for (let y = 0; y < h; y++) {
      let sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const l = lum(data[i], data[i + 1], data[i + 2]);
        sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; sl += l; sl2 += l * l;
        const o = (y + 1) * W1 + x + 1, u = y * W1 + x + 1;
        iR[o] = iR[u] + sr; iG[o] = iG[u] + sg; iB[o] = iB[u] + sb; iL[o] = iL[u] + sl; iL2[o] = iL2[u] + sl2;
      }
    }
    const box = (arr, x0, y0, x1, y1) =>   // som over [x0,x1] x [y0,y1], inclusief
      arr[(y1 + 1) * W1 + x1 + 1] - arr[y0 * W1 + x1 + 1] - arr[(y1 + 1) * W1 + x0] + arr[y0 * W1 + x0];

    const out = new Uint8ClampedArray(data.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const qs = [
          [x - r, y - r, x, y], [x, y - r, x + r, y],
          [x - r, y, x, y + r], [x, y, x + r, y + r],
        ];
        let bestVar = Infinity, bx0 = 0, by0 = 0, bx1 = 0, by1 = 0, bn = 1;
        for (const q of qs) {
          const x0 = clamp(q[0], 0, w - 1), y0 = clamp(q[1], 0, h - 1);
          const x1 = clamp(q[2], 0, w - 1), y1 = clamp(q[3], 0, h - 1);
          const cnt = (x1 - x0 + 1) * (y1 - y0 + 1);
          const m = box(iL, x0, y0, x1, y1) / cnt;
          const v = box(iL2, x0, y0, x1, y1) / cnt - m * m;
          if (v < bestVar) { bestVar = v; bx0 = x0; by0 = y0; bx1 = x1; by1 = y1; bn = cnt; }
        }
        const i = (y * w + x) * 4;
        out[i] = box(iR, bx0, by0, bx1, by1) / bn;
        out[i + 1] = box(iG, bx0, by0, bx1, by1) / bn;
        out[i + 2] = box(iB, bx0, by0, bx1, by1) / bn;
        out[i + 3] = 255;
      }
    }
    return out;
  }

  /* Meerderheidsfilter op een vlakindeling: elke pixel krijgt de groep die in
     zijn omgeving het vaakst voorkomt. Eén integraalbeeld per groep. */
  function modeFilter(label, K, w, h, r) {
    const W1 = w + 1, n = w * h;
    const best = new Uint8Array(n), bestCnt = new Int32Array(n);
    const integ = new Int32Array(W1 * (h + 1));
    for (let c = 0; c < K; c++) {
      for (let y = 0; y < h; y++) {
        let s = 0;
        for (let x = 0; x < w; x++) {
          if (label[y * w + x] === c) s++;
          integ[(y + 1) * W1 + x + 1] = integ[y * W1 + x + 1] + s;
        }
      }
      for (let y = 0; y < h; y++) {
        const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
        for (let x = 0; x < w; x++) {
          const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
          const v = integ[(y1 + 1) * W1 + x1 + 1] - integ[y0 * W1 + x1 + 1]
                  - integ[(y1 + 1) * W1 + x0] + integ[y0 * W1 + x0];
          const p = y * w + x;
          if (v > bestCnt[p]) { bestCnt[p] = v; best[p] = c; }
        }
      }
    }
    return best;
  }

  /* Samenhangende gebiedjes kleiner dan minSize gaan op in de groep waarmee
     ze de langste grens delen. Geeft terug of er iets is veranderd. */
  function mergeSmallRegions(label, w, h, minSize) {
    const n = w * h;
    const comp = new Int32Array(n).fill(-1);
    const sizes = [];
    const stack = new Int32Array(n);
    let nc = 0;
    for (let s = 0; s < n; s++) {
      if (comp[s] !== -1) continue;
      const lb = label[s];
      let top = 0, size = 0;
      stack[top++] = s; comp[s] = nc;
      while (top) {
        const p = stack[--top]; size++;
        const x = p % w;
        if (x > 0 && comp[p - 1] === -1 && label[p - 1] === lb) { comp[p - 1] = nc; stack[top++] = p - 1; }
        if (x < w - 1 && comp[p + 1] === -1 && label[p + 1] === lb) { comp[p + 1] = nc; stack[top++] = p + 1; }
        if (p >= w && comp[p - w] === -1 && label[p - w] === lb) { comp[p - w] = nc; stack[top++] = p - w; }
        if (p < n - w && comp[p + w] === -1 && label[p + w] === lb) { comp[p + w] = nc; stack[top++] = p + w; }
      }
      sizes.push(size); nc++;
    }
    const votes = new Map();   // klein gebied -> Map(groep -> grenslengte)
    const vote = (c, lb) => {
      let m = votes.get(c);
      if (!m) { m = new Map(); votes.set(c, m); }
      m.set(lb, (m.get(lb) || 0) + 1);
    };
    for (let p = 0; p < n; p++) {
      const c = comp[p];
      if (sizes[c] >= minSize) continue;
      const x = p % w;
      if (x > 0 && comp[p - 1] !== c) vote(c, label[p - 1]);
      if (x < w - 1 && comp[p + 1] !== c) vote(c, label[p + 1]);
      if (p >= w && comp[p - w] !== c) vote(c, label[p - w]);
      if (p < n - w && comp[p + w] !== c) vote(c, label[p + w]);
    }
    if (votes.size === 0) return false;
    const target = new Map();
    votes.forEach((m, c) => {
      let bl = -1, bv = -1;
      m.forEach((v, lb) => { if (v > bv) { bv = v; bl = lb; } });
      target.set(c, bl);
    });
    for (let p = 0; p < n; p++) {
      const t = target.get(comp[p]);
      if (t !== undefined) label[p] = t;
    }
    return true;
  }

  function shapePosterize(details) {
    const data = getSource(smoothing.shape);
    const levels = 2 + Math.round((details - 1) * 0.78);   // 2 .. 9 stappen per kanaal
    const step = 255 / (levels - 1);
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) lut[v] = clamp(Math.round(Math.round(v / step) * step), 0, 255);
    const out = new ImageData(W, H);
    const dst = out.data;
    for (let i = 0; i < dst.length; i += 4) {
      dst[i] = lut[data[i]]; dst[i + 1] = lut[data[i + 1]]; dst[i + 2] = lut[data[i + 2]];
      dst[i + 3] = 255;
    }
    return out;
  }

  /* Graph-segmentatie (Felzenszwalb): zoekt echte randen i.p.v. kleurgroepen. */
  function shapeGraph(details) {
    const data = getSource(smoothing.shape);
    const n = W * H;
    // Randgewichten worden op 1/16 nauwkeurig bewaard. Zonder die extra precisie
    // worden vloeiende verlopen (zoals lucht) tot horizontale strepen samengevoegd.
    const WSCALE = 16;
    const k = Math.round(1600 / Math.pow(details, 1.5)) * WSCALE;
    const minSize = Math.max(20, Math.round(n / (details * 60)));

    const parent = new Int32Array(n);
    const rank = new Uint8Array(n);
    const size = new Int32Array(n).fill(1);
    const thresh = new Float32Array(n).fill(k);
    for (let i = 0; i < n; i++) parent[i] = i;

    const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };

    const maxEdges = n * 4;
    const ea = new Int32Array(maxEdges), eb = new Int32Array(maxEdges), ew = new Uint16Array(maxEdges);
    let m = 0;
    const diff = (i, j) => {
      const a = i * 4, b = j * 4;
      const dr = data[a] - data[b], dg = data[a + 1] - data[b + 1], db = data[a + 2] - data[b + 2];
      return Math.round(Math.sqrt(dr * dr + dg * dg + db * db) * WSCALE);
    };
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (x + 1 < W) { ea[m] = i; eb[m] = i + 1; ew[m] = diff(i, i + 1); m++; }
        if (y + 1 < H) { ea[m] = i; eb[m] = i + W; ew[m] = diff(i, i + W); m++; }
        if (x + 1 < W && y + 1 < H) { ea[m] = i; eb[m] = i + W + 1; ew[m] = diff(i, i + W + 1); m++; }
        if (x > 0 && y + 1 < H) { ea[m] = i; eb[m] = i + W - 1; ew[m] = diff(i, i + W - 1); m++; }
      }
    }

    // tel-sortering op gewicht — veel sneller dan een vergelijkingssortering
    const MAXW = 442 * WSCALE;
    const counts = new Int32Array(MAXW + 1);
    for (let e = 0; e < m; e++) counts[ew[e]]++;
    const start = new Int32Array(MAXW + 2);
    for (let i = 0; i <= MAXW; i++) start[i + 1] = start[i] + counts[i];
    const cursor = Int32Array.from(start);
    const order = new Int32Array(m);
    for (let e = 0; e < m; e++) order[cursor[ew[e]]++] = e;

    const union = (a, b) => {
      if (rank[a] < rank[b]) { const t = a; a = b; b = t; }
      parent[b] = a; size[a] += size[b];
      if (rank[a] === rank[b]) rank[a]++;
      return a;
    };

    for (let oi = 0; oi < m; oi++) {
      const e = order[oi];
      const a = find(ea[e]), b = find(eb[e]);
      if (a === b) continue;
      const w = ew[e];
      if (w <= thresh[a] && w <= thresh[b]) {
        const root = union(a, b);
        thresh[root] = w + k / size[root];
      }
    }
    // kleine gebiedjes opslokken
    for (let oi = 0; oi < m; oi++) {
      const e = order[oi];
      const a = find(ea[e]), b = find(eb[e]);
      if (a !== b && (size[a] < minSize || size[b] < minSize)) union(a, b);
    }

    // elk gebied krijgt zijn gemiddelde kleur
    const sumR = new Float64Array(n), sumG = new Float64Array(n), sumB = new Float64Array(n);
    const cnt = new Int32Array(n);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const r = find(p);
      sumR[r] += data[i]; sumG[r] += data[i + 1]; sumB[r] += data[i + 2]; cnt[r]++;
    }
    const out = new ImageData(W, H);
    const dst = out.data;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const r = find(p), c = cnt[r] || 1;
      dst[i] = sumR[r] / c; dst[i + 1] = sumG[r] / c; dst[i + 2] = sumB[r] / c; dst[i + 3] = 255;
    }
    return out;
  }

  /* ====================== 5. TEKENING ====================== */

  const drawingStyleSeg = document.getElementById("drawing-style");
  const drawingStyleNote = document.getElementById("drawing-style-note");
  const drawingLine = document.getElementById("drawing-line");
  const drawingLineVal = document.getElementById("drawing-line-val");
  const drawingStroke = document.getElementById("drawing-stroke");
  const drawingStrokeVal = document.getElementById("drawing-stroke-val");
  const drawingStrokeCtrl = document.getElementById("drawing-stroke-ctrl");
  const drawingInvert = document.getElementById("drawing-invert");
  let drawingStyle = "sketch";

  const STYLE_NOTES = {
    sketch: "Zachte potloodlijnen, zoals een schets in grafiet.",
    contour: "Harde inktlijnen langs de randen: alleen de omtrek en de grote scheidingen.",
  };

  drawingStyleSeg.querySelectorAll(".seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      drawingStyleSeg.querySelectorAll(".seg-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      drawingStyle = btn.dataset.val;
      drawingStyleNote.textContent = STYLE_NOTES[drawingStyle];
      // "Streek" hoort alleen bij contouren
      drawingStrokeCtrl.classList.toggle("hidden", drawingStyle !== "contour");
      renderDrawing();
    });
  });
  drawingLine.addEventListener("input", () => {
    drawingLineVal.textContent = drawingLine.value;
    debouncedDrawing();
  });
  drawingStroke.addEventListener("input", () => {
    drawingStrokeVal.textContent = drawingStroke.value;
    debouncedDrawing();
  });
  drawingInvert.addEventListener("click", () => {
    drawingInvert.classList.toggle("active");
    renderDrawing();
  });
  const debouncedDrawing = debounce(() => { if (activeTab === "drawing") renderDrawing(); }, 110);

  function renderDrawing() {
    const out = drawingStyle === "sketch" ? drawSketch() : drawContour();
    paint("drawing-canvas", out, "drawing");
  }

  /* Schets: klassieke potlood-look ("color dodge"): elke pixel gedeeld door zijn omgeving.
     In donkere partijen zijn die twee getallen klein en werd elk korreltje een vlek. Daarom
     eerst licht gladstrijken, en RUST bij beide optellen: dat dempt de korrel in het donker
     en verandert bijna niets aan de lijnen in het licht. */
  const RUST = 30;
  function drawSketch() {
    const n = W * H;
    const g = boxBlur1(greyBuffer(getSource("none")), W, H, Math.max(1, Math.round(S / 2)));
    const bl = boxBlur1(g, W, H, Math.max(2, Math.round(Math.max(W, H) / 90)));

    // Een gammacurve pakt de bijna-witte waarden veel beter dan lineair
    // verdonkeren: zo blijven zachte potloodlijnen zichtbaar.
    const gamma = 0.5 + (+drawingLine.value / 100) * 5.5;
    const invert = drawingInvert.classList.contains("active");

    const out = new ImageData(W, H);
    const dst = out.data;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      let v = (255 * (g[p] + RUST)) / (bl[p] + RUST);       // color dodge
      v = clamp(v, 0, 255);
      v = 255 * Math.pow(v / 255, gamma);
      v = clamp(v, 0, 255);
      if (invert) v = 255 - v;
      dst[i] = dst[i + 1] = dst[i + 2] = v;
      dst[i + 3] = 255;
    }
    return out;
  }

  /* Contouren: Sobel-randen, drempel via "Streek", dikte/zwarting via "Lijn". */
  function drawContour() {
    const n = W * H;
    const rg = Math.max(1, Math.round(S)), maat = (2 * rg + 1) / 3;   // maat: de helling per pixel wordt op groot formaat kleiner
    const g = boxBlur1(greyBuffer(srcData), W, H, rg);      // lichte ruisonderdrukking

    const mag = new Float32Array(n);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const p = y * W + x;
        const tl = g[p - W - 1], t = g[p - W], tr = g[p - W + 1];
        const l = g[p - 1], rr = g[p + 1];
        const bl2 = g[p + W - 1], bb = g[p + W], br = g[p + W + 1];
        const gx = (tr + 2 * rr + br) - (tl + 2 * l + bl2);
        const gy = (bl2 + 2 * bb + br) - (tl + 2 * t + tr);
        mag[p] = Math.sqrt(gx * gx + gy * gy) * maat;
      }
    }

    // meer "streek" = lagere drempel = ook de zwakkere randen doen mee
    const threshold = 105 - (+drawingStroke.value / 100) * 92;
    const mask = new Uint8Array(n);
    for (let p = 0; p < n; p++) mask[p] = mag[p] >= threshold ? 1 : 0;

    // "Lijn" bepaalt hoe dik en hoe zwart de streek wordt
    const lineAmt = +drawingLine.value / 100;
    const thick = Math.round(lineAmt * 2.4 * S);
    const dilated = thick > 0 ? dilate(mask, W, H, thick) : mask;
    const inkValue = Math.round(255 * (1 - (0.45 + lineAmt * 0.55)));

    const invert = drawingInvert.classList.contains("active");
    const out = new ImageData(W, H);
    const dst = out.data;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      let v = dilated[p] ? inkValue : 255;
      if (invert) v = 255 - v;
      dst[i] = dst[i + 1] = dst[i + 2] = v;
      dst[i + 3] = 255;
    }
    return out;
  }

  // Verdikt de lijnen: max-filter, gescheiden in twee passes.
  function dilate(mask, w, h, r) {
    const tmp = new Uint8Array(mask.length);
    const out = new Uint8Array(mask.length);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let v = 0;
        for (let d = -r; d <= r && !v; d++) v = mask[row + clamp(x + d, 0, w - 1)];
        tmp[row + x] = v;
      }
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        let v = 0;
        for (let d = -r; d <= r && !v; d++) v = tmp[clamp(y + d, 0, h - 1) * w + x];
        out[y * w + x] = v;
      }
    }
    return out;
  }

  /* ====================== 6. NOTAN ====================== */

  const notanBalance = document.getElementById("notan-balance");
  const notanBalanceVal = document.getElementById("notan-balance-val");
  const notanInvert = document.getElementById("notan-invert");

  notanBalance.addEventListener("input", () => {
    notanBalanceVal.textContent = notanBalance.value;
    debouncedNotan();
  });
  notanInvert.addEventListener("click", () => {
    notanInvert.classList.toggle("active");
    renderNotan();
  });
  const debouncedNotan = debounce(() => { if (activeTab === "notan") renderNotan(); }, 70);

  function renderNotan() {
    const data = getSource(smoothing.notan);
    // standaardgrens = mediane luminantie van deze foto
    const hist = new Int32Array(256);
    const n = W * H;
    for (let i = 0; i < data.length; i += 4) hist[Math.round(lightness255(data[i], data[i + 1], data[i + 2]))]++;
    let cum = 0, median = 128;
    for (let v = 0; v < 256; v++) { cum += hist[v]; if (cum >= n / 2) { median = v; break; } }

    const threshold = clamp(median + +notanBalance.value, 0, 255);
    const invert = notanInvert.classList.contains("active");

    const out = new ImageData(W, H);
    const dst = out.data;
    for (let i = 0; i < dst.length; i += 4) {
      let light = lightness255(data[i], data[i + 1], data[i + 2]) >= threshold;
      if (invert) light = !light;
      const v = light ? 255 : 0;
      dst[i] = dst[i + 1] = dst[i + 2] = v;
      dst[i + 3] = 255;
    }
    paint("notan-canvas", out, "notan");
  }

  /* ====================== RANDEN ====================== */
  /* Hard, zacht of verloren. Lichtheid op twee schalen:
       fijn (3 px)  reageert alleen op scherpe overgangen,
       grof (±13 px) ook op geleidelijke.
     Zit de hele stap binnen een paar pixels, dan zien beide schalen hetzelfde
     contrast -> hard. Is de stap uitgesmeerd, dan ziet de fijne schaal veel
     minder -> zacht. Verschilt alleen de kleur en niet de lichtheid, dan
     verdwijnt de rand als je je ogen dichtknijpt -> verloren. */

  const edgeSens = document.getElementById("edges-sens");
  const edgeBias = document.getElementById("edges-bias");
  const edgeShow = { hard: true, soft: true, lost: true };
  let edgeCache = { src: null };

  [edgeSens, edgeBias].forEach(inp => inp.addEventListener("input", () => {
    document.getElementById(inp.id + "-val").textContent = inp.value;
    debouncedEdges();
  }));
  document.querySelectorAll("#edges-show .toggle-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      btn.classList.toggle("active");
      edgeShow[btn.dataset.kind] = btn.classList.contains("active");
      renderEdges();
    });
  });
  const debouncedEdges = debounce(() => { if (activeTab === "edges") renderEdges(); }, 60);

  function sobelMag(a, w, h) {
    const m = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        const gx = (a[p - w + 1] + 2 * a[p + 1] + a[p + w + 1]) - (a[p - w - 1] + 2 * a[p - 1] + a[p + w - 1]);
        const gy = (a[p + w - 1] + 2 * a[p + w] + a[p + w + 1]) - (a[p - w - 1] + 2 * a[p - w] + a[p - w + 1]);
        m[p] = Math.sqrt(gx * gx + gy * gy);
      }
    }
    return m;
  }

  function maxFilter(a, w, h, r) {           // gescheiden max-filter
    const t = new Float32Array(a.length), o = new Float32Array(a.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let m = 0;
      for (let d = -r; d <= r; d++) { const v = a[y * w + clamp(x + d, 0, w - 1)]; if (v > m) m = v; }
      t[y * w + x] = m;
    }
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
      let m = 0;
      for (let d = -r; d <= r; d++) { const v = t[clamp(y + d, 0, h - 1) * w + x]; if (v > m) m = v; }
      o[y * w + x] = m;
    }
    return o;
  }

  // Zwaar rekenwerk één keer per foto; de schuifjes delen daarna alleen opnieuw in.
  function edgeFields() {
    if (edgeCache.src === srcData) return edgeCache;
    const n = W * H, r1 = Math.max(1, Math.round(S)), r2 = Math.max(3, Math.round(Math.max(W, H) / 100));
    const g = greyBuffer(srcData);
    const kf = (2 * r1 + 1) / 8, kc = (2 * r2 + 1) / 8;   // gradiënt -> geschatte stap in lichtheid
    const Df = sobelMag(boxBlur1(g, W, H, r1), W, H);
    const Dc = sobelMag(boxBlur1(g, W, H, r2), W, H);
    for (let p = 0; p < n; p++) { Df[p] *= kf; Dc[p] *= kc; }
    const DfMax = maxFilter(Df, W, H, r2);
    // kleurverschil (a*, b* uit Lab) op de fijne schaal
    const A = new Float32Array(n), B = new Float32Array(n);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const lab = rgbToLab(srcData[i], srcData[i + 1], srcData[i + 2]);
      A[p] = lab[1]; B[p] = lab[2];
    }
    // kleur op een iets grovere schaal, zodat kleurruis niet als rand telt
    const ra = Math.round(2 * S), ka = (2 * ra + 1) / 8;
    const Ma = sobelMag(boxBlur1(A, W, H, ra), W, H), Mb = sobelMag(boxBlur1(B, W, H, ra), W, H);
    const Dm = sobelMag(boxBlur1(g, W, H, ra), W, H);      // lichtheid op dezelfde schaal
    const Dab = new Float32Array(n), DLa = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      Dab[p] = Math.sqrt(Ma[p] * Ma[p] + Mb[p] * Mb[p]) * ka;
      DLa[p] = Dm[p] * ka * 100 / 255;
    }
    Object.assign(edgeCache, { src: srcData, g, Df, Dc, DfMax, Dab, DLa, lo: kf / kc });
    return edgeCache;
  }

  function renderEdges() {
    const { g, Df, Dc, DfMax, Dab, DLa, lo } = edgeFields();
    const n = W * H;
    const T = 64 * Math.pow(0.8, +edgeSens.value - 1);    // minimaal contrast (in lichtheid 0-255)
    const bias = +edgeBias.value / 100 * 0.4;
    const HARD = [205, 32, 44], SOFT = [242, 150, 24], LOST = [36, 104, 222];
    const out = new ImageData(W, H), d = out.data;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const ratio = Dc[p] > 0.5 ? Math.min(1, DfMax[p] / Dc[p]) : 0;
      const hard = clamp((ratio - lo) / (1 - lo) + bias, 0, 1);
      // hard: scherp op de fijne schaal én een echte stap op de grove schaal
      // (anders is het structuur of craquelé, geen rand tussen vormen)
      let aH = hard * clamp((Df[p] - T) / T, 0, 1) * clamp((Dc[p] - T * 0.45) / (T * 0.5), 0, 1);
      let aS = (1 - hard) * clamp((Dc[p] - T * 0.7) / T, 0, 1);
      const Tab = 4 + T * 0.25;
      let aL = clamp((Dab[p] - Tab) / Tab, 0, 1) * clamp(1 - DLa[p] / (0.6 * Dab[p] + 1e-6), 0, 1) * (1 - Math.max(aH, aS));
      if (!edgeShow.hard) aH = 0;
      if (!edgeShow.soft) aS = 0;
      if (!edgeShow.lost) aL = 0;
      // ondergrond: de foto als vervaagd grijs
      let r = 255 - (255 - g[p]) * 0.3, gg = r, b = r;
      for (const [a, c] of [[aS, SOFT], [aL, LOST], [aH, HARD]]) {
        if (a > 0) { r += (c[0] - r) * a; gg += (c[1] - gg) * a; b += (c[2] - b) * a; }
      }
      d[i] = r; d[i + 1] = gg; d[i + 2] = b; d[i + 3] = 255;
    }
    paint("edges-canvas", out, "edges");
  }

  /* ====================== 7. FOCUS ====================== */
  /* Vervaagde foto; rond het focuspunt (de cursor) wordt het weer scherp.
     Optioneel: buiten de focus verdonkeren, en een vignet vanuit de hoeken. */

  const focusSize = document.getElementById("focus-size");
  const focusBlur = document.getElementById("focus-blur");
  const focusFeather = document.getElementById("focus-feather");
  const focusDark = document.getElementById("focus-dark");
  const focusVignet = document.getElementById("focus-vignet");
  const focusPin = document.getElementById("focus-pin");
  const focusCanvas = document.getElementById("focus-canvas");
  const focusState = { x: 0.5, y: 0.45, pinned: false, blurSrc: null, blurLevel: 0, blurred: null, raf: 0 };

  [focusSize, focusBlur, focusFeather, focusDark, focusVignet].forEach(inp => {
    inp.addEventListener("input", () => {
      document.getElementById(inp.id + "-val").textContent = inp.value;
      requestFocusRender();
    });
  });

  function updatePinBtn() {
    focusPin.classList.toggle("active", focusState.pinned);
    focusPin.textContent = focusState.pinned ? "Vastgezet (klik op het beeld om los te maken)" : "Volgt de cursor";
  }
  focusPin.addEventListener("click", () => { focusState.pinned = !focusState.pinned; updatePinBtn(); });
  updatePinBtn();

  function requestFocusRender() {
    if (focusState.raf || !srcData) return;
    focusState.raf = requestAnimationFrame(() => { focusState.raf = 0; renderFocus(); });
  }

  // cursor en klikken werken op het resultaat én op het origineel ernaast
  function bindFocusCanvas(cv) {
    const pos = e => {
      const r = cv.getBoundingClientRect();
      return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
    };
    cv.addEventListener("pointermove", e => {
      if (focusState.pinned) return;
      [focusState.x, focusState.y] = pos(e);
      requestFocusRender();
    });
    cv.addEventListener("click", e => {
      [focusState.x, focusState.y] = pos(e);
      focusState.pinned = !focusState.pinned;
      updatePinBtn();
      requestFocusRender();
    });
    cv.addEventListener("wheel", e => {
      e.preventDefault();
      focusSize.value = clamp(+focusSize.value + (e.deltaY < 0 ? 2 : -2), +focusSize.min, +focusSize.max);
      document.getElementById("focus-size-val").textContent = focusSize.value;
      requestFocusRender();
    }, { passive: false });
    cv.style.cursor = "crosshair";
  }
  bindFocusCanvas(focusCanvas);
  const focusOrig = document.querySelector("#panel-focus .orig-canvas");
  if (focusOrig) bindFocusCanvas(focusOrig);

  function getFocusBlur(level) {
    if (focusState.blurSrc === srcData && focusState.blurLevel === level) return focusState.blurred;
    const r = Math.max(1, Math.round(Math.max(W, H) * level / 260));
    let b = boxBlur(srcData, W, H, r);
    b = boxBlur(b, W, H, r);
    b = boxBlur(b, W, H, r);                   // 3 keer box ≈ gaussiaans
    focusState.blurSrc = srcData; focusState.blurLevel = level; focusState.blurred = b;
    return b;
  }

  function renderFocus() {
    const blurred = getFocusBlur(+focusBlur.value);
    const minDim = Math.min(W, H);
    const radius = minDim * (+focusSize.value / 100);
    const feather = Math.max(1, radius * (+focusFeather.value / 100) * 1.2);
    const inner = Math.max(0, radius - feather / 2), outer = radius + feather / 2;
    const dark = +focusDark.value / 100;
    const vig = +focusVignet.value / 100;
    const cx = focusState.x * W, cy = focusState.y * H;
    const hx = W / 2, hy = H / 2, cornerD = Math.sqrt(hx * hx + hy * hy);

    const out = new ImageData(W, H);
    const dst = out.data;
    for (let y = 0; y < H; y++) {
      const dy = y - cy, vy = (y - hy) / cornerD;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const dx = x - cx;
        const d = Math.sqrt(dx * dx + dy * dy);
        // 1 = scherp (binnen de cirkel), 0 = vaag (erbuiten), zachte overgang daartussen
        let s = d <= inner ? 1 : d >= outer ? 0 : 1 - (d - inner) / (outer - inner);
        s = s * s * (3 - 2 * s);                // smoothstep
        let mul = 1 - dark * (1 - s);
        if (vig > 0) {
          const vx = (x - hx) / cornerD;
          const t = clamp((Math.sqrt(vx * vx + vy * vy) - 0.35) / 0.65, 0, 1);  // 0 in het midden, 1 in de hoeken
          mul *= 1 - vig * 0.85 * t * t;
        }
        dst[i]     = (srcData[i]     * s + blurred[i]     * (1 - s)) * mul;
        dst[i + 1] = (srcData[i + 1] * s + blurred[i + 1] * (1 - s)) * mul;
        dst[i + 2] = (srcData[i + 2] * s + blurred[i + 2] * (1 - s)) * mul;
        dst[i + 3] = 255;
      }
    }
    paint("focus-canvas", out, "focus");
  }

  /* ====================== 10. EFFECTEN EN DETAILS ====================== */
  /* De bovenste laag van de schilderspiramide: waar liggen de accenten? Per pixel telt het
     kleurverschil met de buren (lichtheid en kleur samen, CIE Lab) mee, voor zover die rand
     scherp is en ook op de grove schaal bestaat (anders is het korrel of craquelé). Over de
     buurt uitgesmeerd geeft dat een kaart; de hoogste toppen krijgen een nummer. */

  const accentArea = document.getElementById("accent-area");
  const accentCount = document.getElementById("accent-count");
  const accentNums = document.getElementById("accent-nums");
  const accentList = document.getElementById("accent-list");
  let accentPunten = [];                    // de genummerde plekken, als deel (0-1) van breedte en hoogte

  [accentArea, accentCount].forEach(inp => inp.addEventListener("input", () => {
    document.getElementById(inp.id + "-val").textContent = inp.value;
    debouncedAccent();
  }));
  accentNums.addEventListener("click", () => { accentNums.classList.toggle("active"); renderAccent(); });
  const debouncedAccent = debounce(() => { if (activeTab === "accent") renderAccent(); }, 60);

  function accentKaart() {
    const { Df, Dc, DfMax, Dab, lo } = edgeFields();
    const n = W * H, A = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      const scherp = Dc[p] > 0.5 ? clamp((Math.min(1, DfMax[p] / Dc[p]) - lo) / (1 - lo), 0, 1) : 0;
      const L = Df[p] / 2.55;
      A[p] = scherp * Math.sqrt(L * L + Dab[p] * Dab[p]) * clamp(Dc[p] / 24 - 0.4, 0, 1);
    }
    const r = Math.max(2, Math.round(Math.max(W, H) * 0.018));
    return boxBlur1(boxBlur1(A, W, H, r), W, H, r);
  }

  // De N hoogste toppen van de kaart, op ruime afstand van elkaar
  function accentToppen(kaart, aantal) {
    const uit = [], af = Math.max(W, H) * 0.14, hoogste = kaart.reduce((m, v) => (v > m ? v : m), 0);
    while (uit.length < aantal) {
      let bv = hoogste * 0.12, bx = -1, by = -1;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const v = kaart[y * W + x];
        if (v > bv && uit.every(q => (q.x * W - x) ** 2 + (q.y * H - y) ** 2 > af * af)) { bv = v; bx = x; by = y; }
      }
      if (bx < 0) break;
      uit.push({ x: (bx + 0.5) / W, y: (by + 0.5) / H });
    }
    return uit;
  }

  // Het donkerste en het lichtste deel (elk 15%) rond een plek: die twee botsen daar
  function accentKleuren(punt) {
    const rad = Math.max(W, H) * 0.05, cx = punt.x * W, cy = punt.y * H, px = [];
    for (let y = Math.max(0, Math.floor(cy - rad)); y < Math.min(H, cy + rad); y++) {
      for (let x = Math.max(0, Math.floor(cx - rad)); x < Math.min(W, cx + rad); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > rad * rad) continue;
        const i = (y * W + x) * 4;
        px.push(rgbToLab(srcData[i], srcData[i + 1], srcData[i + 2]));
      }
    }
    px.sort((a, b) => a[0] - b[0]);
    const deel = Math.max(1, Math.round(px.length * 0.15));
    const gem = lijst => lijst.reduce((s, c) => [s[0] + c[0] / lijst.length, s[1] + c[1] / lijst.length, s[2] + c[2] / lijst.length], [0, 0, 0]);
    return [gem(px.slice(0, deel)), gem(px.slice(-deel))];
  }

  function renderAccent() {
    const kaart = accentKaart(), n = W * H, g = edgeCache.g;
    const grens = Math.max(1e-6, Float32Array.from(kaart).sort()[Math.floor(n * (1 - accentArea.value / 100))]);
    if (!groot) accentPunten = accentToppen(kaart, +accentCount.value);

    // binnen de accenten de foto zelf, daarbuiten vervaagd grijs
    const out = new ImageData(W, H), d = out.data;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const m = clamp((kaart[p] / grens - 0.9) / 0.2, 0, 1), v = 255 - (255 - g[p]) * 0.3;
      for (let c = 0; c < 3; c++) d[i + c] = v + (srcData[i + c] - v) * m;
      d[i + 3] = 255;
    }

    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const ctx = cv.getContext("2d");
    ctx.putImageData(out, 0, 0);
    if (accentNums.classList.contains("active")) {
      const eenheid = Math.max(W, H) / 640, rad = 32 * eenheid, bol = 13 * eenheid;
      ctx.font = `700 ${16 * eenheid}px Roboto, "Segoe UI", sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      accentPunten.forEach((q, k) => {
        const x = q.x * W, y = q.y * H;
        for (const [kleur, dikte] of [["#fff", 5], ["#2f5f8f", 2.5]]) {
          ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2);
          ctx.strokeStyle = kleur; ctx.lineWidth = dikte * eenheid; ctx.stroke();
        }
        const bx = clamp(x - rad * 0.75, bol, W - bol), by = clamp(y - rad * 0.75, bol, H - bol);
        ctx.beginPath(); ctx.arc(bx, by, bol, 0, Math.PI * 2);
        ctx.fillStyle = "#2f5f8f"; ctx.fill();
        ctx.strokeStyle = "#fff"; ctx.lineWidth = 2 * eenheid; ctx.stroke();
        ctx.fillStyle = "#fff"; ctx.fillText(k + 1, bx, by + eenheid);
      });
    }
    paint("accent-canvas", ctx.getImageData(0, 0, W, H), "accent");
    if (groot) return;

    accentList.innerHTML = accentPunten.length ? "" : '<p class="hint">In deze foto zijn geen duidelijke accenten gevonden.</p>';
    accentPunten.forEach((q, k) => {
      const [donker, licht] = accentKleuren(q);
      const el = document.createElement("div"), vlak = c => rgbToHex(...labToRgb(c[0], c[1], c[2]));
      el.className = "accent-punt";
      el.innerHTML = `<div class="accent-paar"><span style="background:${vlak(donker)}"></span><span style="background:${vlak(licht)}"></span></div>` +
        `<span class="vs-num"><strong>${k + 1}</strong> · L* ${Math.round(donker[0])} tegen ${Math.round(licht[0])}</span>`;
      accentList.appendChild(el);
    });
  }

  /* ====================== Groot exporteren ====================== */
  /* Op het scherm rekent de app op 640 px. Voor een bestand volgt dezelfde stap nog een keer, met
     dezelfde instellingen en kleurgroepen, op de maat van de foto zelf (langste zijde hooguit
     EXPORT_DIM). De foto en de tussenresultaten worden zolang omgewisseld; het scherm blijft gelijk. */
  const paintKey = t => (t === "kleur" ? "kleur-result" : t);

  function exportMaat() {
    const s = Math.min(1, EXPORT_DIM / Math.max(bronBeeld.width, bronBeeld.height));
    return [Math.max(1, Math.round(bronBeeld.width * s)), Math.max(1, Math.round(bronBeeld.height * s))];
  }

  // werk: leeg object dat de grote foto en haar tussenresultaten onthoudt tussen meerdere stappen
  function renderGroot(tool, werk = {}) {
    const [w, h] = exportMaat();
    if (w <= W && h <= H) return rendered[paintKey(tool)];
    if (!werk.srcData) {
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      const ctx = cv.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bronBeeld, 0, 0, w, h);
      Object.assign(werk, { srcData: ctx.getImageData(0, 0, w, h).data, smoothCache: {}, labCache: {}, satCache: {}, edgeCache: { src: null } });
    }
    const scherm = { W, H, srcData, smoothCache, labCache, satCache, edgeCache, waarden: { ...valueState }, focus: { ...focusState } };
    try {
      ({ srcData, smoothCache, labCache, satCache, edgeCache } = werk);
      W = w; H = h; S = Math.max(w, h) / MAX_DIM;
      groot = {};
      renderers[tool]();
      return groot[paintKey(tool)];
    } finally {
      groot = null; S = 1;
      ({ W, H, srcData, smoothCache, labCache, satCache, edgeCache } = scherm);
      Object.assign(valueState, scherm.waarden);
      Object.assign(focusState, scherm.focus);
    }
  }

  /* ====================== Exporteren ====================== */

  document.querySelectorAll(".download-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const tool = btn.closest(".tab-panel").id.slice(6);       // "panel-value" -> "value"
      if (!srcData || exportBtn.disabled) return;
      exportBtn.disabled = true;
      setExportStatus("Bezig…");
      await sleep(30);                                          // de melding eerst laten tekenen
      try {
        const beeld = renderGroot(tool);
        downloadBlob(await imageDataToBlob(beeld), `schilder-flow-${btn.dataset.name || "resultaat"}.png`);
        setExportStatus(`✓ PNG gedownload (${beeld.width} × ${beeld.height} px)`);
      } catch (e) {
        setExportStatus("Exporteren mislukt: " + (e && e.message ? e.message : e));
      } finally {
        exportBtn.disabled = false;
      }
    });
  });

  /* ====================== Onderbalk ====================== */
  // (De losse apps staan sinds 23-9 alleen nog op het tabblad Gereedschap.)

  const infoBtn = document.getElementById("info-btn");
  const exportBtn = document.getElementById("export-btn");

  // Onderbalk: Origineel, Info en Exporteren
  function updateBar(tab) {
    const panel = panels[tab];
    infoBtn.classList.toggle("hidden", !panel.querySelector(".info-block"));
    exportBtn.classList.toggle("hidden", !panel.querySelector(".download-btn"));
    origBtn.classList.toggle("hidden", !panel.querySelector(".viewer"));
  }

  infoBtn.addEventListener("click", () => {
    const on = document.body.classList.toggle("show-info");
    infoBtn.classList.toggle("active", on);
    if (on) {
      const block = panels[activeTab].querySelector(".info-block");
      if (block) block.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  exportBtn.addEventListener("click", () => {
    const btn = panels[activeTab].querySelector(".download-btn");
    if (btn) btn.click();
  });

  updateBar("kleur");

  /* ====================== Instellingen onthouden ====================== */
  /* De laatste instelling van elk onderdeel (schuifjes, keuzeknoppen, aan/uit en
     het focuspunt) blijft bewaard in localStorage "sf-instellingen", ook na het
     sluiten van de app. Het aantikken van waarden of kleurkracht-stappen hoort
     bij één foto en wordt niet onthouden. */

  const SETTINGS_KEY = "sf-instellingen";
  const setRanges = [...workspace.querySelectorAll('.tab-panel input[type="range"]')];
  const setSegs = [...workspace.querySelectorAll(".tab-panel .segmented")];
  const setToggles = [...workspace.querySelectorAll(".tab-panel .toggle-btn")].filter(b => b !== focusPin);
  const segKey = seg => seg.id || "verzachten-" + seg.dataset.smooth;
  const toggleKey = btn => btn.id || "randen-" + btn.dataset.kind;

  // Wat een keuzeknop naast de knopkleur nog meer omzet (zelfde als bij klikken, maar zonder te rekenen)
  const SEG_APPLY = {
    "value-method": v => { valueMethod = v; valueMethodNote.textContent = VALUE_METHOD_NOTES[v]; valueState.dirty = true; },
    "sat-mode": v => {
      satMode = v;
      document.querySelectorAll(".sat-steps-only").forEach(el => el.classList.toggle("hidden", v !== "steps"));
      document.querySelectorAll(".sat-accent-only").forEach(el => el.classList.toggle("hidden", v !== "accent"));
    },
    "shape-method": v => { shapeMethod = v; shapeMethodNote.textContent = METHOD_NOTES[v]; },
    "drawing-style": v => {
      drawingStyle = v; drawingStyleNote.textContent = STYLE_NOTES[v];
      drawingStrokeCtrl.classList.toggle("hidden", v !== "contour");
    },
  };

  // Is in Projecten een ander project geopend, dan hoort dit tabblad bij het oude: niets meer bewaren, opnieuw laden.
  const projectNu = () => { try { return localStorage.getItem("sf-project-wissel"); } catch (e) { return null; } };
  const projectBegin = projectNu();
  ["focus", "visibilitychange"].forEach(ev => window.addEventListener(ev, () => {
    if (!document.hidden && projectNu() !== projectBegin) location.reload();
  }));

  function saveSettings() {
    if (projectNu() !== projectBegin) return;
    const s = { schuifjes: {}, keuzes: {}, aanUit: {},
                focus: { x: focusState.x, y: focusState.y, vast: focusState.pinned } };
    setRanges.forEach(inp => { s.schuifjes[inp.id] = +inp.value; });
    setSegs.forEach(seg => {
      const act = seg.querySelector(".seg-btn.active");
      if (act) s.keuzes[segKey(seg)] = act.dataset.val;
    });
    setToggles.forEach(btn => { s.aanUit[toggleKey(btn)] = btn.classList.contains("active"); });
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* geen opslag */ }
  }

  function restoreSettings() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"); } catch (e) { s = null; }
    if (!s || typeof s !== "object") return;
    const r = s.schuifjes || {}, k = s.keuzes || {}, t = s.aanUit || {};
    setRanges.forEach(inp => {
      if (typeof r[inp.id] !== "number") return;
      inp.value = r[inp.id];                                   // de browser houdt min/max aan
      const lbl = document.getElementById(inp.id + "-val");
      if (lbl) lbl.textContent = inp.value;
    });
    setSegs.forEach(seg => {
      const key = segKey(seg), v = k[key];
      const btn = [...seg.querySelectorAll(".seg-btn")].find(b => b.dataset.val === v);
      if (!btn) return;
      seg.querySelectorAll(".seg-btn").forEach(b => b.classList.toggle("active", b === btn));
      if (seg.dataset.smooth) smoothing[seg.dataset.smooth] = v;
      else if (SEG_APPLY[key]) SEG_APPLY[key](v);
    });
    setToggles.forEach(btn => {
      const v = t[toggleKey(btn)];
      if (typeof v !== "boolean") return;
      btn.classList.toggle("active", v);
      if (btn.dataset.kind) edgeShow[btn.dataset.kind] = v;
    });
    const f = s.focus;
    if (f && typeof f.x === "number" && typeof f.y === "number") {
      focusState.x = clamp(f.x, 0, 1); focusState.y = clamp(f.y, 0, 1);
      focusState.pinned = f.vast === true;
      updatePinBtn();
    }
  }

  restoreSettings();
  const debouncedSave = debounce(saveSettings, 300);
  ["input", "click", "wheel", "pointermove"].forEach(ev => workspace.addEventListener(ev, debouncedSave, { passive: true }));
  window.addEventListener("pagehide", saveSettings);

  /* ====================== Alle stappen exporteren ====================== */
  /* Kies een map; daarin komt een nieuwe map met de bron (00), elke stap met de
     huidige instellingen als PNG (01-10) en een instellingen.txt. Zonder
     mappen-toegang in de browser (bv. Safari, Firefox) wordt het één ZIP. */

  const exportAllBtn = document.getElementById("export-all-btn");
  const exportAllStatus = document.getElementById("export-all-status");
  const sleep = ms => new Promise(res => setTimeout(res, ms));
  const pad2 = v => String(v).padStart(2, "0");
  const safeName = s => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);

  function setExportStatus(msg) { exportAllStatus.textContent = msg; exportAllStatus.title = msg; }

  // Wacht tot elke stap voor deze foto getekend is (de voorbeeldtegels lopen nog
  // misschien; "Vereenvoudigen · Randen" rekent een paar seconden).
  async function waitForSteps() {
    const missing = () => STEPS.filter(t => paintedFor[paintKey(t)] !== srcData);
    for (let i = 0; i < 300 && missing().length; i++) {
      if (i === 15) missing().forEach(t => { if (shapeBusy.classList.contains("hidden") || t !== "shape") renderers[t](); });
      await sleep(100);
    }
    return missing().length === 0;
  }

  const imageDataToBlob = img => new Promise((res, rej) => {
    const cv = document.createElement("canvas");
    cv.width = img.width; cv.height = img.height;
    cv.getContext("2d").putImageData(img, 0, 0);
    cv.toBlob(b => (b ? res(b) : rej(new Error("PNG kon niet worden gemaakt"))), "image/png");
  });

  // Leesbaar overzicht van de instellingen per stap, uit de bedieningselementen zelf
  function settingsText(names, when) {
    const lines = [
      "Schilder Flow – alle stappen",
      "Foto: " + (sourceFile ? sourceFile.name : "onbekend") + "  (geanalyseerd op " + W + " × " + H + " px)",
      "Afbeeldingen: " + exportMaat().join(" × ") + " px",
      "Gemaakt: " + when,
      "",
    ];
    STEPS.forEach((t, i) => {
      const tab = document.querySelector(`.tab-btn[data-tab="${t}"]`);
      lines.push(`${pad2(i + 1)}  ${tab ? tab.dataset.title : t}  →  ${names[i]}`);
      panels[t].querySelectorAll(".controls .ctrl").forEach(ctrl => {
        if (ctrl.classList.contains("hidden")) return;
        const lab = ctrl.querySelector("label");
        const name = lab && lab.firstChild ? lab.firstChild.textContent.trim() : "";
        let val = "";
        const range = ctrl.querySelector('input[type="range"]');
        const seg = ctrl.querySelector(".segmented");
        const togs = [...ctrl.querySelectorAll(".toggle-btn")];
        if (range) val = range.value;
        else if (seg) { const a = seg.querySelector(".seg-btn.active"); val = a ? a.textContent.trim() : ""; }
        else if (togs.includes(focusPin)) {
          val = `${Math.round(focusState.x * 100)}% van links, ${Math.round(focusState.y * 100)}% van boven` +
                (focusState.pinned ? " (vastgezet)" : "");
        } else if (togs.length === 1) val = togs[0].textContent.trim() + ": " + (togs[0].classList.contains("active") ? "aan" : "uit");
        else if (togs.length) val = togs.filter(b => b.classList.contains("active")).map(b => b.textContent.trim()).join(", ") || "niets";
        if (name || val) lines.push(`      ${name}: ${val}`);
      });
      if (t === "kleur") {
        const hex = [...kleurPalette.querySelectorAll(".swatch-hex")].map(e => e.textContent.trim());
        if (hex.length) lines.push("      Kleuren: " + hex.join("  "));
      }
      if (t === "accent") {
        accentList.querySelectorAll(".vs-num").forEach(e => lines.push("      Plek " + e.textContent.trim()));
      }
      if (t === "value") {
        const nums = [...valueSwatches.querySelectorAll(".vs-num")].map(e => e.textContent.trim());
        if (nums.length) lines.push("      Waarden (lichtheid L*, 0 = zwart, 100 = wit): " + nums.join("  "));
      }
      lines.push("");
    });
    return lines.join("\r\n");                     // Windows-regeleindes: opent overal netjes
  }

  async function collectFiles(when) {
    await sleep(250);                              // lopende schuifjes even laten bijwerken
    if (!(await waitForSteps())) throw new Error("niet alle stappen zijn klaar");
    const files = [];
    if (sourceFile) {
      const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[sourceFile.type]
        || (sourceFile.name.split(".").pop() || "jpg").toLowerCase();
      files.push({ name: "00-bron." + ext, blob: sourceFile });
    }
    const names = STEPS.map((t, i) => `${pad2(i + 1)}-${panels[t].querySelector(".download-btn").dataset.name}.png`);
    const werk = {};
    for (let i = 0; i < STEPS.length; i++) {
      setExportStatus(`Bezig… stap ${i + 1} van ${STEPS.length}`);
      await sleep(30);
      files.push({ name: names[i], blob: await imageDataToBlob(renderGroot(STEPS[i], werk)) });
    }
    files.push({ name: "instellingen.txt", blob: new Blob([settingsText(names, when)], { type: "text/plain;charset=utf-8" }) });
    return files;
  }

  /* --- ZIP zonder compressie (terugval als de browser geen mappen kan maken) --- */
  const CRC_TABLE = (() => {
    const tb = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; tb[n] = c >>> 0; }
    return tb;
  })();
  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  async function makeZip(folder, files, d) {
    const enc = new TextEncoder(), parts = [], central = [];
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let offset = 0;
    for (const f of files) {
      const data = new Uint8Array(await f.blob.arrayBuffer());
      const name = enc.encode(folder + "/" + f.name), crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); // 0x0800 = UTF-8-namen
      lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
      parts.push(lh, name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(ch, name);
      offset += 30 + name.length + data.length;
    }
    const size = central.reduce((s, p) => s + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, size, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: "application/zip" });
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  exportAllBtn.addEventListener("click", async () => {
    if (!srcData || exportAllBtn.disabled) return;
    const d = new Date();
    const when = `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const base = safeName((sourceFile ? sourceFile.name : "foto").replace(/\.[^.]+$/, "")) || "foto";
    const folder = `${base} - alle stappen - ${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}.${pad2(d.getMinutes())}`;

    // De mapkeuze moet direct na de klik komen (de browser vraagt een gebruikersactie)
    let parent = null;
    if (window.showDirectoryPicker) {
      try {
        parent = await window.showDirectoryPicker({ id: "schilderflow-alle-stappen", mode: "readwrite" });
      } catch (e) {
        if (e && e.name === "AbortError") { setExportStatus(""); return; }
        parent = null;                                 // geen toegang: dan als ZIP
      }
    }
    exportAllBtn.disabled = true;
    setExportStatus("Bezig…");
    try {
      const files = await collectFiles(when);
      if (parent) {
        const dir = await parent.getDirectoryHandle(folder, { create: true });
        for (const f of files) {
          const fh = await dir.getFileHandle(f.name, { create: true });
          const w = await fh.createWritable();
          await w.write(f.blob);
          await w.close();
        }
        setExportStatus(`✓ Map “${folder}” gemaakt in “${parent.name}” (${files.length} bestanden)`);
      } else {
        downloadBlob(await makeZip(folder, files, d), folder + ".zip");
        setExportStatus(`✓ ${folder}.zip gedownload (${files.length} bestanden)`);
      }
    } catch (e) {
      setExportStatus("Exporteren mislukt: " + (e && e.message ? e.message : e));
    } finally {
      exportAllBtn.disabled = false;
    }
  });

  /* ====================== Stuur naar… ====================== */
  /* Opent de geladen foto (het bestand zelf, dus op volle grootte) in een ander gereedschap.
     stuurNaar() staat in het blok "Foto binnenhalen" onderaan de pagina. */

  const sendBtn = document.getElementById("send-btn");
  const sendMenu = document.getElementById("send-menu");
  const toonSendMenu = aan => {
    sendMenu.classList.toggle("hidden", !aan);
    sendBtn.classList.toggle("active", aan);
    sendBtn.setAttribute("aria-expanded", aan);
  };
  document.querySelectorAll(".tool-tile[data-stuur]").forEach(tegel => {
    const knop = document.createElement("button"), icoon = document.createElement("span");
    knop.className = "send-item";
    icoon.setAttribute("aria-hidden", "true");
    icoon.textContent = tegel.querySelector(".tool-tile-icon").textContent;
    knop.append(icoon, tegel.querySelector(".tool-name").textContent);
    knop.addEventListener("click", () => {
      toonSendMenu(false);
      stuurNaar(tegel.getAttribute("href"), [sourceFile]).catch(e => toonMelding(e.message));
    });
    document.getElementById("send-list").appendChild(knop);
  });
  sendBtn.addEventListener("click", () => { toonSendMenu(sendMenu.classList.contains("hidden")); });
  document.addEventListener("click", e => { if (!e.target.closest("#send-menu, #send-btn")) toonSendMenu(false); });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !sendMenu.classList.contains("hidden")) { toonSendMenu(false); sendBtn.focus(); }
  });

  // Verder met de vorige foto: met de knop op het startscherm, of meteen vanuit Projecten (?verder=1)
  document.getElementById("verder-open").addEventListener("click", verderMetFoto);
  document.getElementById("verder-wis").addEventListener("click", () => {
    metBewaard("readwrite", werk => { werk.delete("klein"); return werk.delete("foto"); }).then(toonVerder).catch(() => { /* geen opslag */ });
  });
  toonVerder();
  if (new URLSearchParams(location.search).has("verder")) verderMetFoto();

  /* Een foto krijgen met ?handoff=1: als dataURL in localStorage "sf-handoff", met in "sf-handoff-naam"
     de naam. (Een hoger nummer leest het blok "Foto binnenhalen" onderaan de pagina.) */
  if (new URLSearchParams(location.search).get("handoff") === "1") {
    let src = null, naam = "";
    try { src = localStorage.getItem("sf-handoff"); localStorage.removeItem("sf-handoff"); } catch (e) { src = null; }
    try { naam = localStorage.getItem("sf-handoff-naam") || ""; localStorage.removeItem("sf-handoff-naam"); } catch (e) { naam = ""; }
    if (src && src.startsWith("data:image/")) {
      try {
        handleFile(alsBestand(src, (safeName(naam) || "verzamelbord") + ".jpg"));
      } catch (e) {}
    }
    try { history.replaceState(null, "", location.pathname); } catch (e) {}
  }

})();
