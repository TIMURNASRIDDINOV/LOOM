/* ================================================================
  LOOM 3D T-Shirt Configurator — configurator.js
  Three.js r128 | GLTFLoader | OrbitControls
  ================================================================ */

"use strict";

// ================================================================
// SECTION 1 — CONSTANTS
// ================================================================

const TEX_SIZE = 2048; // Offscreen texture canvas dimensions (2048 for crisp logo quality)

// ── Print geometry ───────────────────────────────────────────────
// The print rect is the DTG platen projected into texture space. It cannot be one
// shared constant: normalizeModelUVsGlobally() packs every UV island into one
// atlas, and the front/back islands land at different offsets AND different
// scales, so a single rect can only ever be correct for one of them. Each view's
// rect is therefore measured off its own mesh in resolvePrintRects().
const PLATEN_CM = { w: 30, h: 40 }; // A3 DTG platen — matches admin/assets/order-detail.js
// The panel's full atlas width spans the garment's ~54 cm front width, so the
// 30 cm platen is ~0.55 of it. Top margin is expressed against the platen width
// (0.20 × 30 cm = 6 cm below the neckline) so both stay in proportion.
// These are the defaults; a product's config.print_area replaces all three
// (applyPrintArea, LOOM-166).
let PLATEN_W_FRAC = 0.55;
let PLATEN_TOP_FRAC = 0.20;

// Pre-mesh fallback, and the unit basis for the UI's px/% sliders: a font-size of
// 160 means 160px in a rect this tall, scaled proportionally in any real rect.
const LEGACY_PRINT_AREA = { x: 560, y: 360, w: 928, h: 1120 };
const REF_RECT = { w: LEGACY_PRINT_AREA.w, h: LEGACY_PRINT_AREA.h };

// Resolved per view once the model's mesh is available (see resolvePrintRects).
//
// Seeded with the values resolvePrintRects() measured off the tee that used
// to be bundled here (removed in LOOM-337), rather than with LEGACY_PRINT_AREA.
// The 3D model is only loaded when the user opens the preview, but the FLAT editor derives its
// print-band aspect from these (_flatPrintRectIn: `rect.h = rect.w / (pr.w / pr.h)`),
// and it is on screen from the first frame. Seeding with LEGACY's 0.8286 would
// show a 10.5% too-tall band until the preview was opened.
//
// Every product now brings its own model, so these are only the seed:
// applyPrintArea sets the product's platen on them, and the product's own mesh
// re-measures them when the preview opens. With no product model (no glb_url,
// or the catalogue call failed) there is no 3D and these seeds stay as they are.
const DEFAULT_PRINT_RECTS = {
  front: { x: 621.4077537536621, y: 449.80019195556645, w: 769.0009597778321, h: 1025.3346130371094 },
  back:  { x: 669.6164901733398, y: 322.6587879943848,  w: 768.8689483642579, h: 1025.1585978190105 },
};
const PRINT_RECTS = { front: { ...DEFAULT_PRINT_RECTS.front }, back: { ...DEFAULT_PRINT_RECTS.back } };
function printRect(view) {
  return PRINT_RECTS[view || designState.activeView] || LEGACY_PRINT_AREA;
}

// Live bounding boxes (texture-space) of each element, recomputed on every
// drawTexture() — keyed by element id, used for hit testing + resize handles.
const _boxes = { front: {}, back: {} };
// When true, drawTexture() paints a selection outline + corner handles for the
// active element. Turned OFF transiently around snapshots/exports so handles
// never bake into the saved PNG / order preview.
let _showHandles = true;
const HANDLE_TEX = 90; // corner-handle grab radius, in texture px (comfortable target)
const SEL_PAD = 26;    // gap between element and the drawn selection box / handles

// Camera views are finalized by auto-fit after the model loads.
const CAM_VIEWS = {
  front: { x: 0, y: 0, z: 3.2 },
  back: { x: 0, y: 0, z: -3.2 },
};

// Filled after auto-fit so the reset-view button can snap back.
const INITIAL_VIEW = {
  position: null, // THREE.Vector3
  target: null, // THREE.Vector3
};

// Garment facing axis, cached at fit time (the model never moves afterwards).
let _garmentFacing = null;

// Available shirt colors
// Garment colours. Adding one is a single entry here — the swatches, the order
// summary name, the reset default and the flat editor's tint all read from this
// list. `i18n` is the dictionary key for the human name; `light` marks colours
// that need an outline on a light background to be visible as a swatch.
const SHIRT_COLORS = [
  { hex: "#FFFFFF", name: "Белый",  i18n: "cfg.colorWhite", light: true },
  { hex: "#000000", name: "Чёрный", i18n: "cfg.colorBlack" },
];

/** The colour a fresh design starts on, and the one Reset returns to. */
let DEFAULT_SHIRT_COLOR = SHIRT_COLORS[0].hex;

function shirtColorDef(hex) {
  const h = String(hex || "").toUpperCase();
  return SHIRT_COLORS.find((c) => c.hex.toUpperCase() === h) || null;
}

/** A colour's name in the visitor's language. Config colours carry their own. */
function colorLabel(def) {
  if (def.names) {
    let lang = "ru";
    try { if (window.LOOM_I18N) lang = window.LOOM_I18N.getLang(); } catch (e) {}
    return def.names[lang] || def.names.ru || def.hex;
  }
  return def.i18n ? CT(def.i18n, def.name) : def.name;
}

/** True when the colour is on the product's list and switched on. */
function colorAvailable(hex) {
  const def = shirtColorDef(hex);
  return !!def && def.available !== false;
}

// Font options, grouped for the font sheet (LOOM-369). `gf: true` = a Google
// Font (OFL) that loadFontCss() loads lazily; every one has Latin +
// Cyrillic glyphs. Pacifico is already in configurator.html's <link>.
// admin/order.html loads the same Google list so the order reconstruction
// draws the buyer's font. A saved design stores `value`, so never rename one.
const FONT_CATS = [
  ["classic", "cfg.fontCatClassic", "Простые"],
  ["bold", "cfg.fontCatBold", "Жирные"],
  ["effect", "cfg.fontCatEffect", "С эффектом"],
  ["script", "cfg.fontCatScript", "Рукописные"],
  ["pixel", "cfg.fontCatPixel", "Пиксельные"],
];
const _sys = (cat, ...names) => names.map((value) => ({ value, label: value, cat }));
const _gf = (cat, ...names) => names.map((value) => ({ value, label: value, cat, gf: true }));
const FONT_OPTIONS = [
  ..._sys("classic", "Arial", "Georgia", "Courier New"),
  ..._gf("classic", "Oswald", "Yeseva One", "Comfortaa", "Tektur"),
  ..._sys("bold", "Impact"),
  ..._gf("bold", "Unbounded", "Dela Gothic One", "Russo One", "Rubik Mono One", "Climate Crisis", "Oi"),
  ..._gf("effect", "Rubik Glitch", "Rubik Spray Paint", "Rubik Wet Paint", "Rubik Dirt", "Rubik Puddles",
    "Rubik Beastly", "Rubik Microbe", "Rubik Moonrocks", "Rubik Burned", "Rubik Iso", "Rubik Vinyl",
    "Rubik 80s Fade", "Rubik Bubbles", "Rubik Doodle Shadow", "Kablammo"),
  ..._sys("script", "Pacifico"),
  ..._gf("script", "Lobster", "Caveat", "Marck Script", "Amatic SC", "Shantell Sans"),
  ..._gf("pixel", "Press Start 2P", "Pixelify Sans"),
];

// Canvas text never triggers a web-font download by itself, so a design that
// names a font the page has not loaded yet (a reopened bag item, a restored
// draft) would bake in the fallback face. Load it once, then re-bake the view.
const _fontLoads = new Set();
function ensureFont(font, view) {
  if (!font || _fontLoads.has(font) || !document.fonts) return;
  _fontLoads.add(font);
  if (_isWebFont(font)) loadFontCss();
  // The sample text matters: Google serves Latin and Cyrillic as separate
  // files, and load() fetches only the files whose range covers this text.
  document.fonts.load(`24px "${font}"`, "AaЯя").then(() => drawTexture(view), () => {});
}

const _isWebFont = (font) => FONT_OPTIONS.some((f) => f.gf && f.value === font);

/** The Google stylesheet of every print font (178 KB): asked for with the first text, not on page load. */
let _fontCss = null;
function loadFontCss() {
  if (_fontCss) return _fontCss;
  const families = FONT_OPTIONS.filter((f) => f.gf)
    .map((f) => "family=" + f.value.replace(/ /g, "+")).join("&");
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "https://fonts.googleapis.com/css2?" + families + "&display=swap";
  _fontCss = new Promise((done) => {
    // A font load asked for before this CSS arrived found no face: retry them all.
    link.onload = () => {
      _fontLoads.clear();
      try { drawTexture("front"); drawTexture("back"); } catch (e) { /* not ready */ }
      done();
    };
    link.onerror = () => { _fontCss = null; link.remove(); done(); };
  });
  document.head.appendChild(link);
  return _fontCss;
}

/** Before the print file is drawn: the fonts of its texts are here (4 s at most). */
function _printFontsReady() {
  const texts = ["front", "back"].flatMap(_viewTexts).filter((e) => _isWebFont(e.font));
  if (!texts.length || !document.fonts) return Promise.resolve();
  const all = loadFontCss().then(() => Promise.all(texts.map((e) => document.fonts.load(`24px "${e.font}"`, e.content).catch(() => {}))));
  return Promise.race([all, new Promise((done) => setTimeout(done, 4000))]);
}

// API base — resolved via config.js if available
function getApiBase() {
  if (window.LOOM_CONFIG) return window.LOOM_CONFIG.API_BASE;
  const h = window.location.hostname;
  return (h === "localhost" || h === "127.0.0.1")
    ? "http://localhost:8787"
    : "https://api.loomdesign.uz";
}

// i18n helper — translate a key with a Russian fallback when i18n.js is absent
/**
 * Funnel step. Fires at most once per session (track.js dedupes), never throws,
 * and does nothing at all if track.js failed to load — analytics must never be
 * able to break the configurator.
 */
function trackStep(event) {
  try { if (window.LOOM_TRACK) window.LOOM_TRACK.event(event); } catch (e) {}
}

function CT(key, fallback) {
  try { return (window.LOOM_I18N ? window.LOOM_I18N.t(key) : fallback) || fallback; }
  catch (e) { return fallback; }
}

// Product loaded from API (null = using local fallback)
let currentProduct = null;
// LOOM-226: a 'blank' product is sold with colour and size only — no print tools.
let _blankOnly = false;

// Color name lookup for UI display
const COLOR_NAMES = {};
SHIRT_COLORS.forEach((c) => {
  COLOR_NAMES[c.hex] = c.name;
});

// ================================================================
// SECTION 2 — STATE
// ================================================================

// Each view holds an ordered list of elements (text / logo), drawn back-to-front.
// Positions are stored NORMALISED (0–1) inside that view's print rect, so front
// and back share one coordinate space — nx 0.5 is the garment centreline on both
// — and re-measuring a rect never moves existing artwork.
const designState = {
  shirtColor: DEFAULT_SHIRT_COLOR,
  activeView: "front",

  front: { elements: [], selId: null },
  back: { elements: [], selId: null },
};

// Uploaded logo file metadata, keyed by ELEMENT id (for order submission).
const uploadedFileData = {};

let _elSeq = 0;
function _uid() { return "e" + (++_elSeq) + "_" + Date.now().toString(36); }

function newTextElement(over) {
  return Object.assign({
    id: _uid(), type: "text",
    nx: 0.5, ny: 0.32, rotation: 0,
    content: "", font: "Arial", size: 160,
    color: "#000000", bold: false, italic: false,
  }, over || {});
}

function newImageElement(over) {
  return Object.assign({
    id: _uid(), type: "image",
    nx: 0.5, ny: 0.28, rotation: 0,
    img: null, name: "", scalePct: 100, key: null,
  }, over || {});
}

// ── Element accessors ────────────────────────────────────────────
function elementsOf(view) { return designState[view || designState.activeView].elements; }

function selectedElement(view) {
  const v = view || designState.activeView;
  const st = designState[v];
  return st.elements.find((e) => e.id === st.selId) || null;
}

function elementById(id, view) {
  return elementsOf(view).find((e) => e.id === id) || null;
}

/** Select an element (or null) in the active view and refresh the panel + overlay. */
function selectElement(id, opts) {
  const st = designState[designState.activeView];
  if (st.selId === id) return;
  st.selId = id;
  syncPanelFromState();
  if (!opts || opts.redraw !== false) redrawActive();
}

/** Does this view have anything on it? Untouched sample text counts: it is on screen. */
function _viewHasContent(view) {
  return elementsOf(view).some((e) => e.type === "text" ? !!e.content : !!e.img);
}

/** Does this view have printable artwork? Untouched sample text is preview-only. */
function _viewHasPrint(view) {
  return elementsOf(view).some((e) => e.type === "text" ? !!e.content && !e.placeholder : !!e.img);
}

// ── Normalised ⇄ texture-space conversion ────────────────────────
// nx/ny are fractions of the print rect; size/scalePct are expressed against
// REF_RECT so the UI sliders keep their familiar px / % ranges on any garment.
// The (nx, ny) → texture map is the measured grid: nx 0.5 is the garment's
// visual centreline and ny steps are LEVEL on the garment, so placement reads
// straight on a leaning, tilted-unwrap mesh instead of following the atlas.
function elTexX(el, view) { return texXYAt(view, el.nx, el.ny)[0]; }
function elTexY(el, view) { return texXYAt(view, el.nx, el.ny)[1]; }
function elTexSize(el, view) { return el.size * (printRect(view).h / REF_RECT.h); }
function elTexImgMax(el, view) {
  return (el.scalePct / 100) * (TEX_SIZE * 0.30) * (printRect(view).w / REF_RECT.w);
}
function setElTexPos(el, tx, ty, view) {
  // Invert texXYAt with a few Newton steps on the bilinear surface. The map is
  // near-affine (a gently warped rectangle), so this converges in 2-3 steps;
  // texXYAt extrapolates past the borders, keeping the derivative alive there.
  const r = printRect(view);
  let u = (tx - r.x) / r.w, v = (ty - r.y) / r.h;
  for (let k = 0; k < 8; k++) {
    const p = texXYAt(view, u, v);
    const ex = p[0] - tx, ey = p[1] - ty;
    if (Math.abs(ex) < 0.1 && Math.abs(ey) < 0.1) break;
    const h = 0.01;
    const pu = texXYAt(view, u + h, v), pv = texXYAt(view, u, v + h);
    const a = (pu[0] - p[0]) / h, c = (pu[1] - p[1]) / h;
    const b = (pv[0] - p[0]) / h, d = (pv[1] - p[1]) / h;
    const det = a * d - b * c || 1e-6;
    u -= (d * ex - b * ey) / det;
    v -= (-c * ex + a * ey) / det;
    u = Math.max(-0.5, Math.min(1.5, u));
    v = Math.max(-0.5, Math.min(1.5, v));
  }
  el.nx = u;
  el.ny = v;
}

/**
 * Effective font size: the user's chosen size, capped so the string still fits
 * the print rect. Anything wider than the rect is simply cropped out of the print
 * master, so a long line has to shrink. Derived (never written back to el.size),
 * which means deleting characters grows the text back to the size they picked.
 */
function elTextFitSize(el, view, ctx) {
  return elTextFitSizeIn(el, printRect(view), ctx);
}

function elTextFitSizeIn(el, rect, ctx) {
  const size = el.size * (rect.h / REF_RECT.h);
  if (!el.content) return size;
  const weight = el.bold ? "bold" : "normal";
  const style = el.italic ? "italic" : "normal";
  ctx.save();
  ctx.font = `${style} ${weight} ${size}px "${el.font}"`;
  const w = ctx.measureText(el.content).width;
  ctx.restore();
  const maxW = rect.w * 0.98;
  return w > maxW ? Math.max(1, size * (maxW / w)) : size;
}

// Selected shirt size. No default: an order must never carry a size the
// customer did not pick (LOOM-179). sizeChosen() gates the way to step 3.
let selectedSize = null;

// True while a file pick started from "+ Логотип" (add a layer) rather than from
// the upload area (replace the selected layer's artwork).
let _pendingLogoIsNew = false;

// ================================================================
// SECTION 3 — THREE.JS GLOBALS
// ================================================================

let scene, camera, renderer, controls;
let shirtObject = null;
let shirtMaterials = [];
let frontPrintMaterials = [];
let backPrintMaterials = [];
let plainColorMaterials = [];
// Front/back body meshes + their extracted (UV → world-position) triangles, used
// by the 2D editor to map texture coords to screen exactly (no raycasting).
let frontBodyMeshes = [], backBodyMeshes = [];
let _meshTris = { front: null, back: null };


// Per-view canvas textures
let frontTexCanvas, backTexCanvas, plainTexCanvas;
let frontTexture, backTexture, plainTexture;

// Camera animation state (smooth lerp)
const camAnim = {
  active: false,
  targetX: CAM_VIEWS.front.x,
  targetY: CAM_VIEWS.front.y,
  targetZ: CAM_VIEWS.front.z,
  targetLookX: 0,
  targetLookY: 0,
  targetLookZ: 0,
};

// ================================================================
// SECTION 4 — ENTRY POINT
// ================================================================

document.addEventListener("DOMContentLoaded", async function () {
  // three.js and the garment are NOT loaded here — see SECTION 4B. The editing
  // surface is the flat face; the 3D is a preview behind an interaction.
  initCanvasTextures();

  // UI first — nothing in it depends on the product, and a slow /api/products
  // response must not leave dead controls. The render loop starts with the
  // renderer, in ensurePreview3D(); in flat mode it only ever early-returned.
  initUI();
  document.documentElement.classList.remove("cfg-atl-boot"); // LOOM-341: the Atelye rows are built
  bindPreview3DPrefetch();
  if (!/[?&](slug|item)=/.test(location.search)) { // the default garment is the tee: its photo now, not the drawing first
    applyFlatArt(PHOTO_ART["tshirt-regular"]);
    _flatArtHold = false;
    renderFlatEditor();
  }

  // Auth nav
  if (window.LOOM_AUTH) window.LOOM_AUTH.renderAuthNav();

  // Editing a bag item? Resolve its product slug BEFORE the product load,
  // then re-apply the saved design once textures are ready.
  const editItem = await prepareCartEdit();

  // Resolve the product from ?slug=. This only records which GLB to use —
  // the model itself is fetched when the preview is opened (SECTION 4B).
  _productReady = loadProductFromSlug().finally(() => { _flatArtHold = false; renderFlatEditor(); });
  await _productReady;

  _blankOnly = !!currentProduct && currentProduct.product_type === "blank";
  if (_blankOnly) {
    document.body.classList.add("blank-only");
    // Text or a file added while the product was loading is not sold here.
    for (const view of ["front", "back"]) { designState[view].elements = []; designState[view].selId = null; }
    for (const id in uploadedFileData) delete uploadedFileData[id];
    redrawActive();
    updateViewToggleMarkers(); // the CTA and the side markers
    setStep("color");
    setFlatMode(false);
  }

  if (editItem) applyCartEditDesign(editItem);
  // Back from the Telegram sign-in after the page was closed or reloaded.
  else if (window.LOOM_LOGIN_MODAL && window.LOOM_LOGIN_MODAL.pending()) resumeLogin();
  // A design chosen in the marketplace lands last, so it sits on top of a
  // restored cart design rather than being overwritten by it.
  else {
    let art = null;
    try { art = sessionStorage.getItem(PENDING_ART_KEY); } catch (e) { /* private mode */ }
    applyPendingArtwork();
    tplFromUrl(); // LOOM-401: ?tpl opens the templates
    if (!art) draftOffer();
  }
});

// LOOM-362: Instagram's browser often drops the page while the buyer is in
// Telegram. The modal kept the bot session; the design was saved before the
// trip. Restore it, finish the sign-in, then do what the buyer tapped.
async function resumeLogin() {
  const intent = window.LOOM_LOGIN_MODAL.pending().intent;
  await loadLayout(true);
  try { await window.LOOM_LOGIN_MODAL.resume(); } catch (e) { return; } // closed by the buyer
  if (intent === "buy") { if (await addToCart({ openDrawer: false })) location.href = "checkout.html"; }
  else addToCart();
}

// ── Edit-from-cart (configurator.html?item=ID) ──────────────────
// Fetches the caller's cart item, points ?slug at its product, and later
// rehydrates designState (text layers + logo pixels via the ownership-checked
// /api/cart/:id/file/* routes).
async function prepareCartEdit() {
  const qs = new URLSearchParams(location.search);
  const id = parseInt(qs.get("item") || "", 10);
  if (!id) return null;
  try {
    const res = await fetch(getApiBase() + "/api/cart/" + id, { headers: _authHeaders(false), credentials: "include" });
    if (!res.ok) return null;
    const item = await res.json();
    window.__loomEditingCartItem = item.id;
    // Resolve the slug so loadProductFromSlug opens the SAME product (GLB,
    // price, config). The API sends it with the item, even for a disabled
    // product; an older API only has the active list, which is an object.
    if (item.product_id && !qs.get("slug")) {
      try {
        let slug = item.product_slug;
        if (!slug) {
          const pr = await fetch(getApiBase() + "/api/products");
          const list = pr.ok ? await pr.json() : null;
          const items = Array.isArray(list) ? list : (list && list.products) || [];
          const p = items.find((x) => x.id === item.product_id);
          slug = p && p.slug;
        }
        if (slug) {
          const url = new URL(location.href);
          url.searchParams.set("slug", slug);
          history.replaceState(null, "", url.toString());
        }
      } catch (e) { /* default model is an acceptable fallback */ }
    }
    return item;
  } catch (e) { return null; }
}

// Legacy design_json (no `v`) → element list. Old x/y are raw texture px measured
// against LEGACY_PRINT_AREA, so normalise through THAT rect, not the live one —
// otherwise reopening an old cart item would shift the artwork.
function _legacyViewToElements(srcL) {
  const L = LEGACY_PRINT_AREA;
  const norm = (s, fbX, fbY) => ({
    nx: ((s.x != null ? s.x : fbX) - L.x) / L.w,
    ny: ((s.y != null ? s.y : fbY) - L.y) / L.h,
  });
  const out = [];
  if (srcL.image && srcL.image.name) {
    out.push(Object.assign(
      { type: "image", rotation: srcL.image.rotation || 0, name: srcL.image.name, scalePct: srcL.image.scalePct || 100, key: null },
      norm(srcL.image, TEX_SIZE / 2, TEX_SIZE * 0.30),
    ));
  }
  if (srcL.text && srcL.text.content) {
    out.push(Object.assign(
      {
        type: "text", rotation: srcL.text.rotation || 0,
        content: srcL.text.content, font: srcL.text.font, size: srcL.text.size,
        color: srcL.text.color, bold: !!srcL.text.bold, italic: !!srcL.text.italic,
      },
      norm(srcL.text, TEX_SIZE / 2, TEX_SIZE * 0.35),
    ));
  }
  return out; // image first — matches the legacy draw order (image under text)
}

async function applyCartEditDesign(item) {
  let d = {};
  try { d = JSON.parse(item.design_json || "{}"); } catch (e) { return; }

  if (d.shirtColor) selectShirtColor(d.shirtColor, null);
  if (d.size) {
    selectedSize = d.size;
    syncPickers();
  }

  for (const view of ["front", "back"]) {
    const srcL = d[view];
    if (!srcL || _blankOnly) continue; // a blank product keeps colour and size only
    const dst = designState[view];
    // v2 stores an element array in normalised coords; anything older is one text
    // + one image in raw texture px against LEGACY_PRINT_AREA.
    const src = (d.v >= 2 && Array.isArray(srcL.elements))
      ? srcL.elements
      : _legacyViewToElements(srcL);

    for (const s of src) {
      if (s.type === "text") {
        dst.elements.push(newTextElement({
          nx: s.nx, ny: s.ny, rotation: s.rotation || 0,
          content: s.content, font: s.font || "Arial", size: s.size || 160,
          color: s.color || "#000000", bold: !!s.bold, italic: !!s.italic,
        }));
        continue;
      }
      // Logo pixels come back through the ownership-checked cart file route. The
      // columns only hold the FIRST logo per side; extras keep their own R2 key.
      const url = s.key
        ? getApiBase() + "/api/uploads/" + encodeURIComponent(s.key)
        : getApiBase() + "/api/cart/" + item.id + "/file/" + (view === "front" ? "logo" : "back-logo");
      try {
        const fr = await fetch(url, { headers: _authHeaders(false), credentials: "include" });
        if (!fr.ok) continue;
        const blob = await fr.blob();
        const dataUrl = await new Promise((resolve) => {
          const R = new FileReader();
          R.onload = () => resolve(R.result);
          R.readAsDataURL(blob);
        });
        const img = await new Promise((resolve) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = () => resolve(null);
          im.src = dataUrl;
        });
        if (!img) continue;
        const el = newImageElement({
          nx: s.nx, ny: s.ny, rotation: s.rotation || 0,
          img, name: s.name || "", scalePct: s.scalePct || 100, key: s.key || null,
        });
        // Carry the designer credit through an edit. Without this, reopening a
        // bag item and saving it would quietly drop the artwork id, and the
        // designer would not be paid for the re-added row.
        if (s.artworkId) {
          el.artworkId = s.artworkId;
          el.artworkPrice = s.artworkPrice || 0;
          el.artworkAuthor = s.artworkAuthor || null;
          el.artworkKey = s.artworkKey || null;
        }
        dst.elements.push(el);
        uploadedFileData[el.id] = { base64: dataUrl, name: s.name || "", type: blob.type, size: blob.size };
      } catch (e) { /* logo fetch failed — text still rehydrates */ }
    }
    dst.selId = dst.elements.length ? dst.elements[dst.elements.length - 1].id : null;
  }

  syncPanelFromState();
  refreshPriceLabels();

  drawTexture("front");
  drawTexture("back");
  if (typeof applyActiveTexture === "function") applyActiveTexture();
  showToast(CT("cfg.editingFromCart", "Редактируем товар из корзины — сохранится при добавлении"));
}

// ================================================================
// SECTION 4B — DEFERRED 3D BOOT
// ================================================================
//
// three.js (603 KB) plus its four example scripts and the 1.60 MB garment used
// to be on the critical path of every configurator load. The editing surface is
// the flat face, so none of it is needed until the user asks for the preview.
// Everything below loads on that interaction instead.
//
// Script injection rather than dynamic import(): r128's examples/js/* are
// classic scripts that patch the THREE global, so going ESM would mean moving
// to examples/jsm/ and an ESM three build — a module-format change to the whole
// 3D path, which does not belong in the same commit as the deferral gate.

// Order matters: three itself must finish before the four scripts that patch
// its global, so these are loaded strictly in sequence, never in parallel.
const THREE_CHUNKS = [
  "assets/vendor/three.min.js?v=1",
  "assets/vendor/GLTFLoader.js?v=1",
  "assets/vendor/OrbitControls.js?v=1",
  "assets/vendor/RoomEnvironment.js?v=1",
  "assets/vendor/GLTFExporter.js?v=1",
  "assets/vendor/meshopt_decoder.js?v=1",
];

const _loadedChunks = new Set();
let _threeReady = null;   // single in-flight promise for the script chain
let _preview3D = null;    // single in-flight promise for the whole boot
let _threeBooted = false;  // renderer, textures and render loop exist (once per page)
let _preview3DReady = false; // the model is on screen; Save PNG is available
let _pendingGlbUrl = null; // resolved by loadProductFromSlug, consumed on open
let _productReady = null;  // loadProductFromSlug's promise; gates the model URL

function _loadChunk(src) {
  if (_loadedChunks.has(src)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = false;
    s.onload = () => { _loadedChunks.add(src); resolve(); };
    s.onerror = () => {
      // Drop the failed tag so a retry re-requests instead of stacking dead
      // elements, and so _loadedChunks never records a script that didn't run.
      s.remove();
      reject(new Error("Failed to load " + src));
    };
    document.head.appendChild(s);
  });
}

/**
 * Load three and its example scripts, in order, exactly once.
 *
 * Concurrent callers share one promise, so double-tapping the 3D button cannot
 * inject twice. On failure the promise is cleared — but _loadedChunks keeps the
 * scripts that did succeed, so a retry resumes at the one that broke.
 */
function ensureThreeLoaded() {
  if (_threeReady) return _threeReady;
  _threeReady = THREE_CHUNKS
    .reduce((chain, src) => chain.then(() => _loadChunk(src)), Promise.resolve())
    .catch((err) => { _threeReady = null; throw err; });
  return _threeReady;
}

/**
 * Bring up the 3D preview: scripts, renderer, GPU textures, render loop, model.
 *
 * Idempotent in the same way — one promise, shared by every caller, cleared on
 * failure so the retry button can start over.
 */
function ensurePreview3D() {
  if (_preview3D) {
    // Back in 3D while the load is still running: setFlatMode hid the overlay.
    if (!_preview3DReady) showPreviewLoading(false);
    return _preview3D;
  }
  showPreviewLoading(true);
  announcePreview("cfg.loadingLabel", "Загрузка 3D-превью");
  _preview3D = ensureThreeLoaded()
    .then(() => {
      // A retry after a model failure reuses the renderer it already built.
      if (!_threeBooted) {
        initThreeJS();
        initThreeTextures();
        // Not awaited: the mesh should not wait on two small JPEGs. Materials
        // pick the maps up when they arrive (loadFabricDetail → applyFabricDetail).
        loadFabricDetail();
        animate();
        _threeBooted = true;
      }
      // Wait for ?slug= to resolve so the model URL is known. Already settled
      // in the common case; its own failures are swallowed there and leave no
      // model, so loadShirtModel() rejects and the customer stays in 2D.
      return (_productReady || Promise.resolve()).catch(() => {});
    })
    .then(() => loadShirtModel(_pendingGlbUrl))
    // Open on the side picked in 2D before the 3D existed.
    .then(() => {
      setCameraView(designState.activeView);
      _preview3DReady = true;
      atlBusy3d(false);
      p3SyncPlace(); // LOOM-295: the phone's camera row waits for the model
      enableSaveDesign();
      announcePreview("cfg.loaded3d", "3D-превью готово");
    })
    .catch((err) => {
      _preview3D = null;
      atlBusy3d(false);
      announcePreview("cfg.load3dFailed", "Не удалось загрузить 3D-превью");
      showPreviewError(err);
      throw err;
    });
  return _preview3D;
}

// ── Preview loading / error states ──────────────────────────────
// The overlay must always terminate. A failed script chain used to be
// impossible; now it is a network away, and a spinner that never resolves is
// worse than an error the user can act on.

/** LOOM-312: the Atelye 3D button spins while the model loads (CSS only under html.cfg-atelye). */
function atlBusy3d(on) {
  const b = document.getElementById("btn-surface-3d");
  if (!b || (on && !_atl())) return;
  b.classList.toggle("atl-busy", on);
  if (on) b.setAttribute("aria-busy", "true"); else b.removeAttribute("aria-busy");
}

// fresh: a new attempt, so the bar starts over as indeterminate.
function showPreviewLoading(fresh) {
  const overlay = document.getElementById("loading-overlay");
  if (!overlay) return;
  overlay.classList.remove("is-error");
  atlBusy3d(true); // LOOM-312
  overlay.style.display = "flex";
  overlay.style.opacity = "1";
  if (fresh) setLoadProgress(null);
}

/** #preview-status (aria-live polite): the load's start and end only. The
 *  bar's per-percent aria-valuenow is never spoken unless it has focus. */
function announcePreview(key, fallback) {
  const el = document.getElementById("preview-status");
  if (el) el.textContent = CT(key, fallback);
}

/** Bar and #loading-pct: null = indeterminate (size unknown), else 0-100. */
function setLoadProgress(pct) {
  const bar = document.getElementById("loading-bar");
  const label = document.getElementById("loading-pct");
  const known = pct != null;
  if (bar) {
    bar.classList.toggle("is-indeterminate", !known);
    if (known) bar.setAttribute("aria-valuenow", String(pct));
    else bar.removeAttribute("aria-valuenow");
    if (bar.firstElementChild) bar.firstElementChild.style.transform = known ? "scaleX(" + pct / 100 + ")" : "";
  }
  if (label) label.textContent = known ? pct + "%" : "";
}

// Any failure (scripts or model) leaves the customer on the 2D editor with a
// toast, never an error panel over it; the next 3D tap retries, because the
// catch in ensurePreview3D() has cleared the promise.
function showPreviewError(err) {
  console.error("[LOOM] 3D preview failed to load:", err);
  const overlay = document.getElementById("loading-overlay");
  if (!overlay) return;
  overlay.classList.add("is-error");
  setFlatMode(true); // hides the overlay
  if (_atl()) {
    // LOOM-312: on the strip, where the retry is; it runs the 3D button again.
    atlMsg("err", "cfg.load3dFailed", "Не удалось загрузить 3D-превью", ["cfg.retry", "Повторить"], () => {
      overlay.classList.remove("is-error");
      const b3 = document.getElementById("btn-surface-3d");
      if (b3) b3.click();
    });
    return;
  }
  showToast(CT("cfg.load3dFailed", "Не удалось загрузить 3D-превью"), "error");
  const btn = document.getElementById("preview-retry");
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      overlay.classList.remove("is-error");
      ensurePreview3D().catch(() => {});
    });
  }
}

// ── Prefetch on intent ──────────────────────────────────────────
// Not on page load: that would put the model back on the critical path for
// everyone who never opens the preview. Hover / touch / focus on the 3D control
// is a strong enough signal, and buys most of the latency back.

let _prefetched = false;
function prefetchPreview3D() {
  if (_prefetched) return;
  _prefetched = true;
  // A low-priority fetch that only fills the HTTP cache; the real loads (the
  // <script> tag, GLTFLoader's XHR) then read from it. Not <link rel=prefetch>:
  // it sends Sec-Purpose: prefetch, which Cloudflare refuses on Worker routes
  // (503, "cf-speculation-refused", no CORS headers), so a product model on
  // api.loomdesign.uz was never warmed. Safari ignores rel=prefetch anyway.
  [_pendingGlbUrl, THREE_CHUNKS[0]].filter(Boolean).forEach((href) => {
    fetch(href, { priority: "low" }).then((r) => r.blob()).catch(() => {});
  });
}

function bindPreview3DPrefetch() {
  // The camera-mode tiles open the 3D too.
  document.querySelectorAll("#btn-surface-3d, .cam-tile").forEach((btn) => {
    ["mouseenter", "touchstart", "focus"].forEach((evt) => {
      btn.addEventListener(evt, prefetchPreview3D, { once: true, passive: true });
    });
  });
}

// ================================================================
// SECTION 5 — THREE.JS SETUP
// ================================================================

// DPR capped at 2 on desktop — 3x screens quadruple the fill cost for no
// visible gain on fabric. 1.5 on touch devices: a phone GPU pays MSAA, PCF
// shadows and three 2048px maps per pixel, and 1.5 draws 44% fewer of them.
function glPixelRatio() {
  return Math.min(window.devicePixelRatio || 1, _coarsePointer() ? 1.5 : 2);
}

function initThreeJS() {
  const container = document.getElementById("three-container");

  // Transparent scene so the CSS spotlight/vignette behind the canvas shows through
  scene = new THREE.Scene();
  scene.background = null;

  // Perspective camera — FOV 40 for a natural product lens feel
  const w = container.clientWidth || 600;
  const h = container.clientHeight || 600;
  camera = new THREE.PerspectiveCamera(40, w / h, 0.05, 100);
  camera.position.set(CAM_VIEWS.front.x, CAM_VIEWS.front.y, CAM_VIEWS.front.z);
  camera.lookAt(0, 0, 0);

  // WebGL renderer — preserveDrawingBuffer needed for screenshot export
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    preserveDrawingBuffer: true,
    alpha: true,
  });
  renderer.setPixelRatio(glPixelRatio());
  renderer.setClearColor(0x000000, 0);
  renderer.setSize(w, h);
  renderer.outputEncoding = THREE.sRGBEncoding;
  // Neutral, not Linear or ACES. Linear clips a white chest; ACES rolls the
  // highlights off but caps #FFFFFF at a grey ~225 (LOOM-225). Neutral leaves
  // everything below the highlights as authored and only compresses the top,
  // so white cloth reads white and a hex reads as itself. ACES (at its old
  // exposure) stays as the fallback if the three build lacks the stub.
  const neutral = useNeutralToneMapping();
  renderer.toneMapping = neutral ? THREE.CustomToneMapping : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = neutral ? STUDIO_EXPOSURE : 0.95;
  // Soft shadows. The single thing that stops a garment reading as a flat
  // cut-out is the sleeve dropping a shadow onto the body.
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  // Studio environment (PMREM). A photographer's softboxes, not a living room:
  // RoomEnvironment is furniture-shaped and lit the cloth from everywhere at
  // once, which is precisely the "white mess" look.
  scene.environment = buildStudioEnvironment(renderer);

  // Lighting rig
  setupLighting();

  // OrbitControls — smooth damped orbit, locked below horizon
  controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;
  controls.enablePan = false;
  controls.autoRotate = false;
  controls.minDistance = 1.5;
  controls.maxDistance = 6;
  controls.minPolarAngle = 0.2;
  controls.maxPolarAngle = Math.PI / 1.8; // prevent orbiting under the shirt
  controls.target.set(0, 0, 0);
  controls.update();
  // A drag or wheel zoom takes the camera back from Turntable (keeps the pose).
  controls.addEventListener("start", stopCamMotion);
  // Wheel and pinch zoom are applied inside OrbitControls' own handlers, so
  // the update() in animate() never sees them move: redraw on every change.
  controls.addEventListener("change", () => { _lastSceneKey = ""; });
  // A restored WebGL context starts blank and nothing in _sceneKey() changes.
  renderer.domElement.addEventListener("webglcontextrestored", () => { _lastSceneKey = ""; });

  // Responsive resize — window AND container layout changes
  window.addEventListener("resize", onWindowResize);
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(onWindowResize).observe(container);
  }
}

// ── Studio rig ───────────────────────────────────────────────────
// One flat key light is why the garment used to read as a paper cut-out.
// A product shot uses three sources and so does this: a big soft KEY that
// carves the folds, a weak FILL that keeps the shadow side legible, and two
// RIM lights behind that draw a bright edge down the silhouette.
//
// The whole rig lives in a group that follows the camera's azimuth, so the
// key stays front-left of *the viewer* no matter how far the shirt is orbited.
// A fixed rig lights the front beautifully and the back not at all, and the
// back is half of what a customer came to look at.
const STUDIO_EXPOSURE = 1.2;

// Khronos PBR Neutral tone mapping (three r162+ ships it as NeutralToneMapping;
// the vendored r128 does not), written into r128's empty CustomToneMapping stub.
const TONE_STUB = "vec3 CustomToneMapping( vec3 color ) { return color; }";
const NEUTRAL_TONE_MAPPING = `vec3 CustomToneMapping( vec3 color ) {
	const float StartCompression = 0.8 - 0.04;
	const float Desaturation = 0.15;
	color *= toneMappingExposure;
	float x = min( color.r, min( color.g, color.b ) );
	float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
	color -= offset;
	float peak = max( color.r, max( color.g, color.b ) );
	if ( peak < StartCompression ) return color;
	float d = 1. - StartCompression;
	float newPeak = 1. - d * d / ( peak + d - StartCompression );
	color *= newPeak / peak;
	float g = 1. - 1. / ( Desaturation * ( peak - newPeak ) + 1. );
	return mix( color, vec3( newPeak ), g );
}`;

/** Patch the stub before any material compiles. False: no stub, use ACES. */
function useNeutralToneMapping() {
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment || "";
  if (chunk.includes(NEUTRAL_TONE_MAPPING)) return true;
  if (!chunk.includes(TONE_STUB)) return false;
  THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(TONE_STUB, NEUTRAL_TONE_MAPPING);
  return true;
}

let studioRig = null;
let keyLight = null;

/**
 * Build the environment map from an explicit softbox layout, so the
 * reflections on the cloth are the long vertical highlights a studio gives —
 * not the blotchy room the default RoomEnvironment bakes.
 */
function buildStudioEnvironment(rend) {
  if (typeof THREE.PMREMGenerator !== "function") return null;
  const pmrem = new THREE.PMREMGenerator(rend);

  const env = new THREE.Scene();
  const panel = (w, h, color, x, y, z, ry) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    m.position.set(x, y, z);
    if (ry) m.rotation.y = ry;
    env.add(m);
    return m;
  };

  // Room shell: a dark warm box, so nothing bounces back except our panels.
  env.add(new THREE.Mesh(
    new THREE.BoxGeometry(14, 10, 14),
    new THREE.MeshBasicMaterial({ color: 0x14130f, side: THREE.BackSide }),
  ));

  panel(7, 7, 0xffffff, -3.4, 1.6, 4.2, 0.5);      // key softbox, front-left
  panel(4, 4, 0x8d959f, 4.4, 0.6, 3.0, -0.6);      // cool fill, front-right
  panel(9, 1.8, 0xf2ece2, 0, 4.4, 0, 0);           // overhead strip
  panel(1.8, 6, 0xc9d2dd, -5.2, 0.4, -2.4, 1.2);   // rim strip, back-left
  panel(1.8, 6, 0xc9d2dd, 5.2, 0.4, -2.4, -1.2);   // rim strip, back-right

  const tex = pmrem.fromScene(env, 0.04).texture;
  env.traverse((o) => {
    if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); }
  });
  pmrem.dispose();
  return tex;
}

function setupLighting() {
  // Ambient and hemisphere are deliberately faint. They lift the deepest
  // shadow off pure black and nothing more: every unit of light that arrives
  // from everywhere is a unit that flattens the shape the key just carved.
  scene.add(new THREE.AmbientLight(0xffffff, 0.05));
  // Neutral sky: under Neutral tone mapping a warm one tints white cloth cream.
  const hemi = new THREE.HemisphereLight(0xffffff, 0x33302b, 0.14);
  hemi.position.set(0, 1, 0);
  scene.add(hemi);

  // Everything below is camera-relative: +Z is "towards the viewer".
  studioRig = new THREE.Group();
  scene.add(studioRig);

  // KEY — a close softbox, high front-left, and the only shadow caster. It is
  // a SpotLight rather than a DirectionalLight for one reason: parallel rays
  // light a broad surface at a near-constant angle, so the chest came out one
  // even sheet of white. A positional light falls off across the garment, and
  // that falloff IS the modelling. Measured: with the directional key 67% of
  // garment pixels sat in the top 16 levels; with this one, 86% spread across
  // the three bands below it and nothing clips.
  keyLight = new THREE.SpotLight(0xffffff, 3.0, 1, 0.75, 1.0, 2.0); // white, not warm: no cream cast
  keyLight.position.set(-0.62, 0.72, 0.66);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.bias = -0.0006;
  keyLight.shadow.normalBias = 0.02;
  studioRig.add(keyLight);
  studioRig.add(keyLight.target);

  // FILL — front-right, cool and weak: it opens the shadow side without
  // undoing the modelling.
  const fill = new THREE.DirectionalLight(0xdde7f4, 0.28);
  fill.position.set(0.8, 0.26, 0.6);
  studioRig.add(fill);

  // RIMS — behind and wide, one per shoulder. This edge highlight is what
  // makes cotton look like cloth instead of like a white silhouette.
  const rimL = new THREE.DirectionalLight(0xffffff, 0.85);
  rimL.position.set(-0.8, 0.42, -0.7);
  studioRig.add(rimL);

  const rimR = new THREE.DirectionalLight(0xeef4ff, 0.5);
  rimR.position.set(0.85, 0.3, -0.72);
  studioRig.add(rimR);
}

/**
 * Point the rig at the garment once its final size is known. Called after
 * fitCameraToObject(), which is what actually scales the model — a shadow
 * frustum sized before that is either empty or covers the whole world.
 */
function fitStudioToObject(object) {
  if (!object || !studioRig) return;

  object.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(object);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) * 0.62;

  studioRig.position.copy(center);

  // Light positions are authored as unit directions; push them out to a
  // sensible distance for this garment. The key sits close (its falloff is
  // the point); the rims are far, so their edge highlight stays even.
  studioRig.children.forEach((l) => {
    if (!l.isDirectionalLight) return;
    l.position.normalize().multiplyScalar(radius * 4);
  });
  keyLight.position.normalize().multiplyScalar(radius * 2.2);
  keyLight.distance = radius * 6;
  keyLight.shadow.camera.near = radius * 0.4;
  keyLight.shadow.camera.far = radius * 8;
  keyLight.shadow.camera.updateProjectionMatrix();

  // Garment casts onto itself (sleeve → body) and takes the key's shadow.
  object.traverse((child) => {
    if (!child.isMesh || child.userData.isLining) return;
    child.castShadow = true;
    child.receiveShadow = true;
  });
}

/**
 * Keep the rig square to the viewer. Called every frame while the 3D is up —
 * an atan2 and one matrix update, which is far cheaper than the orbit itself.
 */
function updateStudioRig() {
  if (!studioRig || !camera) return;
  studioRig.rotation.y = Math.atan2(
    camera.position.x - studioRig.position.x,
    camera.position.z - studioRig.position.z,
  );
}

let _lastResizeW = 0;
let _lastResizeH = 0;
let _refitOnShow = false; // the last fit ran while the 3D was hidden

function onWindowResize() {
  const container = document.getElementById("three-container");
  if (!container || !renderer || !camera) return;
  const w = container.clientWidth;
  const h = container.clientHeight;
  if (w === 0 || h === 0) return;
  // iOS fires resize every time the URL bar collapses mid-scroll —
  // bail early so the camera never snaps while the user is browsing
  if (w === _lastResizeW && h === _lastResizeH && !_refitOnShow) return;
  _lastResizeW = w;
  _lastResizeH = h;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(glPixelRatio());
  renderer.setSize(w, h, false);

  // LOOM-209: the model loaded behind the 2D editor, so its fit used the
  // hidden canvas. Fit once more on the real stage, exactly as a load in 3D
  // would (the customer has not orbited yet: there was nothing to see).
  if (_refitOnShow && shirtObject) {
    finishEntrance();
    scene.updateMatrixWorld(true); // the pivot's full scale, before measuring
    fitCameraToObject(shirtObject);
    setCameraView(designState.activeView);
  }

  // Redraw the live overlay for the new size. The camera itself is
  // NOT re-fit here: fitCameraToObject() hard-resets the user's orbit
  // angle and zoom, which read as a jarring jump on every viewport tweak.
  if (editMode) drawEditor();
}

// ================================================================
// SECTION 6 — CANVAS TEXTURE PIPELINE
// ================================================================

function initCanvasTextures() {
  // Create offscreen canvases: front design, back design and plain shirt color.
  frontTexCanvas = document.createElement("canvas");
  frontTexCanvas.width = TEX_SIZE;
  frontTexCanvas.height = TEX_SIZE;

  backTexCanvas = document.createElement("canvas");
  backTexCanvas.width = TEX_SIZE;
  backTexCanvas.height = TEX_SIZE;

  plainTexCanvas = document.createElement("canvas");
  plainTexCanvas.width = TEX_SIZE;
  plainTexCanvas.height = TEX_SIZE;

  // Initial draw
  drawPlainTexture();
  drawTexture("front");
  drawTexture("back");
}

/**
 * Wrap the design canvases as GPU textures. Split out of initCanvasTextures()
 * because it needs both THREE and a live renderer (for getMaxAnisotropy), and
 * neither exists until the user opens the 3D preview. The canvases above are
 * plain 2D and the flat editor draws from them unaided, so everything up to
 * this point still runs on page load.
 *
 * Safe to call only once, from ensurePreview3D() after initThreeJS().
 */
// ── Fabric surface ───────────────────────────────────────────────
// The design canvas carries colour only, so without a normal map a white
// garment renders as smooth plastic. A tileable woven-cotton normal +
// roughness pair (assets/textures, CC0) is tiled into a 2048² atlas at load
// and applied under the design. Pre-tiling into a canvas instead of using
// texture.repeat matters: three r128 drives every map on a material with the
// `map`'s UV transform, and the design canvas must stay at 1×.
//
// A model that ships its own normal map keeps it — but only when its UVs were
// already in 0–1, because normalizeModelUVsGlobally() rescales the UVs the
// model's own textures were authored for. Set by normalizeModelUVsGlobally().
const FABRIC_NORMAL_URL = "assets/textures/fabric-jersey-normal.jpg?v=1";
const FABRIC_ROUGH_URL = "assets/textures/fabric-jersey-roughness.jpg?v=1";
const FABRIC_ENV_INTENSITY = 0.28; // the studio environment was washing white cloth out

// One material for every garment is why a hoodie and a tee looked like the
// same white sheet. Each preset is the same tiled weave read at a different
// scale, with the sheen and roughness that cloth actually has: `tiles` sets
// how many centimetres of cloth one atlas tile covers, `sheen` is the soft
// halo cotton gets at grazing angles. Chosen from the product slug, because
// that is the only garment-type signal the catalog carries.
const FABRIC_PRESETS = {
  jersey: { tiles: 12, normalScale: 0.9, sheen: 0.32, sheenRough: 0.75, rough: 1.0 },
  heavy:  { tiles: 9,  normalScale: 1.15, sheen: 0.26, sheenRough: 0.85, rough: 1.05 },
  fleece: { tiles: 12, normalScale: 0.6, sheen: 0.5, sheenRough: 0.95, rough: 1.1 }, // smooth face, no waffle grid
  pique:  { tiles: 14, normalScale: 1.05, sheen: 0.22, sheenRough: 0.6, rough: 0.95 },
  twill:  { tiles: 16, normalScale: 0.75, sheen: 0.14, sheenRough: 0.5, rough: 0.9 },
};
let fabricPreset = FABRIC_PRESETS.jersey;

// Black cloth (LOOM-219). A #000000 map has no diffuse term at all, so only
// specular, sheen and the environment show, and the fleece reads as plastic.
// Real black cotton still reflects a few percent, so near-black renders on a
// lifted albedo and sheds most of its sheen, specular and reflections. The
// swatch, the order and the cart keep the real hex. The amount is 0 from
// `luma` (sRGB, 0-1) up, so every other colour gets exactly the texture and
// material it had before.
//
// Display calibration for black (LOOM-358), the knobs to nudge if black reads
// too dark or too grey. `lift` is the 3D albedo floor (sRGB 0-255; at 20 the
// body sat at luma 9-18, under the dark stage's 31). The 2D view multiplies
// the white photo by the colour, and x * #000 is #000 everywhere, so dark
// colours get a display tint there too: the photo is first multiplied by
// itself `flatContrast` times, each pass squaring it (white stays white, the
// folds deepen), then by the colour lifted to `flatLift`. Measured to land 2D
// and 3D on the same body tone: median luma ~40 in both on the sweatshirt.
const DARK_FABRIC = { luma: 0.12, lift: 50, sheen: 0.7, spec: 0.5, env: 0.5, flatLift: 80, flatContrast: 2 };
let _darkFabric = 0;          // 0-1: how close to black the garment is
const _sheenTint = [1, 1, 1]; // the garment's hue, so dark sheen is not grey

/** How close to black a "#rrggbb" is: { k: 0-1 (0 above DARK_FABRIC.luma), rgb } or null. */
function darkAmount(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const t = Math.min(1, (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 / DARK_FABRIC.luma);
  return { k: 1 - t * t * (3 - 2 * t), rgb }; // smoothstep: 1 at black, 0 from the threshold up
}

/** The 3D albedo for a garment colour. Also sets _darkFabric and _sheenTint. */
function darkFabricFill(hex) {
  _darkFabric = 0;
  _sheenTint[0] = _sheenTint[1] = _sheenTint[2] = 1;
  const d = darkAmount(hex);
  if (!d) return hex;
  const { k, rgb } = d;
  if (k <= 0) return hex;
  _darkFabric = k;
  const lifted = rgb.map((v) => v + k * (Math.max(v, DARK_FABRIC.lift) - v));
  const top = Math.max(lifted[0], lifted[1], lifted[2]);
  lifted.forEach((v, i) => { _sheenTint[i] = 1 + k * (v / top - 1); });
  return "rgb(" + lifted.map(Math.round).join(",") + ")";
}

/** Sheen, specular and reflections for the current garment colour. Allocation-free. */
function applyFabricTone(mat) {
  const k = _darkFabric;
  mat.envMapIntensity = FABRIC_ENV_INTENSITY * (1 - DARK_FABRIC.env * k);
  if ("reflectivity" in mat) mat.reflectivity = 0.5 * (1 - DARK_FABRIC.spec * k); // 0.5: three's default
  const s = fabricPreset.sheen * (1 - DARK_FABRIC.sheen * k);
  if (mat.sheen && mat.sheen.isColor) mat.sheen.setRGB(s * _sheenTint[0], s * _sheenTint[1], s * _sheenTint[2]);
  else if (typeof mat.sheen === "number" && mat.sheen > 0) mat.sheen = s;
}

/** Which cloth a garment is cut from, guessed from its slug / name. */
function fabricForProduct(product) {
  // Match on every name the product has, not just the Russian one: the
  // patterns below cover both alphabets, and a product named only in Uzbek
  // should still be recognised as a hoodie.
  const tag = [product && product.slug, product && product.name_ru,
               product && product.name_uz, product && product.name_en]
    .filter(Boolean).join(" ").toLowerCase();
  if (/hood|худи|толстов|sweat|свитш/.test(tag)) return FABRIC_PRESETS.fleece;
  if (/polo|поло/.test(tag)) return FABRIC_PRESETS.pique;
  if (/cap|кепк|панам|pant|штан|шорт|short/.test(tag)) return FABRIC_PRESETS.twill;
  if (/oversize|оверсайз|heavy|плотн/.test(tag)) return FABRIC_PRESETS.heavy;
  return FABRIC_PRESETS.jersey;
}

let fabricNormalTexture = null;
let fabricRoughTexture = null;
let _fabricImages = null;
let _modelUvNative = false;

function tileImageToTexture(img) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = TEX_SIZE;
  const g = cv.getContext("2d");
  const tiles = fabricPreset.tiles;
  const step = TEX_SIZE / tiles;
  for (let y = 0; y < tiles; y++) {
    for (let x = 0; x < tiles; x++) g.drawImage(img, x * step, y * step, step, step);
  }
  const t = new THREE.CanvasTexture(cv);
  t.flipY = false; // same convention as the design canvases
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  if (renderer) t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image failed: " + url));
    img.src = url;
  });
}

/** Load the fabric maps and hand them to every material that exists or appears later. */
function loadFabricDetail() {
  const imgs = _fabricImages
    ? Promise.resolve(_fabricImages)
    : Promise.all([loadImage(FABRIC_NORMAL_URL), loadImage(FABRIC_ROUGH_URL)]);
  return imgs
    .then((pair) => {
      _fabricImages = pair;
      // Re-tiled, not just re-scaled: three r128 drives every map on a
      // material from the `map`'s UV transform, and the design canvas must
      // stay at 1×, so tile density has to be baked into the atlas.
      fabricNormalTexture = tileImageToTexture(pair[0]);
      fabricRoughTexture = tileImageToTexture(pair[1]);
      shirtMaterials.forEach(applyFabricDetail);
      if (renderer && scene && camera && !flatMode) { updateStudioRig(); renderer.render(scene, camera); }
    })
    .catch((e) => {
      // Flat shading is the pre-existing behaviour — never block the preview on this.
      console.warn("[LOOM] fabric detail unavailable:", e.message);
    });
}

/** Give one shirt material its surface: the model's own maps if usable, else our fabric. */
function applyFabricDetail(mat) {
  if (mat.userData.ownNormalMap) return; // authored maps win
  if (!fabricNormalTexture) return;
  const f = fabricPreset;
  mat.normalMap = fabricNormalTexture;
  mat.normalScale = new THREE.Vector2(f.normalScale, f.normalScale);
  mat.roughnessMap = fabricRoughTexture;
  mat.roughness = f.rough; // the map carries the variation (cotton ≈ 0.7–0.85)
  // Sheen is what separates cloth from plastic: a soft halo where the surface
  // turns away from the camera. The API changed shape across three versions —
  // r128 (vendored here) takes a Color and treats null as off, later builds
  // take a float plus a separate sheenColor. Feed whichever this build wants;
  // the placeholder garment is a Standard material and has neither. The
  // amount follows the garment colour: see applyFabricTone.
  if ("sheen" in mat) {
    if (mat.sheen === null) {
      mat.sheen = new THREE.Color();
    } else if (!mat.sheen.isColor) {
      mat.sheen = f.sheen;
      if ("sheenRoughness" in mat) mat.sheenRoughness = f.sheenRough;
    }
  }
  applyFabricTone(mat);
  mat.needsUpdate = true;
}

/** Swap the cloth when the garment changes. No-op before the maps are loaded. */
function setFabricPreset(preset) {
  if (!preset || preset === fabricPreset) return;
  fabricPreset = preset;
  if (!_fabricImages) return;
  loadFabricDetail();
}

function initThreeTextures() {
  frontTexture = new THREE.CanvasTexture(frontTexCanvas);
  backTexture = new THREE.CanvasTexture(backTexCanvas);
  plainTexture = new THREE.CanvasTexture(plainTexCanvas);

  // GLTF UV convention expects textures with flipY disabled.
  frontTexture.flipY = false;
  backTexture.flipY = false;
  plainTexture.flipY = false;

  // sRGB so colors match the chosen hex values
  frontTexture.encoding = THREE.sRGBEncoding;
  backTexture.encoding = THREE.sRGBEncoding;
  plainTexture.encoding = THREE.sRGBEncoding;

  // Trilinear + anisotropic filtering — eliminates the blurry/choppy look
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  [frontTexture, backTexture, plainTexture].forEach((t) => {
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = maxAniso;
  });

  // The canvases already hold whatever the user drew before opening the
  // preview; upload that rather than starting the 3D from a blank shirt.
  frontTexture.needsUpdate = true;
  backTexture.needsUpdate = true;
  plainTexture.needsUpdate = true;
}

function drawPlainTexture() {
  const ctx = plainTexCanvas.getContext("2d");

  ctx.clearRect(0, 0, TEX_SIZE, TEX_SIZE);
  // The 3D albedo, lifted for black (LOOM-219). This canvas only feeds the
  // garment textures; the flat editor tints its own art from shirtColor.
  ctx.fillStyle = darkFabricFill(designState.shirtColor);
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);

  // Null until the 3D preview is opened.
  if (plainTexture) plainTexture.needsUpdate = true;
  updateLiningColor();
  shirtMaterials.forEach(applyFabricTone);
}

/**
 * Paint ONE element onto a texture-space 2D context, and return its bounding box.
 * Shared by drawTexture() (garment preview) and _renderPrintCanvas() (print
 * master) so the proof a print shop receives matches the preview exactly.
 * `shadow` is off for print masters — the drop-shadow is a screen-legibility aid.
 */
// Garment bake: warped, so artwork sits on the mesh's wandering centreline and
// bakes LEVEL despite the atlas rows tilting ~2.5°. The print master and the
// dock's guide call drawElementIn with a flat rect and no posFn instead — a
// print shop must receive undistorted artwork.
function drawElement(ctx, el, view, shadow) {
  return drawElementIn(ctx, el, printRect(view), shadow, (nx, ny) => {
    const p = texXYAt(view, nx, ny);
    return { x: p[0], y: p[1], tilt: gridTiltAt(view, nx, ny) };
  });
}

/**
 * Paint an element into ANY target rect, in that rect's own coordinate space.
 *
 * `rect` is where the print area lands in the target context: the texture-space
 * rect for the garment bake, a translated one for the print master, or the flat
 * canvas of a position-guide face. Sizes scale off REF_RECT so the same element
 * renders proportionally identical at every one of those resolutions.
 */
function drawElementIn(ctx, el, rect, shadow, posFn) {
  // posFn (the garment bake) supplies the warped anchor plus the local tilt of
  // the level row direction; flat targets use the rect's own linear space.
  const pos = posFn
    ? posFn(el.nx, el.ny)
    : { x: rect.x + el.nx * rect.w, y: rect.y + el.ny * rect.h, tilt: 0 };
  const cx = pos.x, cy = pos.y;
  const rot = (el.rotation || 0) + (pos.tilt || 0);

  if (el.type === "image") {
    if (!el.img) return null;
    const natW = el.img.naturalWidth || el.img.width;
    const natH = el.img.naturalHeight || el.img.height;
    if (!natW || !natH) return null;
    // scalePct 100 → the image's long edge spans ~66% of the print rect width
    const maxDim = (el.scalePct / 100) * (TEX_SIZE * 0.30) * (rect.w / REF_RECT.w);
    const factor = maxDim / Math.max(natW, natH);
    const dw = natW * factor, dh = natH * factor;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.drawImage(el.img, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
    return { cx, cy, w: dw, h: dh, rot };
  }

  if (!el.content) return null;
  const size = elTextFitSizeIn(el, rect, ctx);
  ctx.save();
  const weight = el.bold ? "bold" : "normal";
  const style = el.italic ? "italic" : "normal";
  ctx.font = `${style} ${weight} ${size}px "${el.font}"`;
  ctx.fillStyle = el.color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const tw = ctx.measureText(el.content).width;
  if (shadow) {
    // Subtle drop-shadow for legibility on light-colored shirts
    ctx.shadowColor = "rgba(0,0,0,0.12)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetX = 1;
    ctx.shadowOffsetY = 2;
  }
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.fillText(el.content, 0, 0);
  ctx.restore();
  return { cx, cy, w: Math.max(tw, 40), h: size * 1.25, rot };
}

/**
 * Redraws the texture for a given view (front or back).
 * Layers: base color → elements, first in the list drawn first (bottom).
 * After drawing, sets needsUpdate = true so Three.js re-uploads to GPU.
 */
function drawTexture(view) {
  const canvas = view === "front" ? frontTexCanvas : backTexCanvas;
  const texture = view === "front" ? frontTexture : backTexture;
  const ctx = canvas.getContext("2d");

  drawPlainTexture();

  // 1. Base shirt color fill
  ctx.clearRect(0, 0, TEX_SIZE, TEX_SIZE);
  ctx.drawImage(plainTexCanvas, 0, 0, TEX_SIZE, TEX_SIZE);

  // Reset this view's element boxes; they are filled in as each element draws.
  _boxes[view] = {};

  // 2. Elements, bottom-of-list first
  elementsOf(view).forEach((el) => {
    if (el.type === "text") ensureFont(el.font, view);
    const box = drawElement(ctx, el, view, true);
    if (box) _boxes[view][el.id] = box;
  });

  // 3. Selection handles are drawn on a separate 2D overlay (see SECTION 9b),
  //    NOT baked into the texture — so snapshots/exports are always clean.

  // Signal Three.js to re-upload
  if (texture) texture.needsUpdate = true;
  shirtMaterials.forEach(function (m) {
    m.needsUpdate = true;
  });

  // Refresh the 2D design canvas preview in the panel
  refreshDesignCanvas();
}

/** Redraw whichever view is currently active. */
function redrawActive() {
  clearTimeout(_bakeTimer); // this IS the bake a pending scheduleRedraw() owed
  _bakeTimer = 0;
  drawTexture(designState.activeView);
  // Keep the 2D editor overlay (selection box + handles) in sync with state.
  if (typeof drawEditor === "function" && editMode) drawEditor();
  // …and the flat editor, which is the surface the user actually works on.
  if (typeof renderFlatEditor === "function") renderFlatEditor();
}

/**
 * Frame-coalesced redraw for high-frequency gesture paths (drag /
 * scale / rotate / pinch). pointermove fires at up to 120Hz on
 * ProMotion phones and every redrawActive() re-uploads a 2048px
 * texture + regenerates mipmaps — one redraw per frame is enough.
 */
let _redrawQueued = false;
let _bakeTimer = 0;
function scheduleRedraw() {
  if (_redrawQueued) return;
  _redrawQueued = true;
  requestAnimationFrame(() => {
    _redrawQueued = false;
    if (!flatMode) { redrawActive(); return; }
    // The flat editor is the only surface on screen; baking the hidden 3D
    // texture (three 2048px fills, ~5x the flat paint) on every drag frame is
    // what made 2D editing stutter on phones. Paint the flat editor now and
    // bake once the gesture or typing pauses. Snapshots bake both faces
    // themselves (_withStillCamera), so they never read a stale texture.
    renderFlatEditor();
    clearTimeout(_bakeTimer);
    _bakeTimer = setTimeout(redrawActive, 150);
  });
}

/** Run a pending deferred bake now, while the face it belongs to is still active. */
function flushBake() {
  if (_bakeTimer) redrawActive();
}

function updatePlainColorMaterials() {
  plainColorMaterials.forEach((m) => {
    m.map = plainTexture;
    m.color.set(0xffffff);
    m.needsUpdate = true;
  });
}

// ── Lining ───────────────────────────────────────────────────────
// The garment mesh is an open shell: at the neck and the armholes you look
// straight through it. FrontSide leaves a hole, DoubleSide lights the inside
// as though it faced you (a white band across a navy shirt). A real garment
// has an inside, and the inside is darker — so give it one: the same geometry
// again, back faces only, in a shaded-down version of the shirt colour.
let liningMaterial = null;

function liningColor() {
  const c = new THREE.Color(designState.shirtColor || "#ffffff");
  // Interiors sit ~2 stops under the lit face; the floor keeps black cloth
  // from turning into a void.
  c.multiplyScalar(0.34);
  c.r = Math.max(c.r, 0.035); c.g = Math.max(c.g, 0.035); c.b = Math.max(c.b, 0.035);
  return c;
}

/** Duplicate every garment mesh as a back-facing shell inside it. */
function addLining(root) {
  if (!liningMaterial) {
    liningMaterial = new THREE.MeshStandardMaterial({
      color: liningColor(),
      roughness: 0.95,
      metalness: 0,
      side: THREE.BackSide,
    });
  }
  const meshes = [];
  root.traverse((child) => { if (child.isMesh && !child.userData.isLining) meshes.push(child); });
  meshes.forEach((m) => {
    const inner = new THREE.Mesh(m.geometry, liningMaterial);
    inner.userData.isLining = true;
    inner.castShadow = false;      // the outer shell already casts this silhouette
    inner.receiveShadow = true;
    inner.renderOrder = -1;
    m.add(inner);                  // child: inherits the parent's transform exactly
  });
}

function updateLiningColor() {
  if (liningMaterial) liningMaterial.color.copy(liningColor());
}

/**
 * FrontSide + the lining assume every piece of the model faces outwards. A
 * piece modelled inside out shows its lining instead: the polo's collar came
 * out as dark interior (grey on white, a grey sheen on black), and so did the
 * whole of the cap and the sweatpants. So look at the garment from all round
 * once, before the lining is added, and turn over each connected piece that
 * is seen more from behind than in front. 8 id renders at 256², once per
 * model (20-40 ms on a laptop).
 */
function orientGarmentParts(root) {
  const VIEWS = 8, RES = 256;
  const parts = []; // per mesh: [mesh, partId per vertex]
  let count = 1;    // 0 is the background
  root.traverse((m) => {
    if (!m.isMesh || !m.geometry.index) return;
    const idx = m.geometry.index.array;
    const up = new Int32Array(m.geometry.attributes.position.count).map((_, i) => i);
    const find = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (let t = 0; t < idx.length; t += 3) {
      up[find(idx[t + 1])] = find(idx[t]);
      up[find(idx[t + 2])] = find(idx[t]);
    }
    const ids = new Map();
    const partId = new Float32Array(up.length).map((_, i) => {
      const r = find(i);
      if (!ids.has(r)) ids.set(r, count++);
      return ids.get(r);
    });
    parts.push([m, partId]);
  });
  if (!parts.length || count > 65535) return;

  // Id pass: part id in red/green, facing in blue.
  const idMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: "attribute float partId; varying float vId;" +
      "void main() { vId = partId; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: "varying float vId; void main() { float id = floor(vId + 0.5);" +
      "gl_FragColor = vec4(mod(id, 256.0) / 255.0, floor(id / 256.0) / 255.0, gl_FrontFacing ? 1.0 : 0.0, 1.0); }",
  });
  const saved = parts.map(([m, partId]) => {
    m.geometry.setAttribute("partId", new THREE.BufferAttribute(partId, 1));
    const mat = m.material;
    m.material = idMat;
    return mat;
  });
  const stage = new THREE.Scene();
  stage.background = new THREE.Color(0);
  stage.add(root);
  stage.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  const r = box.getSize(new THREE.Vector3()).length() / 2;
  const cam = new THREE.PerspectiveCamera(45, 1, r * 0.5, r * 6);
  const rt = new THREE.WebGLRenderTarget(RES, RES);
  const px = new Uint8Array(RES * RES * 4);
  const front = new Uint32Array(count), back = new Uint32Array(count);
  for (let v = 0; v < VIEWS; v++) {
    const a = (v / VIEWS) * Math.PI * 2;
    cam.position.set(Math.sin(a), 0.35, Math.cos(a)).normalize().multiplyScalar(r * 2.8).add(center);
    cam.lookAt(center);
    renderer.setRenderTarget(rt);
    renderer.render(stage, cam);
    renderer.readRenderTargetPixels(rt, 0, 0, RES, RES, px);
    for (let i = 0; i < px.length; i += 4) {
      const id = px[i] + px[i + 1] * 256;
      if (id) (px[i + 2] ? front : back)[id]++;
    }
  }
  renderer.setRenderTarget(null);
  rt.dispose();
  idMat.dispose();
  stage.remove(root);

  parts.forEach(([m, partId], k) => {
    const geo = m.geometry, idx = geo.index.array, nrm = geo.attributes.normal;
    geo.deleteAttribute("partId");
    m.material = saved[k];
    const flip = (i) => back[partId[i]] > front[partId[i]];
    let flipped = false;
    for (let t = 0; t < idx.length; t += 3) {
      if (!flip(idx[t])) continue;
      const b = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = b;
      flipped = true;
    }
    if (!flipped) return;
    geo.index.needsUpdate = true;
    if (!nrm) return;
    for (let i = 0; i < nrm.count; i++) {
      if (flip(i)) nrm.setXYZ(i, -nrm.getX(i), -nrm.getY(i), -nrm.getZ(i));
    }
    nrm.needsUpdate = true;
  });
}

/**
 * Apply the front or back texture to all shirt mesh materials.
 * Called every time the active view switches.
 */
function applyActiveTexture() {
  frontPrintMaterials.forEach((m) => {
    m.map = frontTexture;
    m.needsUpdate = true;
  });

  backPrintMaterials.forEach((m) => {
    m.map = backTexture;
    m.needsUpdate = true;
  });

  updatePlainColorMaterials();
  if (renderer && camera && scene) { updateStudioRig(); renderer.render(scene, camera); }
}

function nodeHasAnyNameInHierarchy(node, tokens) {
  let current = node;
  while (current) {
    const name = (current.name || "").toLowerCase();
    if (tokens.some((token) => name.includes(token))) return true;
    current = current.parent;
  }
  return false;
}

function normalizeModelUVsGlobally(object) {
  const uvAttributes = [];
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  object.traverse((child) => {
    if (!child.isMesh || !child.geometry?.attributes?.uv) return;
    const uv = child.geometry.attributes.uv;
    uvAttributes.push(uv);
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  });

  if (!uvAttributes.length) return;

  const rangeU = maxU - minU || 1;
  const rangeV = maxV - minV || 1;
  // Already a 0–1 atlas → the model's own textures still line up after this pass.
  _modelUvNative = rangeU <= 1.05 && rangeV <= 1.05 && minU >= -0.05 && minV >= -0.05;
  // Uniform scale so shapes aren't stretched
  const uniformRange = Math.max(rangeU, rangeV);
  // Center offset: shift so the whole model is centered at UV (0.5, 0.5)
  // which equals texture pixel TEX_SIZE/2 on both axes.
  const shiftU = (1 - rangeU / uniformRange) / 2;
  const shiftV = (1 - rangeV / uniformRange) / 2;

  uvAttributes.forEach((uv) => {
    for (let i = 0; i < uv.count; i++) {
      const uNorm = (uv.getX(i) - minU) / uniformRange + shiftU;
      const vNorm = (uv.getY(i) - minV) / uniformRange + shiftV;
      uv.setXY(i, uNorm, vNorm);
    }
    uv.needsUpdate = true;
  });
}

// ================================================================
// SECTION 7 — MODEL LOADING
// ================================================================

/**
 * Show which product is being configured. Entering from the nav carries no
 * ?slug, and a price with no product attached ("Создайте свой дизайн — 220 000
 * сум") reads like placeholder text, so the header names the real garment.
 */
// ── Price ────────────────────────────────────────────────────────
// A marketplace design costs the garment plus its designer's markup. The
// server re-reads the markup from the artwork row at checkout, so this is a
// display and cart-hint value, never the source of truth.

function basePrice() {
  return currentProduct ? currentProduct.price : 0; // 0 = unknown: priceText() shows a dash, never a guess
}

function artworkMarkupTotal() {
  const seen = {};
  ["front", "back"].forEach((v) => {
    elementsOf(v).forEach((el) => {
      if (el.artworkId && !seen[el.artworkId]) seen[el.artworkId] = el.artworkPrice || 0;
    });
  });
  return Object.keys(seen).reduce((sum, k) => sum + (seen[k] || 0), 0);
}

function currentUnitPrice() {
  return basePrice() + artworkMarkupTotal();
}

/** An amount, or a dash while the product (and so its price) is unknown. */
function priceText(n) { return currentProduct ? new Intl.NumberFormat("ru-RU").format(n) : "—"; }

/** Repaint every place the total is shown. */
function refreshPriceLabels() {
  const total = currentUnitPrice();
  const numFmt = priceText(total);
  ["panel-price", "foot-price-num", "sheet-price-num"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = numFmt;
  });
  document
    .querySelectorAll(".summary-price .summary-val, .summary-price .summary-value, .configurator-price")
    .forEach((el) => { el.textContent = numFmt + " " + CT("cfg.currency", "сум"); });
  // The phone shell's CTAs (LOOM-292); none exist while LOOM_FLAGS.cfgPhone is off.
  document.querySelectorAll(".cta-price").forEach((el) => {
    el.textContent = numFmt + " " + CT("cfg.currency", "сум");
  });
  const atl = document.getElementById("atl-price"); // LOOM-307, flag on only
  if (atl) atl.textContent = numFmt + " " + CT("cfg.currency", "сум");
  const atd = document.getElementById("atd-price"); // PRD-218: Jami in the desktop order list
  // LOOM-401: a pair is two tees in one order, so Jami doubles.
  if (atd) atd.textContent = priceText(total * (_tpl && _tpl.pair ? 2 : 1)) + " " + CT("cfg.currency", "сум");
  cfmSync(); // Jami on the third step
  tmaSync(); // LOOM-297: the price on Telegram's MainButton
}

/** The product's name in the visitor's language (0020 added name_uz). */
function productName(product) {
  try {
    if (window.LOOM_I18N && window.LOOM_I18N.productName) {
      return window.LOOM_I18N.productName(product);
    }
  } catch (e) { /* i18n not loaded yet */ }
  return (product && (product.name_ru || product.slug)) || "";
}

function applyProductToHeader(product) {
  if (!product) return;
  refreshPriceLabels();
  p3SyncGarments(); // LOOM-293: the step 1 card for this product
  const name = productName(product);
  if (!name) return;
  document.title = "LOOM — " + name; // the static <title> is product-neutral (LOOM-216)
  // Drop the i18n key: this string is data, not a translation table entry, so
  // i18n.apply() must not overwrite it. Re-applied by hand on a language
  // switch instead — see bindLangChange().
  ["panel-product-name", "sheet-product-name"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) { el.removeAttribute("data-i18n"); el.textContent = name; }
  });
}

/** First customisable product in the catalog — the implicit default garment. */
async function fetchDefaultProduct() {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  if (ctrl) setTimeout(() => ctrl.abort(), 5000);
  const res = await fetch(getApiBase() + "/api/products", ctrl ? { signal: ctrl.signal } : undefined);
  if (!res.ok) return null;
  const list = await res.json();
  const items = Array.isArray(list) ? list : (list && list.products) || [];
  return items.find((p) => (p.product_type || "custom") === "custom") || null;
}

/**
 * Pick up an artwork the marketplace handed over. market.js writes the chosen
 * work into sessionStorage and sends the visitor here; refetching the image as
 * a File means it goes through exactly the same path as an upload — same
 * downscaling, same print master, same order payload — with the designer's id
 * stamped on the layer so checkout can pay them.
 */
const PENDING_ART_KEY = "loom_pending_art";

async function applyPendingArtwork() {
  let art = null;
  try {
    const raw = sessionStorage.getItem(PENDING_ART_KEY);
    if (!raw) return;
    sessionStorage.removeItem(PENDING_ART_KEY);   // one-shot: a reload must not re-apply it
    art = JSON.parse(raw);
  } catch (e) { return; }
  if (!art || !art.image_url) return;

  try {
    const res = await fetch(art.image_url, { mode: "cors" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const blob = await res.blob();
    const name = (art.title || "artwork").replace(/[^\w\-. ]+/g, "_").slice(0, 60) + ".png";
    const file = new File([blob], name, { type: blob.type || "image/png" });
    _pendingLogoIsNew = true;
    handleImageFile(file, {
      artworkId: art.id,
      markup: art.markup || 0,
      author: art.author || null,
      title: art.title || null,
      imageKey: art.image_key || null,
    });
    const by = art.author ? " · " + art.author : "";
    showToast(CT("mk.applied", "Дизайн добавлен") + by);
  } catch (e) {
    console.warn("[LOOM] could not apply marketplace artwork:", e.message);
    showToast(CT("mk.applyFailed", "Не удалось загрузить работу"), "error");
  }
}

async function loadProductFromSlug() {
  const slug = new URLSearchParams(window.location.search).get("slug");
  let glbUrl = null;

  if (!slug) {
    // No slug → take name, fabric and model from the default garment. When the
    // catalog call fails or times out (5s), or the product has no glb_url,
    // there is no model and the configurator stays in 2D (LOOM-337).
    try {
      const def = await fetchDefaultProduct();
      if (def) {
        currentProduct = def;
        applyProductConfig(def);
        setFabricPreset(fabricForProduct(def));
        if (def.glb_url) glbUrl = def.glb_url;
        applyProductToHeader(def);
      }
    } catch (e) {
      console.warn("Default product lookup failed, keeping generic header:", e);
    }
  }

  if (slug) {
    try {
      // 5s cap — on a stalled mobile connection the configurator must stay
      // usable in 2D instead of an endless spinner
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (ctrl) setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch(getApiBase() + "/api/products/" + encodeURIComponent(slug), ctrl ? { signal: ctrl.signal } : undefined);
      if (res.ok) {
        const product = await res.json();
        // Ready-made designs are bought as-is — no configurator session
        if ((product.product_type || "custom") === "ready") {
          window.location.replace("catalog.html");
          return;
        }
        currentProduct = product;
        applyProductConfig(product);
        setFabricPreset(fabricForProduct(product));
        if (product.glb_url) glbUrl = product.glb_url;
        applyProductToHeader(product);
      } else if (res.status === 404) {
        showProductUnavailable(); // disabled or removed: never sold as the default garment
      }
    } catch (e) {
      console.warn("Product fetch failed, no 3D model:", e);
    }
  }

  // Remember which garment to fetch; the fetch itself waits for the preview to
  // be opened. ensurePreview3D() awaits _productReady before reading this, so
  // opening the preview early cannot race us into loading the wrong model and
  // then a second one on top of it.
  _pendingGlbUrl = glbUrl;
}

// ── Product config (LOOM-166) ─────────────────────────────────────
// Swatches, sizes and the print area come from the product's `config`
// (GET /api/products[/<slug>], LOOM-165). A null config (an API before
// migration 0022) keeps the built-in lists. Names are data: text only.
let productUnavailable = false;

// Server refusal codes (backend/src/lib/variant.ts) and the same checks here.
const UNSOLD = {
  product_unavailable: ["cfg.productUnavailable", "Этот товар сейчас недоступен"],
  size_unavailable: ["cfg.sizeUnavailable", "Этот размер недоступен — выберите другой"],
  color_unavailable: ["cfg.colorUnavailable", "Этот цвет недоступен — выберите другой"],
  print_unavailable: ["cfg.blankNote", "Этот товар продаётся без принта"],
};
function unsoldText(code) {
  const k = UNSOLD[code];
  return k ? CT(k[0], k[1]) : "";
}

/** Why the current pick cannot be bought, translated; "" when it can. */
function unsoldReason() {
  if (productUnavailable) return unsoldText("product_unavailable");
  const cfg = currentProduct && currentProduct.config;
  if (!cfg) return "";
  if (Array.isArray(cfg.sizes) && !cfg.sizes.includes(selectedSize)) return unsoldText("size_unavailable");
  if (!colorAvailable(designState.shirtColor)) return unsoldText("color_unavailable");
  return "";
}

/** A disabled or unknown product: say so where its name goes. addToCart refuses. */
function showProductUnavailable() {
  productUnavailable = true;
  ["panel-product-name", "sheet-product-name"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.setAttribute("data-i18n", "cfg.productUnavailable"); // i18n.apply re-translates it
    el.textContent = unsoldText("product_unavailable");
  });
}

function applyProductConfig(product) {
  const cfg = product && product.config;
  if (!cfg) return;
  try { _applyProductConfig(cfg, PHOTO_ART[product.slug]); }
  catch (e) { console.warn("[LOOM] product config not applied:", e); } // never costs the product load
}
function _applyProductConfig(cfg, photo) {
  applyPrintArea(cfg.print_area);
  applyFlatArt(photo || cfg.flat_art);
  if (Array.isArray(cfg.colors) && cfg.colors.length) {
    SHIRT_COLORS.splice(0, SHIRT_COLORS.length, ...cfg.colors.map((c) => ({
      hex: String(c.hex).toUpperCase(),
      name: c.name_ru,
      names: { uz: c.name_uz, ru: c.name_ru, en: c.name_en },
      available: c.available !== false,
    })));
    const first = SHIRT_COLORS.find((c) => c.available);
    if (first) DEFAULT_SHIRT_COLOR = first.hex;
    if (!colorAvailable(designState.shirtColor)) designState.shirtColor = DEFAULT_SHIRT_COLOR;
    buildColorSwatches();
  }
  if (Array.isArray(cfg.sizes) && cfg.sizes.length) buildSizeButtons(cfg.sizes);
  paintShirtColor(designState.shirtColor); // redraws both faces on the new rect
}

// DEFAULT_PRINT_RECTS was measured at these.
const SEED_W_FRAC = 0.55, SEED_TOP_FRAC = 0.20;

/**
 * The product's platen on the seeded rects: same neckline and centre, its own width, drop and aspect.
 * 3D texture rects only: the 2D box is the flat art's own (applyFlatArt), so width_frac never moves it.
 */
function applyPrintArea(pa) {
  const pc = pa && pa.platen_cm;
  const wf = Number(pa && pa.width_frac), tf = Number(pa && pa.top_frac);
  if (!pc || !(pc.w > 0 && pc.h > 0 && wf > 0 && wf <= 1 && tf >= 0 && tf <= 1)) return;
  PLATEN_CM.w = Number(pc.w);
  PLATEN_CM.h = Number(pc.h);
  PLATEN_W_FRAC = wf;
  PLATEN_TOP_FRAC = tf;
  const k = wf / SEED_W_FRAC;
  ["front", "back"].forEach((v) => {
    const d = DEFAULT_PRINT_RECTS[v], w = d.w * k;
    PRINT_RECTS[v] = { x: d.x + (d.w - w) / 2, y: d.y + tf * w - SEED_TOP_FRAC * d.w, w, h: w * PLATEN_CM.h / PLATEN_CM.w };
  });
}

// LOOM-357: the 2D garment is the photoreal picture the catalogue shows
// (LOOM-343/344; the same slugs as PHOTO in products-catalog.js), in
// config.flat_art's shape. A garment without one keeps its config.flat_art.
// `print` is where the 3D print rect shows on each picture: measured against
// the 3D front and back views (a centred 28 cm print: its width against the
// body and the outline, its centre against the height), then kept clear of
// the collar, the hood and the hoodie pocket, which sit differently on the
// pictures. Re-measure when a picture, a model or a print_area changes.
const PHOTO_ART = {
  "tshirt-regular": {
    front: { src: "images/home/hero-tee-v1.webp", print: { x: 0.308, y: 0.165, w: 0.39 } },
    back: { src: "images/garments/tee-back-v1.webp", print: { x: 0.312, y: 0.134, w: 0.373 } },
  },
  "hoodie-regular": {
    front: { src: "images/garments/hoodie-front-v1.webp", print: { x: 0.3125, y: 0.225, w: 0.375 } },
    back: { src: "images/garments/hoodie-back-v1.webp", print: { x: 0.311, y: 0.229, w: 0.378 } },
  },
  "sweatshirt": {
    front: { src: "images/garments/sweatshirt-front-v1.webp", print: { x: 0.291, y: 0.196, w: 0.418 } },
    back: { src: "images/garments/sweatshirt-back-v1.webp", print: { x: 0.316, y: 0.169, w: 0.368 } },
  },
};

/**
 * The product's flat-editor art (config.flat_art). The built-in T-shirt art is
 * the fallback. Product art keeps FLAT_ART's framing (a square image), and its
 * optional print {x, y, w} places the print box on it as fractions of the image;
 * without one the face keeps the T-shirt's box. The height follows the print
 * rect's aspect, as _flatPrintRectIn draws it. Runs after applyPrintArea.
 */
function applyFlatArt(fa) {
  ["front", "back"].forEach((v) => {
    const f = fa && fa[v], art = FLAT_ART[v], p = f && f.print, pr = PRINT_RECTS[v];
    if (p) art.print = { x: p.x, y: p.y, w: p.w, h: p.w * art.aspect * pr.h / pr.w };
    if (!f || !f.src || f.src === art.src) return;
    art.src = f.src;
    art.srcSmall = f.src_small || f.src;
    delete art.deriveBack; // real back art, not the T-shirt front turned around
  });
  _flatTint.key = null; // the cached garment layer may hold the old art
}

/** Size buttons in the product's order. A size it no longer has is unpicked. */
function buildSizeButtons(sizes) {
  const row = document.getElementById("size-selector");
  if (!row) return;
  if (selectedSize && !sizes.includes(selectedSize)) selectedSize = null;
  row.textContent = "";
  sizes.forEach((sz) => {
    const b = document.createElement("button");
    b.className = "size-btn";
    b.dataset.size = sz;
    b.textContent = sz;
    row.appendChild(b);
  });
  syncPickers();
}

/**
 * Register the decoder for meshopt-compressed product models.
 *
 * Deliberately the only place a codec is named: one vendored file
 * (assets/vendor/meshopt_decoder.js), one function, one call site. Swapping
 * codecs — Draco is the standing candidate, see assets/models/README.md —
 * should touch this function, the <script> tag in configurator.html, and
 * nothing else.
 *
 * Product models fetched from R2 via product.glb_url may also be uncompressed.
 * GLTFLoader only calls a registered decoder when the file actually declares
 * EXT_meshopt_compression, so registering unconditionally leaves them alone.
 */
function attachGeometryDecoder(loader) {
  if (typeof MeshoptDecoder === "undefined") {
    // Vendored script missing or blocked. Say so once, clearly: the loader's
    // own error is "setMeshoptDecoder must be called before loading compressed
    // files", which sends you looking in the wrong place.
    console.error("[LOOM] Meshopt decoder not loaded — check assets/vendor/meshopt_decoder.js");
    return loader;
  }
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

function loadShirtModel(glbUrl) {
  const loader = attachGeometryDecoder(new THREE.GLTFLoader());

  // Returns a promise so ensurePreview3D() can sequence on it. A model that
  // fails REJECTS: no stand-in garment, the customer stays in 2D and the next
  // 3D tap retries (ensurePreview3D's catch). So does a product with no model.
  if (!glbUrl) return Promise.reject(new Error("no 3D model for this product"));
  return new Promise((resolve, reject) => {
  loader.load(
    glbUrl,

    // onLoad
    function (gltf) {
      const object = gltf.scene;

      // Reset material collections before assigning materials for this model.
      shirtMaterials = [];
      frontPrintMaterials = [];
      backPrintMaterials = [];
      plainColorMaterials = [];
      frontBodyMeshes = [];
      backBodyMeshes = [];

      // Normalize UVs across the whole model to preserve atlas layout
      // and avoid applying the full design on each mesh separately.
      normalizeModelUVsGlobally(object);

      // Replace all mesh materials with a single fabric-like DoubleSide material.
      // Front/back body keep their own maps; sleeves/ribbing stay plain color.
      object.traverse(function (child) {
        if (!child.isMesh) return;

        const originalMaterialName =
          (Array.isArray(child.material)
            ? child.material[0]?.name
            : child.material?.name) || "";
        const matName = originalMaterialName.toLowerCase();

        const isRibbing =
          matName.includes("rib") ||
          matName.includes("neck") ||
          matName.includes("collar") ||
          nodeHasAnyNameInHierarchy(child, ["rib", "neck", "collar"]);
        const isSleeve =
          matName.includes("sleeve") ||
          nodeHasAnyNameInHierarchy(child, ["sleeve"]);
        const isBackBody = nodeHasAnyNameInHierarchy(child, ["body_back"]);
        const isFrontBody =
          nodeHasAnyNameInHierarchy(child, ["body_front"]) ||
          (matName.includes("body") && !isBackBody && !isSleeve && !isRibbing);

        let map = null;
        if (isFrontBody) map = frontTexture;
        if (isBackBody) map = backTexture;
        if (!isFrontBody && !isBackBody) map = plainTexture;

        // Physical, not Standard: cotton needs sheen (see applyFabricDetail).
        // Standard is the fallback for a three build without it — the garment
        // still renders, just without the fibre halo.
        const Fabric = THREE.MeshPhysicalMaterial || THREE.MeshStandardMaterial;
        const mat = new Fabric({
          map,
          // FrontSide, with a BackSide lining added below — see addLining().
          // DoubleSide alone lights the inside of the collar as if it faced
          // the camera, which put a white band across a navy shirt.
          side: THREE.FrontSide,
          roughness: 0.75,
          metalness: 0.0,
          envMapIntensity: FABRIC_ENV_INTENSITY,
        });

        if (!isFrontBody && !isBackBody) {
          mat.color.set(0xffffff);
        }

        // Surface detail. A model authored with its own normal map on native
        // 0–1 UVs keeps it; everything else gets the tiled cotton fabric.
        const orig = Array.isArray(child.material) ? child.material[0] : child.material;
        if (_modelUvNative && orig && orig.normalMap) {
          mat.normalMap = orig.normalMap;
          mat.normalScale = orig.normalScale ? orig.normalScale.clone() : new THREE.Vector2(1, 1);
          if (orig.roughnessMap) { mat.roughnessMap = orig.roughnessMap; mat.roughness = 1.0; }
          mat.userData.ownNormalMap = true;
        } else {
          applyFabricDetail(mat);
        }
        applyFabricTone(mat); // also before the fabric maps arrive, and for authored maps

        child.material = mat;
        shirtMaterials.push(mat);

        if (isFrontBody) {
          frontPrintMaterials.push(mat);
          frontBodyMeshes.push(child);
        } else if (isBackBody) {
          backPrintMaterials.push(mat);
          backBodyMeshes.push(child);
        } else {
          plainColorMaterials.push(mat);
        }
      });

      // No Body_Front / Body_Back node means that side's design has nowhere to
      // go: it renders blank. That is an asset problem (see assets/models/README.md).
      if (!frontPrintMaterials.length || !backPrintMaterials.length) {
        console.error("[LOOM] model is missing a print panel (front: " + frontPrintMaterials.length +
          ", back: " + backPrintMaterials.length + "); designs on that side cannot be shown in 3D:", glbUrl);
      }

      orientGarmentParts(object); // before addLining(), and while not yet in the scene
      scene.add(object);
      shirtObject = object;
      addLining(object);

      // Ensure maps/colors are coherent right after model load.
      applyActiveTexture();

      // Auto-fit: normalize size and frame camera to fill ~75% of viewport.
      fitCameraToObject(object);

      // Lights and the contact shadow follow the garment's final size — which
      // only exists after the fit above rescales the model.
      fitStudioToObject(object);

      // Extract UV→world triangles AFTER the fit (which scales the model), so the
      // 2D editor's texture↔screen map uses final world positions.
      buildMeshTris();

      // The pivot comes only now: every measurement above has read the
      // garment's final world positions, which the entrance never changes.
      startEntrance(object);

      // Hide loading overlay
      hideLoadingOverlay();
      resolve();
    },

    // onProgress
    function (xhr) {
      if (xhr.total) setLoadProgress(Math.round((xhr.loaded / xhr.total) * 100));
    },

    // onError: logged once by showPreviewError()
    reject,
  );
  });
}

// ── Entrance ─────────────────────────────────────────────────────
// The fitted garment sits in a pivot at the aim point. Once per load the pivot
// grows from 0.001 (not 0: a zero scale is a singular matrix) to 1 with a half
// turn. At the end the pivot is the identity, so the garment is exactly where
// the fit put it. Reduced motion skips straight to the end.
const ENTRANCE_MS = 1800;
const _reducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
let _pivot = null;       // the garment's parent; exported in the order GLB
let _entrance = null;    // { t0, res } while the entrance runs
let _entranceEnd = Promise.resolve(); // settles when the entrance is over

function startEntrance(object) {
  const at = INITIAL_VIEW.target;
  if (!at || _pivot) return;
  try {
    const pivot = new THREE.Group();
    pivot.position.copy(at);
    object.position.sub(at);
    pivot.add(object);
    scene.add(pivot);
    _pivot = pivot;
    if (_reducedMotion && _reducedMotion.matches) return;
    pivot.scale.setScalar(0.001);
    pivot.rotation.y = Math.PI;
    _entranceEnd = new Promise((res) => { _entrance = { t0: 0, res }; });
  } catch (e) {
    // Never the load-error path: the garment simply shows at full size.
    _entrance = null;
    if (_pivot) { _pivot.scale.setScalar(1); _pivot.rotation.y = 0; }
  }
}

function _stepEntrance(now) {
  // The clock starts on the first frame, so a slow first render can't eat it.
  if (!_entrance.t0) _entrance.t0 = now;
  const p = (now - _entrance.t0) / ENTRANCE_MS;
  if (p >= 1) { finishEntrance(); return; }
  const k = 1 - Math.pow(1 - p, 3); // ease-out
  _pivot.scale.setScalar(0.001 + 0.999 * k);
  _pivot.rotation.y = Math.PI * (1 - k);
}

/** Jump the entrance to its end. Snapshots and the GLB export call it first. */
function finishEntrance() {
  const e = _entrance;
  if (!e) return;
  _entrance = null;
  _pivot.scale.setScalar(1);
  _pivot.rotation.y = 0;
  e.res();
}

function hideLoadingOverlay() {
  const overlay = document.getElementById("loading-overlay");
  if (!overlay) return;
  overlay.style.opacity = "0";
  setTimeout(() => (overlay.style.display = "none"), 500);
}

// The GLB is quantized (normalized ints) and this three.js (r128) does not
// scale those back on read: divide by the type's max to get the real value.
const QUANT_NORM = { Int8Array: 127, Uint8Array: 255, Int16Array: 32767, Uint16Array: 65535 };

/**
 * LOOM-209: the free strip of the 3D stage between the 2D/3D pill and the
 * Front/Back toggle, in stage px, when both sit over the stage's centre column
 * (the phone layout; on desktop the pill is in the corner). null otherwise,
 * including while the 3D is hidden.
 */
function chipBand() {
  const box = document.getElementById("three-container");
  const pill = document.querySelector(".surface-toggle");
  const tog = document.querySelector(".view-toggle");
  if (!box || !pill || !tog || !box.clientHeight) return null;
  const c = box.getBoundingClientRect();
  const p = pill.getBoundingClientRect();
  const t = tog.getBoundingClientRect();
  const cx = c.left + c.width / 2;
  const over = (r) => r.height > 0 && r.left < cx && r.right > cx;
  if (!over(p) || !over(t)) return null;
  const GAP = 12; // 8px clear is the floor; the rest absorbs perspective and sampling
  const top = p.bottom - c.top + GAP;
  const bottom = t.top - c.top - GAP;
  if (bottom <= top) return null;
  return { W: c.width, H: c.height, h: bottom - top, dy: (top + bottom - c.height) / 2 };
}

/**
 * Auto-fit model into view so it fills roughly 75% of the viewport.
 * Also computes front/back camera anchors and reasonable zoom limits.
 */
function fitCameraToObject(object) {
  if (!object || !camera || !controls) return;

  object.updateMatrixWorld(true);

  // Normalize model scale first so very small/huge assets frame consistently.
  const initialBox = new THREE.Box3().setFromObject(object);
  const initialSize = initialBox.getSize(new THREE.Vector3());
  const initialMaxDim = Math.max(initialSize.x, initialSize.y, initialSize.z);
  if (initialMaxDim > 0) {
    const desiredMaxDim = 2.2;
    const scale = desiredMaxDim / initialMaxDim;
    object.scale.multiplyScalar(scale);
    object.updateMatrixWorld(true);
  }

  const box = new THREE.Box3().setFromObject(object);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  if (!(size.x > 0 && size.y > 0 && size.z > 0)) return;

  // Aim at the garment's own centre, level with it, so it sits in the middle
  // of the stage the way the 2D flat does. Aiming at the chest (above centre,
  // camera higher still) pushed the garment down onto the Front/Back toggle.
  // Aim x/z at the TORSO, not the full bbox — the posed sleeves drag the
  // bbox centre sideways, which parks even a centred print off-axis.
  const torsoMeshes = frontBodyMeshes.concat(backBodyMeshes);
  let aim = center;
  if (torsoMeshes.length) {
    const tb = new THREE.Box3();
    torsoMeshes.forEach((m) => tb.expandByObject(m));
    aim = tb.getCenter(new THREE.Vector3());
  }
  const chestTarget = new THREE.Vector3(aim.x, center.y, aim.z);

  // Anchor the front/back views on the GARMENT'S facing axis, not world Z.
  // The scan is rotated ~25° in world space; a world-axis camera views it
  // obliquely, and from an oblique view no print placement can look centred.
  const facing = garmentFacingDir();
  _garmentFacing = facing.clone();

  // Same margin above and below as the 2D stage box leaves under the flat:
  // its bottom padding is what keeps the hem clear of the Front/Back toggle.
  // 88% fill across — a small breathing margin at the sides.
  const fov = THREE.MathUtils.degToRad(camera.fov);
  const stageH = renderer ? renderer.getSize(new THREE.Vector2()).y : 0;
  const stageBox = document.querySelector(".flat-stagebox");
  const clearPx = stageBox ? parseFloat(getComputedStyle(stageBox).paddingBottom) || 0 : 0;
  let fillV = stageH > 0 ? Math.min(0.88, Math.max(0.5, 1 - (2 * clearPx) / stageH)) : 0.88;
  // LOOM-209: where the 2D/3D pill sits over the garment (phone and tablet),
  // fill only the strip between it and the Front/Back toggle; a lens shift
  // below centres the garment in that strip.
  const band = chipBand();
  if (band) fillV = Math.min(0.88, band.h / band.H);
  // Hidden behind the 2D editor: no real stage size and no chips to measure.
  // onWindowResize() fits again once the 3D is shown.
  const box3d = document.getElementById("three-container");
  _refitOnShow = !!box3d && !box3d.clientHeight;
  const tanV = Math.tan(fov * 0.5) * fillV;
  const tanH = Math.tan(fov * 0.5) * Math.max(camera.aspect, 0.01) * 0.88;
  // Fit the real surface from each side, not the bounding box: the garment
  // is deeper on one side, so one shared distance made the Back look bigger
  // than the Front, and the box's corners made both look smaller than needed.
  const eachVertex = (fn) => object.traverse((m) => {
    const pos = m.isMesh && m.geometry && m.geometry.attributes.position;
    if (!pos) return;
    const q = pos.normalized ? 1 / (QUANT_NORM[pos.array.constructor.name] || 1) : 1;
    const p = new THREE.Vector3();
    // Every third vertex: the scan is dense (~245k), the extremes move under
    // 0.2px, and a phone does not stall on it during the load.
    for (let i = 0; i < pos.count; i += 3) {
      fn(p.fromBufferAttribute(pos, i).multiplyScalar(q).applyMatrix4(m.matrixWorld).sub(chestTarget));
    }
  });
  const right = new THREE.Vector3(facing.z, 0, -facing.x);
  let distF = 0, distB = 0;
  eachVertex((p) => {
    const reach = Math.max(Math.abs(p.y) / tanV, Math.abs(p.dot(right)) / tanH);
    const depth = p.dot(facing);
    if (reach + depth > distF) distF = reach + depth;
    if (reach - depth > distB) distB = reach - depth;
  });
  const distance = Math.max(distF, distB);
  // Perspective draws the near hem further below centre than the far collar
  // sits above it; lower the aim by half the difference so it is centred.
  let up = 0, down = 0;
  eachVertex((p) => {
    const t = p.y / (distF - p.dot(facing));
    if (t > up) up = t;
    if (-t > down) down = -t;
  });
  chestTarget.y -= ((down - up) / 2) * distF;

  CAM_VIEWS.front.x = chestTarget.x + facing.x * distF;
  CAM_VIEWS.front.y = chestTarget.y;
  CAM_VIEWS.front.z = chestTarget.z + facing.z * distF;
  CAM_VIEWS.back.x = chestTarget.x - facing.x * distB;
  CAM_VIEWS.back.y = chestTarget.y;
  CAM_VIEWS.back.z = chestTarget.z - facing.z * distB;

  camera.near = Math.max(0.01, distance / 120);
  camera.far = Math.max(50, distance * 20 + size.length());
  // A lens shift, not an aim offset: the orbit still turns about the garment.
  if (band) camera.setViewOffset(band.W, band.H, 0, -band.dy, band.W, band.H);
  else camera.clearViewOffset();

  camera.position.set(CAM_VIEWS.front.x, CAM_VIEWS.front.y, CAM_VIEWS.front.z);
  controls.target.copy(chestTarget);
  // Close enough for the print rect to be as wide as in the zoomed 2D view
  // (~2.8x the framing at 1280x860; 0.7 stopped at 1.43x).
  controls.minDistance = distance * 0.3;
  controls.maxDistance = distance * 1.8;
  controls.update();

  INITIAL_VIEW.position = camera.position.clone();
  INITIAL_VIEW.target = chestTarget.clone();

  camAnim.targetX = camera.position.x;
  camAnim.targetY = camera.position.y;
  camAnim.targetZ = camera.position.z;
  camAnim.targetLookX = controls.target.x;
  camAnim.targetLookY = controls.target.y;
  camAnim.targetLookZ = controls.target.z;
  camAnim.active = false;

  if (renderer && scene && camera) { updateStudioRig(); renderer.render(scene, camera); }
}

// ================================================================
// SECTION 8 — ANIMATION LOOP
// ================================================================

// Render on demand. An idle garment drawn 60-120 times a second (shadow pass +
// ~220k-triangle main pass, MSAA) pegs a phone GPU and starves touch handling.
// A frame is drawn only when the camera moves, an animation runs, or something
// the picture depends on changed: texture/material versions (every
// needsUpdate bumps them), canvas size, or the scene graph.
let _lastSceneKey = "";
function _sceneKey() {
  let k = renderer.domElement.width + "x" + renderer.domElement.height + "|" + scene.children.length;
  [frontTexture, backTexture, plainTexture, fabricNormalTexture].forEach((t) => { k += "|" + (t ? t.version : 0); });
  shirtMaterials.forEach((m) => { k += "|" + m.version + ":" + (m.map ? m.map.version : 0); });
  return k;
}

function animate() {
  requestAnimationFrame(animate);

  // Read before stepping: the last step of an animation clears its flag and
  // still needs its frame drawn.
  const animating = !!(_turn || _entrance || camAnim.active);
  if (_turn) _stepTurn(performance.now());
  if (_entrance) _stepEntrance(performance.now());

  // Smooth camera lerp for front/back transitions
  if (camAnim.active) {
    const speed = 0.09;
    camera.position.x = THREE.MathUtils.lerp(
      camera.position.x,
      camAnim.targetX,
      speed,
    );
    camera.position.y = THREE.MathUtils.lerp(
      camera.position.y,
      camAnim.targetY,
      speed,
    );
    camera.position.z = THREE.MathUtils.lerp(
      camera.position.z,
      camAnim.targetZ,
      speed,
    );

    controls.target.x = THREE.MathUtils.lerp(
      controls.target.x,
      camAnim.targetLookX,
      speed,
    );
    controls.target.y = THREE.MathUtils.lerp(
      controls.target.y,
      camAnim.targetLookY,
      speed,
    );
    controls.target.z = THREE.MathUtils.lerp(
      controls.target.z,
      camAnim.targetLookZ,
      speed,
    );

    const posDist = camera.position.distanceTo(
      new THREE.Vector3(camAnim.targetX, camAnim.targetY, camAnim.targetZ),
    );
    const lookDist = controls.target.distanceTo(
      new THREE.Vector3(
        camAnim.targetLookX,
        camAnim.targetLookY,
        camAnim.targetLookZ,
      ),
    );
    if (posDist < 0.005 && lookDist < 0.005) {
      camera.position.set(camAnim.targetX, camAnim.targetY, camAnim.targetZ);
      controls.target.set(
        camAnim.targetLookX,
        camAnim.targetLookY,
        camAnim.targetLookZ,
      );
      camAnim.active = false;
    }
  }

  // true while the orbit (or its damping) is still moving the camera
  const moved = controls.update();
  updateStudioRig();
  // While the flat editor is up the 3D canvas is display:none, so drawing it
  // every frame burns battery on a phone for pixels nobody can see. In split
  // mode it IS on screen, so it draws. Snapshots and exports call
  // renderer.render() explicitly, so they are unaffected either way.
  if (!flatMode) {
    const key = _sceneKey();
    if (moved || animating || key !== _lastSceneKey) {
      _lastSceneKey = key;
      renderer.render(scene, camera);
    }
  } else {
    // The entrance, a camera glide or orbit damping can finish while the 2D
    // editor is up: draw the first frame back in 3D whatever the key says.
    _lastSceneKey = "";
  }
  // Keep the 2D handles glued to the design as the shirt orbits — but only redraw
  // when the camera actually moved (state changes redraw via redrawActive).
  if (editMode && typeof drawEditor === "function") {
    const k = camera.position.x.toFixed(2) + "," + camera.position.y.toFixed(2) + "," +
      camera.position.z.toFixed(2) + "|" + controls.target.x.toFixed(2) + "," + controls.target.y.toFixed(2);
    if (k !== _lastCamKey) { _lastCamKey = k; drawEditor(); }
  }
}

/** Instantly snap camera to front or back position (no lerp). */
function setCameraView(view) {
  // No camera until the 3D preview boots; ensurePreview3D() opens on designState.activeView then.
  if (!camera || !controls) return;
  const pos = CAM_VIEWS[view];
  const target = INITIAL_VIEW.target || new THREE.Vector3(0, 0, 0);
  camera.position.set(pos.x, pos.y, pos.z);
  controls.target.set(target.x, target.y, target.z);
  controls.update();
  camAnim.active = false;
  if (renderer && camera && scene) { updateStudioRig(); renderer.render(scene, camera); }
}

function bindResetViewButton() {
  const btn = document.getElementById("btn-reset-view");
  if (!btn) return;

  btn.addEventListener("click", () => {
    if (!INITIAL_VIEW.position || !INITIAL_VIEW.target) return;

    // The single side switch (LOOM-186): buttons, texture AND the panel move
    // to the front. It also stops Turntable; the camera glides below.
    setActiveView("front", true);

    camAnim.targetX = INITIAL_VIEW.position.x;
    camAnim.targetY = INITIAL_VIEW.position.y;
    camAnim.targetZ = INITIAL_VIEW.position.z;
    camAnim.targetLookX = INITIAL_VIEW.target.x;
    camAnim.targetLookY = INITIAL_VIEW.target.y;
    camAnim.targetLookZ = INITIAL_VIEW.target.z;
    camAnim.active = true;
  });
}

// ── Camera modes: Free, Turntable, Turntable + zoom ─────────────
// Turntable sets the azimuth from the clock, so one turn takes TURN_MS at any
// frame rate. The zoom tile dollies toward the existing minimum distance and
// back between 30% and 70% of each turn; the orbit limits never change.
const TURN_MS = 8000;
let camMode = "free";
let _turn = null; // running motion: { t0, theta0, r0, zoom, s }
const CAM_MODE_KEYS = {
  free: ["cfg.camFree", "Свободно"],
  turntable: ["cfg.camTurntable", "Вращение"],
  zoom: ["cfg.camTurntableZoom", "Вращение + зум"],
};

function setCamMode(mode) {
  if (!CAM_MODE_KEYS[mode] || mode === camMode) return;
  camMode = mode;
  _turn = null; // Free keeps the pose: the camera simply stops where it is
  _syncCamTiles();
  if (mode === "free") return;
  // Picked in 2D: the same path as the 3D chip. A failed load lands in
  // setFlatMode(true), which selects Free again; the toast is already up.
  if (flatMode) document.getElementById("btn-surface-3d").click();
  if (_preview3D) _preview3D.then(() => { if (camMode === mode && !_turn) _startTurn(); }, () => {});
}

/** Drag, Front/Back, Reset view and 2D end any motion and select Free. */
function stopCamMotion() {
  if (camMode !== "free") setCamMode("free");
}

function _startTurn() {
  if (flatMode || !camera || !controls) return;
  camAnim.active = false;
  const s = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  _turn = { t0: performance.now(), theta0: s.theta, r0: s.radius, zoom: camMode === "zoom", s };
}

function _stepTurn(now) {
  const T = _turn;
  const p = (now - T.t0) / TURN_MS;
  T.s.setFromVector3(camera.position.clone().sub(controls.target)); // keeps the tilt
  T.s.theta = T.theta0 + 2 * Math.PI * p;
  T.s.radius = T.r0;
  if (T.zoom) {
    const f = p % 1;
    if (f > 0.3 && f < 0.7) {
      // The turntable keeps its old dolly depth (0.7 of the framing distance);
      // only the customer's own dolly goes closer.
      const near = Math.min(T.r0, INITIAL_VIEW.position.distanceTo(INITIAL_VIEW.target) * 0.7);
      T.s.radius = T.r0 + (near - T.r0) * (1 - Math.cos(2 * Math.PI * (f - 0.3) / 0.4)) / 2;
    }
  }
  camera.position.setFromSpherical(T.s).add(controls.target);
}

function _syncCamTiles() {
  _syncRadios("cam-tiles", ".cam-tile", "active", (b) => b.dataset.cam === camMode);
  const v = document.getElementById("cam-acc-value");
  if (v) {
    const [key, fb] = CAM_MODE_KEYS[camMode];
    v.setAttribute("data-i18n", key);
    v.textContent = CT(key, fb);
  }
}

function setCamAccOpen(open) {
  const head = document.getElementById("cam-acc-head");
  const body = document.getElementById("cam-acc-body");
  if (!head || !body) return;
  head.setAttribute("aria-expanded", String(open));
  body.inert = !open;
}

function bindCamModes() {
  const head = document.getElementById("cam-acc-head");
  const tiles = document.getElementById("cam-tiles");
  if (!head || !tiles) return;
  head.addEventListener("click", () => setCamAccOpen(head.getAttribute("aria-expanded") !== "true"));
  tiles.addEventListener("click", (e) => {
    const b = e.target.closest(".cam-tile");
    if (b) setCamMode(b.dataset.cam);
  });
  _syncCamTiles();
}

// ================================================================
// SECTION 9 — DESIGN CANVAS (2D editing preview in panel)
// ================================================================

const DESIGN_CANVAS_SIZE = 256; // px displayed in panel

/**
 * Redraws BOTH design canvases (text + image tabs share the same texture view).
 */
function refreshDesignCanvas() {
  ["design-canvas", "design-canvas-img"].forEach((id) => {
    const dc = document.getElementById(id);
    if (!dc) return;

    const ctx = dc.getContext("2d");
    const srcCanvas =
      designState.activeView === "front" ? frontTexCanvas : backTexCanvas;

    // Scale the full 1024x1024 texture down to 256x256
    ctx.clearRect(0, 0, DESIGN_CANVAS_SIZE, DESIGN_CANVAS_SIZE);
    ctx.drawImage(srcCanvas, 0, 0, DESIGN_CANVAS_SIZE, DESIGN_CANVAS_SIZE);

    // Draw print-area guide (dashed blue rectangle)
    const sc = DESIGN_CANVAS_SIZE / TEX_SIZE;
    const pr = printRect();
    ctx.save();
    ctx.strokeStyle = "rgba(10, 132, 255, 0.55)";
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 3]);
    ctx.strokeRect(pr.x * sc, pr.y * sc, pr.w * sc, pr.h * sc);
    ctx.setLineDash([]);
    ctx.restore();
  });
}

// ================================================================
// SECTION 9b — ACTIVE-ELEMENT HELPERS
// ================================================================

/**
 * The selected element, if it currently has something to draw. Falls back to the
 * topmost drawable element so the handles never vanish after a delete.
 */
function _activeDraggable() {
  const drawable = (e) => (e.type === "text" ? !!e.content : !!e.img);
  const sel = selectedElement();
  if (sel && drawable(sel)) return sel;
  const list = elementsOf();
  for (let i = list.length - 1; i >= 0; i--) if (drawable(list[i])) return list[i];
  return null;
}

// The id of the active, content-bearing element, or null.
function _activeId() {
  const el = _activeDraggable();
  return el ? el.id : null;
}

function _syncSlider(id, dispId, val, suffix) {
  const s = document.getElementById(id); if (s) s.value = val;
  const d = document.getElementById(dispId); if (d) d.textContent = val + suffix;
}

/** Mirror a gesture-driven size/scale change back into the dock's numeric field. */
function _syncSelNum(el) {
  const n = document.getElementById("dock-sel-num");
  if (n && el) n.value = el.type === "text" ? el.size : el.scalePct;
  checkPrintDpi(el); // every scale gesture (drag handle, pinch, flat editor) lands here
  p3SyncPlace(); // the phone's step 3 preset that matches the new width
}

// ================================================================
// 2D TRANSFORM EDITOR  (flat overlay, decoupled from 3D preview)
// ----------------------------------------------------------------
// Best-practice apparel-customizer model (virtualthreads / Nike By You):
// editing happens on a 2D overlay whose handles are projected LIVE from the
// shirt mesh, so they stay glued to the design at ANY camera angle. Dragging the
// design moves/scales/rotates it; dragging empty shirt ORBITS the product (the
// camera is never locked). The design bakes to the 3D texture via drawTexture so
// the preview stays exact. The "3D / Редактор" chip just shows/hides handles.

let editMode = false;          // design handles shown + editable (orbit still allowed)
let designTabActive = false;   // Design tab currently open
let _ov = null, _ovCtx = null; // overlay canvas + 2d context (pointer-events: none)
let _stage = null;             // #three-container (hosts pointer capture + cursor)
let _editScale = 1;            // texture px per screen px (avg) — nudge/snap units
let _gesture = null;           // active move/scale/rotate gesture
let _pinch = null;             // active two-finger pinch
let _ui = null;                // last-drawn handle positions (page coords) for hit-testing
let _lastCamKey = "";          // camera pose hash → redraw handles only when it moves
const _pointers = new Map();   // pointerId -> {x,y} (only while an edit gesture is active)

const HANDLE_R = 7;            // drawn handle half-size (screen px)
const ROTATE_OFFSET = 34;      // rotate handle distance above the box (screen px)

function _coarsePointer() {
  return !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
}

// ── Exact texture↔screen via mesh projection (no raycasting) ────
// Collect the front/back body geometry as (UV, world-position) triangles, ONCE
// after load. Texture→screen then = find the triangle whose UV contains the
// point, barycentric-interpolate its world position, and camera.project() it.
// Exact (same UVs the bake uses) and fast.
const _UV_BN = 28; // UV bucket grid resolution for fast triangle lookup
function buildMeshTris() {
  if (shirtObject) shirtObject.updateMatrixWorld(true);
  const build = (meshes) => {
    const out = [];
    const tmp = new THREE.Vector3();
    for (const m of meshes) {
      const g = m.geometry;
      if (!g || !g.attributes || !g.attributes.position || !g.attributes.uv) continue;
      const pos = g.attributes.position, uv = g.attributes.uv;
      const idx = g.index ? g.index.array : null;
      const count = idx ? idx.length : pos.count;
      const W = (k) => { tmp.set(pos.getX(k), pos.getY(k), pos.getZ(k)).applyMatrix4(m.matrixWorld); return { x: tmp.x, y: tmp.y, z: tmp.z }; };
      for (let t = 0; t + 2 < count; t += 3) {
        const i0 = idx ? idx[t] : t, i1 = idx ? idx[t + 1] : t + 1, i2 = idx ? idx[t + 2] : t + 2;
        out.push({
          ua: uv.getX(i0), va: uv.getY(i0), pa: W(i0),
          ub: uv.getX(i1), vb: uv.getY(i1), pb: W(i1),
          uc: uv.getX(i2), vc: uv.getY(i2), pc: W(i2),
        });
      }
    }
    return out;
  };
  // UV-space bucket index: each tri added to every bucket its UV bbox overlaps,
  // so texToScreenMesh only tests a handful of candidates (per-frame friendly).
  const index = (tris) => {
    const BN = _UV_BN, buckets = new Array(BN * BN);
    const clampB = (n) => Math.max(0, Math.min(BN - 1, n | 0));
    for (const t of tris) {
      const u0 = Math.min(t.ua, t.ub, t.uc), u1 = Math.max(t.ua, t.ub, t.uc);
      const v0 = Math.min(t.va, t.vb, t.vc), v1 = Math.max(t.va, t.vb, t.vc);
      const bi0 = clampB(u0 * BN), bi1 = clampB(u1 * BN);
      const bj0 = clampB(v0 * BN), bj1 = clampB(v1 * BN);
      for (let bj = bj0; bj <= bj1; bj++) for (let bi = bi0; bi <= bi1; bi++) {
        (buckets[bj * BN + bi] || (buckets[bj * BN + bi] = [])).push(t);
      }
    }
    return { bn: BN, buckets, all: tris };
  };
  _meshTris = {
    front: index(build(frontBodyMeshes)),
    back: index(build(backBodyMeshes)),
  };
  const before = JSON.stringify(PRINT_RECTS);
  resolvePrintRects();
  // The textures were first painted against the legacy fallback rect, before any
  // mesh existed to measure. Anything already placed — a cart item rehydrated
  // while the GLB was still downloading — has to be re-baked against the real
  // rects, or it stays at the fallback's coordinates.
  if (JSON.stringify(PRINT_RECTS) !== before && frontTexCanvas && backTexCanvas) {
    drawTexture("front");
    drawTexture("back");
    applyActiveTexture();
  }
}

/**
 * Measure each face's print rect off its own mesh.
 *
 * The garment is one globally-normalised UV atlas, so the front and back panels
 * sit at different offsets and different scales within it — the reason a single
 * shared rect put artwork ~150px off-centre on the front and ~250px off on the
 * back. For each face we take:
 *   • the panel's texture-space bbox            → the vertical scale reference
 *   • the texture column that maps to the       → the true garment centreline
 *     panel's mid-plane in world X
 * and lay a PLATEN_CM-sized rect on it. The two rects differ in texture px while
 * describing the SAME physical 30×40 cm, which is exactly the point.
 */
function resolvePrintRects() {
  ["front", "back"].forEach((view) => {
    const rect = measurePrintRect(view);
    if (rect) PRINT_RECTS[view] = rect;
  });
  buildCentrelines();
}

// ── Per-height centreline ────────────────────────────────────────
// The stock garment is a posed scan: its midline wanders ~8% of the body width
// between hem and collar. A print rect with one fixed centre column therefore
// reads as off-centre and lopsided at most heights. So instead of a single
// column we measure, for each height, where the torso's own centre actually is,
// and place artwork against THAT. nx 0.5 then sits on the garment's visual
// centreline at whatever height the element happens to be.
const _CENTRELINE_N = 17;                 // rows sampled down the print rect
const _CENTRELINE_M = 5;                  // columns sampled across it
const _centrelines = { front: null, back: null };

// ── Garment-frame lateral axis ───────────────────────────────────
// The scan is rotated ~29° in world space, so "centre in world X" is NOT the
// garment's centre: from the head-on view it reads ~60px right of true. All
// centring math must run along the garment's own left-right axis instead.
function _lateralAxis() {
  const f = _garmentFacing || garmentFacingDir();
  return { x: f.z, z: -f.x }; // facing rotated -90° about Y; (0,0,1) → world X
}
function _latOf(w, L) { return w.x * L.x + w.z * L.z; }

/** Torso width mid-point per world-Y band — front+back together form the tube. */
function _buildTorsoCentreByY() {
  const meshes = frontBodyMeshes.concat(backBodyMeshes);
  if (!meshes.length) return null;
  const L = _lateralAxis();
  const box = new THREE.Box3();
  meshes.forEach((m) => box.expandByObject(m));
  const N = 24, span = box.max.y - box.min.y;
  if (!(span > 0)) return null;
  const lo = new Array(N).fill(Infinity), hi = new Array(N).fill(-Infinity);
  const v = new THREE.Vector3();
  meshes.forEach((m) => {
    const p = m.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      v.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(m.matrixWorld);
      const k = Math.min(N - 1, Math.max(0, Math.floor((v.y - box.min.y) / span * N)));
      const lat = _latOf(v, L);
      if (lat < lo[k]) lo[k] = lat;
      if (lat > hi[k]) hi[k] = lat;
    }
  });
  const mid = [];
  for (let k = 0; k < N; k++) mid[k] = lo[k] < hi[k] ? (lo[k] + hi[k]) / 2 : null;
  for (let k = 1; k < N; k++) if (mid[k] == null) mid[k] = mid[k - 1];
  for (let k = N - 2; k >= 0; k--) if (mid[k] == null) mid[k] = mid[k + 1];
  if (mid[0] == null) return null;
  // 3-tap smooth — raw bands are noisy where the armhole cuts in
  const sm = mid.map((m, k) => (mid[Math.max(0, k - 1)] + m + mid[Math.min(N - 1, k + 1)]) / 3);
  return { y0: box.min.y, y1: box.max.y, mid: sm };
}

let _torsoCentre = null;
function _torsoCentreAtY(y) {
  if (!_torsoCentre) return 0;
  const { y0, y1, mid } = _torsoCentre;
  const t = Math.max(0, Math.min(1, (y - y0) / (y1 - y0))) * (mid.length - 1);
  const i = Math.min(mid.length - 2, Math.floor(t));
  return mid[i] + (mid[i + 1] - mid[i]) * (t - i);
}

/**
 * Build a row × column grid of texture coordinates for the print area.
 *
 * Every node is solved against a WORLD target: LEVEL heights down the rect and
 * the garment's centre at that height ± symmetric fractions of the platen's
 * real width. Solving texture rows only (the previous scheme) left two scan
 * artifacts visible: a constant atlas width tapers as the physical width
 * drifts, and the atlas rows themselves tilt ~2.5° off level, which tilted the
 * guide AND the baked artwork. Nodes are found by Newton iteration on the
 * texture→world map (a scan line search can't solve two coordinates at once).
 */
function buildCentrelines() {
  _torsoCentre = _buildTorsoCentreByY();
  const L = _lateralAxis();
  ["front", "back"].forEach((view) => {
    const m = _meshTris[view];
    if (!m || !m.all.length || !_torsoCentre) { _centrelines[view] = null; return; }
    const r = PRINT_RECTS[view];

    // Physical extents, measured at the rect's mid row / mid column.
    const midTx = r.x + r.w / 2, midTy = r.y + r.h / 2;
    const wTop = texToWorldMesh(view, midTx, r.y);
    const wBot = texToWorldMesh(view, midTx, r.y + r.h);
    const wl = texToWorldMesh(view, r.x, midTy);
    const wr = texToWorldMesh(view, r.x + r.w, midTy);
    if (!wTop || !wBot || !wl || !wr) { _centrelines[view] = null; return; }
    const yTop = wTop.y, yBot = wBot.y;
    const latL = _latOf(wl, L), latR = _latOf(wr, L);
    const halfW = Math.abs(latR - latL) / 2;
    // The back face is mirrored in the atlas, so +lateral is -u there.
    const flip = latR < latL ? -1 : 1;

    // Fallback Jacobian for probes that fall off the fabric.
    const J0lat = (flip * 2 * halfW) / r.w, J0y = (yBot - yTop) / r.h;

    const solve = (latT, yT, tx, ty) => {
      for (let k = 0; k < 6; k++) {
        const w = texToWorldMesh(view, tx, ty);
        if (!w) { tx = (tx + midTx) / 2; ty = (ty + midTy) / 2; continue; }
        const lat0 = _latOf(w, L);
        const errL = lat0 - latT, errY = w.y - yT;
        if (Math.abs(errL) < 1e-4 && Math.abs(errY) < 1e-4) break;
        // Finite-difference Jacobian [dlat/dtx dlat/dty; dy/dtx dy/dty]
        const h = 4;
        let a = J0lat, b = 0, c = 0, d = J0y;
        let p = texToWorldMesh(view, tx + h, ty), s = h;
        if (!p) { p = texToWorldMesh(view, tx - h, ty); s = -h; }
        if (p) { a = (_latOf(p, L) - lat0) / s; c = (p.y - w.y) / s; }
        p = texToWorldMesh(view, tx, ty + h); s = h;
        if (!p) { p = texToWorldMesh(view, tx, ty - h); s = -h; }
        if (p) { b = (_latOf(p, L) - lat0) / s; d = (p.y - w.y) / s; }
        const det = a * d - b * c;
        if (!det) break;
        tx -= Math.max(-r.w / 4, Math.min(r.w / 4, (d * errL - b * errY) / det));
        ty -= Math.max(-r.h / 4, Math.min(r.h / 4, (-c * errL + a * errY) / det));
      }
      return [tx, ty];
    };

    // ONE centre column for the whole box — the torso centre at the box's mid
    // height. Centring every row at its own height is per-row perfect, but the
    // posed torso LEANS, so the box sheared sideways with it and the eye reads
    // a sheared rectangle as off-centre. A print area is a rigid rectangle:
    // level rows, a single vertical centreline, constant width.
    const cLat = _torsoCentreAtY(yTop + (yBot - yTop) / 2);

    const rows = [];
    for (let i = 0; i < _CENTRELINE_N; i++) {
      const v = i / (_CENTRELINE_N - 1);
      const yT = yTop + (yBot - yTop) * v;
      const cols = [];
      for (let j = 0; j < _CENTRELINE_M; j++) {
        const u = j / (_CENTRELINE_M - 1);
        const latT = cLat + flip * (u - 0.5) * 2 * halfW;
        cols.push(solve(latT, yT, r.x + u * r.w, r.y + v * r.h));
      }
      rows.push(cols);
    }
    _centrelines[view] = rows;
  });
}

/**
 * Texture coordinates [tx, ty] for normalised print position (u, v).
 * Bilinear on the grid; EXTRAPOLATES past the border cells so the Newton
 * inversion in setElTexPos keeps a live derivative at the rect edges.
 */
function texXYAt(view, u, v) {
  const vw = view || designState.activeView;
  const r = printRect(vw);
  const grid = _centrelines[vw];
  if (!grid) return [r.x + u * r.w, r.y + v * r.h];
  const t = v * (grid.length - 1);
  const i = Math.max(0, Math.min(grid.length - 2, Math.floor(t))), ft = t - i;
  const s = u * (_CENTRELINE_M - 1);
  const j = Math.max(0, Math.min(_CENTRELINE_M - 2, Math.floor(s))), fs = s - j;
  const lerp2 = (k) => {
    const a = grid[i][j][k] + (grid[i][j + 1][k] - grid[i][j][k]) * fs;
    const b = grid[i + 1][j][k] + (grid[i + 1][j + 1][k] - grid[i + 1][j][k]) * fs;
    return a + (b - a) * ft;
  };
  return [lerp2(0), lerp2(1)];
}

/**
 * Local angle (radians) of the LEVEL row direction in texture space at (u, v).
 * Baking artwork rotated by this keeps its baseline level on the garment even
 * though the atlas rows tilt ~2.5°. Normalised to (-90°, 90°] so glyphs never
 * flip on the mirrored back face.
 */
function gridTiltAt(view, u, v) {
  const e = 0.05;
  const p0 = texXYAt(view, u - e, v), p1 = texXYAt(view, u + e, v);
  let dx = p1[0] - p0[0], dy = p1[1] - p0[1];
  if (dx < 0) { dx = -dx; dy = -dy; }
  if (!dx && !dy) return 0;
  return Math.atan2(dy, dx);
}

/**
 * LATERAL coordinate of the garment's mirror plane (garment frame, not world X —
 * the scan is rotated ~29°, so a world-X midpoint sits visibly off-centre).
 *
 * Measured from the TORSO only — front + back body panels together. The full
 * model's bbox is skewed by asymmetrically posed sleeves (0.063 on the stock
 * model vs the true 0.004), and either panel alone is skewed the other way
 * because each wraps around the body's sides by a different amount. The two
 * panels as a pair form a closed tube, which is symmetric.
 */
function garmentSymmetryPlaneLat() {
  const meshes = frontBodyMeshes.concat(backBodyMeshes);
  if (!meshes.length) return 0;
  const L = _lateralAxis();
  let lo = Infinity, hi = -Infinity;
  const v = new THREE.Vector3();
  meshes.forEach((m) => {
    const p = m.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      v.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(m.matrixWorld);
      const lat = _latOf(v, L);
      if (lat < lo) lo = lat;
      if (lat > hi) hi = lat;
    }
  });
  return lo < hi ? (lo + hi) / 2 : 0;
}

/**
 * Horizontal unit vector pointing out of the garment's FRONT.
 *
 * The posed scan is rotated ~25° in world space, so cameras anchored on the
 * world Z axis view the shirt from an angle and the print area reads
 * off-centre no matter how correctly it is placed. Derived from panel vertex
 * centroids (front minus back) rather than averaged normals — the cloth has
 * an inner shell whose normals face backwards and poison any normal average.
 */
function garmentFacingDir() {
  const centroid = (meshes) => {
    const s = new THREE.Vector3(), v = new THREE.Vector3();
    let n = 0;
    meshes.forEach((m) => {
      const p = m.geometry.attributes.position;
      for (let i = 0; i < p.count; i += 7) {
        v.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(m.matrixWorld);
        s.add(v); n++;
      }
    });
    return n ? s.multiplyScalar(1 / n) : null;
  };
  const f = centroid(frontBodyMeshes), b = centroid(backBodyMeshes);
  if (!f || !b) return new THREE.Vector3(0, 0, 1);
  const d = f.sub(b);
  d.y = 0;
  return d.lengthSq() > 1e-8 ? d.normalize() : new THREE.Vector3(0, 0, 1);
}

function measurePrintRect(view) {
  const m = _meshTris[view];
  if (!m || !m.all.length) return null;

  // Panel bbox in texture space.
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const t of m.all) {
    u0 = Math.min(u0, t.ua, t.ub, t.uc); u1 = Math.max(u1, t.ua, t.ub, t.uc);
    v0 = Math.min(v0, t.va, t.vb, t.vc); v1 = Math.max(v1, t.va, t.vb, t.vc);
  }
  const top = v0 * TEX_SIZE, bottom = v1 * TEX_SIZE;
  const panelL = u0 * TEX_SIZE, panelR = u1 * TEX_SIZE;
  const panelW = panelR - panelL, panelH = bottom - top;
  if (!(panelW > 0) || !(panelH > 0)) return null;

  // ── Centreline ────────────────────────────────────────────────
  // The garment is mirror-symmetric, so its full bounding box gives the symmetry
  // plane; the centreline of a face is the column that lands on it. A panel's own
  // row extremes are NOT usable here — both islands wrap around the body's sides
  // by different amounts, which is what put the back's artwork ~120px off.
  const latPlane = garmentSymmetryPlaneLat();
  const L = _lateralAxis();
  const rowCentre = (ty) => {
    let best = null, bestDx = Infinity;
    for (let tx = panelL; tx <= panelR; tx += 3) {
      const w = texToWorldMesh(view, tx, ty);
      if (!w) continue;
      const dx = Math.abs(_latOf(w, L) - latPlane);
      if (dx < bestDx) { bestDx = dx; best = tx; }
    }
    return best;
  };
  const cands = [0.30, 0.45, 0.60]
    .map((f) => rowCentre(top + panelH * f))
    .filter((n) => n != null)
    .sort((a, b) => a - b);
  if (!cands.length) return null;
  const centerTx = cands[(cands.length - 1) >> 1];

  // ── Neckline on that column ───────────────────────────────────
  // Walking down the centre column, the first row with fabric is the neckline —
  // a far better anchor than the UV bbox top, which is the shoulder/sleeve seam.
  let neckTy = null;
  for (let ty = top; ty <= bottom; ty += 2) {
    if (texToWorldMesh(view, centerTx, ty)) { neckTy = ty; break; }
  }
  if (neckTy == null) return null;

  // ── Lay the platen on it ──────────────────────────────────────
  // Width comes from the panel's HORIZONTAL extent: front and back are the same
  // width in the atlas (they're the same garment width), so the printable area
  // comes out the same size in texture px on both — only the placement differs.
  const w = PLATEN_W_FRAC * panelW;
  const h = w * (PLATEN_CM.h / PLATEN_CM.w);
  let x = centerTx - w / 2;
  let y = neckTy + PLATEN_TOP_FRAC * w;

  // A model with an unexpected unwrap must not push the rect off the fabric.
  if (!(w > 0) || !(h > 0) || w > panelW || h > panelH) return null;
  x = Math.max(panelL, Math.min(panelR - w, x));
  y = Math.max(top, Math.min(bottom - h, y));

  return { x, y, w, h };
}

/** Barycentric texture→world lookup on a face's triangles (no camera involved). */
function texToWorldMesh(view, tx, ty) {
  const m = _meshTris[view];
  if (!m || !m.all.length) return null;
  const u = tx / TEX_SIZE, v = ty / TEX_SIZE;
  const BN = m.bn;
  const bi = Math.max(0, Math.min(BN - 1, (u * BN) | 0));
  const bj = Math.max(0, Math.min(BN - 1, (v * BN) | 0));
  const cand = m.buckets[bj * BN + bi] || m.all;
  for (const t of cand) {
    const v0x = t.ub - t.ua, v0y = t.vb - t.va;
    const v1x = t.uc - t.ua, v1y = t.vc - t.va;
    const den = v0x * v1y - v1x * v0y;
    if (den === 0) continue;
    const v2x = u - t.ua, v2y = v - t.va;
    const wb = (v2x * v1y - v1x * v2y) / den;
    const wc = (v0x * v2y - v2x * v0y) / den;
    const wa = 1 - wb - wc;
    if (wa >= -1e-4 && wb >= -1e-4 && wc >= -1e-4) {
      return {
        x: t.pa.x * wa + t.pb.x * wb + t.pc.x * wc,
        y: t.pa.y * wa + t.pb.y * wb + t.pc.y * wc,
        z: t.pa.z * wa + t.pb.z * wb + t.pc.z * wc,
      };
    }
  }
  return null;
}

let _projV = null; // three.js is loaded only when the preview opens
// texture px → screen (page) px, exact via the active face's mesh triangles.
function texToScreenMesh(tx, ty) {
  const m = _meshTris[designState.activeView];
  if (!m || !m.all.length || !camera || !renderer || typeof THREE === "undefined") return null;
  if (!_projV) _projV = new THREE.Vector3();
  const u = tx / TEX_SIZE, v = ty / TEX_SIZE; // textures use flipY=false → v = ty/TEX
  const BN = m.bn;
  const bi = Math.max(0, Math.min(BN - 1, (u * BN) | 0));
  const bj = Math.max(0, Math.min(BN - 1, (v * BN) | 0));
  const cand = m.buckets[bj * BN + bi];
  const test = (list) => {
    let bt = null, bwa = 0, bwb = 0, bwc = 0, bestPen = Infinity;
    for (const t of list) {
      const v0x = t.ub - t.ua, v0y = t.vb - t.va;
      const v1x = t.uc - t.ua, v1y = t.vc - t.va;
      const den = v0x * v1y - v1x * v0y;
      if (den === 0) continue;
      const v2x = u - t.ua, v2y = v - t.va;
      const wb = (v2x * v1y - v1x * v2y) / den;
      const wc = (v0x * v2y - v2x * v0y) / den;
      const wa = 1 - wb - wc;
      if (wa >= -1e-4 && wb >= -1e-4 && wc >= -1e-4) return { bt: t, bwa: wa, bwb: wb, bwc: wc, pen: 0 };
      const pen = (wa < 0 ? -wa : 0) + (wb < 0 ? -wb : 0) + (wc < 0 ? -wc : 0);
      if (pen < bestPen) { bestPen = pen; bt = t; bwa = wa; bwb = wb; bwc = wc; }
    }
    return bt ? { bt, bwa, bwb, bwc, pen: bestPen } : null;
  };
  let r = cand && cand.length ? test(cand) : null;
  if (!r || r.pen > 0.02) { const r2 = test(m.all); if (r2 && (!r || r2.pen < r.pen)) r = r2; } // fallback
  if (!r) return null;
  _projV.set(
    r.bt.pa.x * r.bwa + r.bt.pb.x * r.bwb + r.bt.pc.x * r.bwc,
    r.bt.pa.y * r.bwa + r.bt.pb.y * r.bwb + r.bt.pc.y * r.bwc,
    r.bt.pa.z * r.bwa + r.bt.pb.z * r.bwb + r.bt.pc.z * r.bwc,
  ).project(camera);
  const rect = renderer.domElement.getBoundingClientRect();
  return {
    x: rect.left + (_projV.x + 1) / 2 * rect.width,
    y: rect.top + (1 - _projV.y) / 2 * rect.height,
  };
}

// ── Print-area → screen mapping ─────────────────────────────────
// Direct, exact, camera-live projection (texToScreenMesh). Because it tracks the
// CURRENT camera, the editor overlay stays glued to the design even while the
// user orbits the shirt — no cached grid to go stale, no camera lock needed.
function texToScreenPA(tx, ty) { return texToScreenMesh(tx, ty); }

// texture px per screen px at the print-area centre, for the live camera —
// used for snap thresholds and keyboard nudge. Recomputed cheaply on demand.
function _updateEditScale() {
  const pa = printRect();
  const a = texToScreenMesh(pa.x + pa.w / 2, pa.y + pa.h / 2);
  const b = texToScreenMesh(pa.x + pa.w / 2 + 100, pa.y + pa.h / 2);
  const c = texToScreenMesh(pa.x + pa.w / 2, pa.y + pa.h / 2 + 100);
  if (!a) return;
  const sx = b ? 100 / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)) : _editScale;
  const sy = c ? 100 / Math.max(1, Math.hypot(c.x - a.x, c.y - a.y)) : _editScale;
  _editScale = (sx + sy) / 2;
}
// Convert a SCREEN-space drag delta to a TEXTURE-space delta at point (tx,ty),
// using the LOCAL forward Jacobian (∂screen/∂tex). Robust everywhere the forward
// map is accurate — unlike a global inverse, it can't pick the wrong cell where
// the warped grid folds near the garment's curved edges. Used by the move drag.
function _screenToTexDelta(tx, ty, dsx, dsy) {
  const eps = 4;
  const p = texToScreenPA(tx, ty);
  const px = texToScreenPA(tx + eps, ty), py = texToScreenPA(tx, ty + eps);
  if (!p || !px || !py) return { dtx: 0, dty: 0 };
  const Jxx = (px.x - p.x) / eps, Jyx = (px.y - p.y) / eps; // ∂screen/∂tx
  const Jxy = (py.x - p.x) / eps, Jyy = (py.y - p.y) / eps; // ∂screen/∂ty
  const det = Jxx * Jyy - Jxy * Jyx || 1e-6;
  return {
    dtx: (Jyy * dsx - Jxy * dsy) / det,
    dty: (-Jyx * dsx + Jxx * dsy) / det,
  };
}

// An element's 4 box corners (TL,TR,BR,BL) in TEXTURE space, rotated.
function _elementBoxTex(id) {
  const box = _boxes[designState.activeView] && _boxes[designState.activeView][id];
  if (!box) return null;
  const rot = box.rot || 0;
  const cs = Math.cos(rot), sn = Math.sin(rot);
  const hw = box.w / 2, hh = box.h / 2;
  const pts = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([dx, dy]) => ({
    tx: box.cx + dx * cs - dy * sn,
    ty: box.cy + dx * sn + dy * cs,
  }));
  return { cx: box.cx, cy: box.cy, rot, pts };
}

function _boxQuadPage(id) {
  const b = _elementBoxTex(id);
  if (!b) return null;
  const pts = b.pts.map((p) => texToScreenMesh(p.tx, p.ty));
  return pts.every(Boolean) ? pts : null;
}

function _pointInQuad(px, py, q) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const xi = q[i].x, yi = q[i].y, xj = q[j].x, yj = q[j].y;
    if (((yi > py) !== (yj > py)) &&
        (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-6) + xi)) inside = !inside;
  }
  return inside;
}

// Topmost OTHER element under the pointer, for click-to-select. Walks the list
// back-to-front so the element drawn on top wins, matching what the user sees.
function _otherElementAt(px, py) {
  const cur = _activeId();
  const list = elementsOf();
  for (let i = list.length - 1; i >= 0; i--) {
    const el = list[i];
    if (el.id === cur) continue;
    const q = _boxQuadPage(el.id);
    if (q && _pointInQuad(px, py, q)) return el.id;
  }
  return null;
}

// ── Overlay rendering (screen space) ────────────────────────────
function drawEditor() {
  if (!_ov || !_ovCtx) return;
  const rect = _ov.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const wantW = Math.round(rect.width * dpr), wantH = Math.round(rect.height * dpr);
  if (_ov.width !== wantW || _ov.height !== wantH) { _ov.width = wantW; _ov.height = wantH; }
  const ctx = _ovCtx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  _ui = null;
  const ready = _meshTris[designState.activeView] && _meshTris[designState.activeView].all.length;
  if (!editMode || !ready) return;
  // The overlay has no depth test, so when the user orbits to the far side the
  // active face's chrome would float over the fabric. Hide it (and its handles —
  // _ui stays null, so hit-testing goes quiet too) until the face turns back.
  if (_garmentFacing && controls) {
    const camDir = camera.position.clone().sub(controls.target).normalize();
    const sign = designState.activeView === "front" ? 1 : -1;
    if (_garmentFacing.dot(camDir) * sign < 0.06) return;
  }
  _updateEditScale();
  const toL = (p) => ({ x: p.x - rect.left, y: p.y - rect.top }); // page → canvas-local

  // Print-area guide — a STRAIGHT-edged quad between the four measured corners,
  // the same treatment the selection box gets. Tracing the border along the mesh
  // made the dashes ride every fold and wrinkle, which read as a crooked box even
  // when the placement was correct. The corners still come off the centreline
  // grid, so the quad stays centred on the garment's true printable band.
  const view = designState.activeView;
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
    const p = texXYAt(view, u, v);
    return texToScreenMesh(p[0], p[1]);
  });
  if (corners.every(Boolean)) {
    const scr = corners.map(toL);
    ctx.save();
    ctx.lineWidth = 1; ctx.setLineDash([6, 6]);
    ctx.beginPath();
    scr.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    // Dark-on-light stroke: a white dash was invisible on a white garment, which is
    // the default colour — the user could not see where the printable area ended.
    ctx.strokeStyle = "rgba(0,0,0,0.30)";
    ctx.stroke();
    ctx.restore();
  }

  // Active-element selection box + handles
  const activeId = _activeId();
  const box = activeId ? _elementBoxTex(activeId) : null;
  if (box) {
    const cornersPage = box.pts.map((p) => texToScreenMesh(p.tx, p.ty)); // TL,TR,BR,BL
    if (cornersPage.some((p) => !p)) return; // box partly off the visible mesh
    const scr = cornersPage.map(toL);
    const topMid = { x: (scr[0].x + scr[1].x) / 2, y: (scr[0].y + scr[1].y) / 2 };
    const botMid = { x: (scr[2].x + scr[3].x) / 2, y: (scr[2].y + scr[3].y) / 2 };
    let nx = topMid.x - botMid.x, ny = topMid.y - botMid.y;
    const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const rotL = { x: topMid.x + nx * ROTATE_OFFSET, y: topMid.y + ny * ROTATE_OFFSET };

    ctx.save();
    // border
    ctx.strokeStyle = "rgba(10,132,255,0.95)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(scr[0].x, scr[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(scr[i].x, scr[i].y);
    ctx.closePath(); ctx.stroke();
    // rotate stem
    ctx.beginPath(); ctx.moveTo(topMid.x, topMid.y); ctx.lineTo(rotL.x, rotL.y); ctx.stroke();
    // corner handles
    const drawSq = (p) => {
      ctx.beginPath();
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = "rgba(10,132,255,0.95)";
      ctx.lineWidth = 2;
      ctx.rect(p.x - HANDLE_R, p.y - HANDLE_R, HANDLE_R * 2, HANDLE_R * 2);
      ctx.fill(); ctx.stroke();
    };
    scr.forEach(drawSq);
    // rotate handle (circle)
    ctx.beginPath();
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "rgba(10,132,255,0.95)";
    ctx.lineWidth = 2;
    ctx.arc(rotL.x, rotL.y, HANDLE_R, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    ctx.restore();

    _ui = { corners: cornersPage, rotate: { x: rotL.x + rect.left, y: rotL.y + rect.top } };
  }

  // Center snap guides (while moving)
  if (_gesture && (_gesture.snapX || _gesture.snapY)) {
    const c = toL(texToScreenPA(...at(0.5, 0.5)));
    ctx.save();
    ctx.strokeStyle = "rgba(255,90,90,0.85)";
    ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
    if (_gesture.snapX) { ctx.beginPath(); ctx.moveTo(c.x, 0); ctx.lineTo(c.x, rect.height); ctx.stroke(); }
    if (_gesture.snapY) { ctx.beginPath(); ctx.moveTo(0, c.y); ctx.lineTo(rect.width, c.y); ctx.stroke(); }
    ctx.restore();
  }
}

// ── Hit testing (page coords) ───────────────────────────────────
function _hitTest(px, py) {
  if (!_ui) return null;
  const R = _coarsePointer() ? 24 : 16;
  if (Math.hypot(px - _ui.rotate.x, py - _ui.rotate.y) <= R) return { type: "rotate" };
  for (let i = 0; i < 4; i++) {
    const c = _ui.corners[i];
    if (Math.hypot(px - c.x, py - c.y) <= R) return { type: "scale", corner: i };
  }
  if (_pointInQuad(px, py, _ui.corners)) return { type: "move" };
  return null;
}

function _normAngle(a) { // → (-π, π]
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

// ── Pointer handlers ────────────────────────────────────────────
// Attached to #three-container in CAPTURE phase, so we see the gesture before
// OrbitControls (on the canvas below). We only take it over — disabling orbit and
// stopping propagation — when it lands on the design or a handle. Otherwise the
// event flows through to OrbitControls and the user ORBITS the shirt.
function _onEdPointerDown(e) {
  if (!EDIT_ON_3D || !editMode) return;
  if (e.pointerType === "mouse" && e.button != null && e.button !== 0) return;
  // Second finger during an active edit gesture → pinch (scale + rotate)
  if (_gesture && _pointers.size >= 1) {
    _pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (_pointers.size >= 2) { e.preventDefault(); e.stopPropagation(); _startPinch(); }
    return;
  }
  let hit = _activeId() ? _hitTest(e.clientX, e.clientY) : null;
  if (!hit) {
    const otherId = _otherElementAt(e.clientX, e.clientY);
    if (otherId) { selectElement(otherId, { redraw: false }); drawEditor(); hit = { type: "move" }; }
  }
  if (!hit) return; // empty shirt/background → let OrbitControls orbit
  // TAKE OVER this gesture: suppress orbit, capture the pointer.
  e.preventDefault(); e.stopPropagation();
  if (controls) controls.enabled = false;
  _pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { renderer.domElement.setPointerCapture(e.pointerId); } catch (_) {}
  const el = _activeDraggable();
  if (!el) return;
  const tx = elTexX(el), ty = elTexY(el);
  const center = texToScreenMesh(tx, ty) || { x: e.clientX, y: e.clientY };
  if (hit.type === "move") {
    _gesture = { type: "move", lastX: e.clientX, lastY: e.clientY, rawX: tx, rawY: ty };
  } else if (hit.type === "scale") {
    const d0 = Math.hypot(e.clientX - center.x, e.clientY - center.y);
    _gesture = { type: "scale", d0: Math.max(8, d0), startSize: el.type === "text" ? el.size : el.scalePct };
  } else if (hit.type === "rotate") {
    const a0 = Math.atan2(e.clientY - center.y, e.clientX - center.x);
    _gesture = { type: "rotate", a0, startRot: el.rotation || 0 };
  }
}

function _onEdPointerMove(e) {
  if (_pointers.has(e.pointerId)) _pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!editMode) return;
  if (_pinch) { _updatePinch(); e.preventDefault(); return; }
  if (!_gesture) { _updateHoverCursor(e); return; }
  const el = _activeDraggable();
  if (!el) return;

  if (_gesture.type === "move") {
    // Accumulate the UNSNAPPED position so centre-snap magnetism never pins the
    // element (it starts at centre-X); snap only adjusts the displayed value.
    const d = _screenToTexDelta(_gesture.rawX, _gesture.rawY, e.clientX - _gesture.lastX, e.clientY - _gesture.lastY);
    _gesture.lastX = e.clientX; _gesture.lastY = e.clientY;
    _gesture.rawX += d.dtx;
    _gesture.rawY += d.dty;
    // Clamp and snap in NORMALISED space — nx 0.5 IS the garment centreline
    // and ny 0.5 the level mid-height, by construction of the grid.
    setElTexPos(el, _gesture.rawX, _gesture.rawY);
    const u = Math.max(0, Math.min(1, el.nx));
    const v = Math.max(0, Math.min(1, el.ny));
    if (u !== el.nx || v !== el.ny) {
      const back = texXYAt(designState.activeView, u, v);
      _gesture.rawX = back[0]; _gesture.rawY = back[1];
    }
    const r = printRect();
    const thrU = (8 * _editScale) / r.w, thrV = (8 * _editScale) / r.h;
    _gesture.snapX = !e.ctrlKey && Math.abs(u - 0.5) < thrU;
    _gesture.snapY = !e.ctrlKey && Math.abs(v - 0.5) < thrV;
    el.nx = _gesture.snapX ? 0.5 : u;
    el.ny = _gesture.snapY ? 0.5 : v;
    scheduleRedraw();
  } else if (_gesture.type === "scale") {
    const center = texToScreenPA(elTexX(el), elTexY(el));
    if (!center) return;
    const ratio = Math.hypot(e.clientX - center.x, e.clientY - center.y) / _gesture.d0;
    if (el.type === "text") {
      el.size = Math.round(Math.max(24, Math.min(240, _gesture.startSize * ratio)));
      _syncSelNum(el);
    } else {
      el.scalePct = Math.round(Math.max(10, Math.min(200, _gesture.startSize * ratio)));
      _syncSelNum(el);
    }
    scheduleRedraw();
  } else if (_gesture.type === "rotate") {
    const center = texToScreenPA(elTexX(el), elTexY(el));
    if (!center) return;
    const a = Math.atan2(e.clientY - center.y, e.clientX - center.x);
    let rot = _gesture.startRot + (a - _gesture.a0);
    if (e.shiftKey) {
      const s = Math.PI / 12; rot = Math.round(rot / s) * s; // 15° steps
    } else {
      for (const s of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
        if (Math.abs(_normAngle(rot - s)) < (4 * Math.PI) / 180) { rot = s; break; }
      }
    }
    el.rotation = rot;
    scheduleRedraw();
  }
  e.preventDefault();
}

function _onEdPointerUp(e) {
  if (!_pointers.has(e.pointerId)) return; // wasn't an edit gesture (was orbiting)
  _pointers.delete(e.pointerId);
  if (_pinch && _pointers.size < 2) _pinch = null;
  if (_pointers.size === 0) {
    _gesture = null;
    if (controls && editMode) controls.enabled = true; // restore orbit after the edit
    drawEditor();
  }
  try { renderer.domElement.releasePointerCapture(e.pointerId); } catch (_) {}
}

function _updateHoverCursor(e) {
  if (!_stage) return;
  let hit = _activeId() ? _hitTest(e.clientX, e.clientY) : null;
  if (!hit && _otherElementAt(e.clientX, e.clientY)) hit = { type: "move" };
  // No design hit → leave it to OrbitControls' grab cursor (empty = orbit).
  _stage.style.cursor = !hit ? ""
    : hit.type === "rotate" ? "grab"
    : hit.type === "scale" ? "nwse-resize" : "move";
}

// ── Two-finger pinch (scale + rotate) ───────────────────────────
function _startPinch() {
  const el = _activeDraggable();
  if (!el) return;
  const pts = [..._pointers.values()];
  const d0 = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  const a0 = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
  _pinch = { d0: Math.max(8, d0), a0, startSize: el.type === "text" ? el.size : el.scalePct, startRot: el.rotation || 0 };
  _gesture = null;
}
function _updatePinch() {
  const el = _activeDraggable();
  if (!el || !_pinch) return;
  const pts = [..._pointers.values()];
  if (pts.length < 2) return;
  const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  const a = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
  const ratio = d / _pinch.d0;
  if (el.type === "text") {
    el.size = Math.round(Math.max(24, Math.min(240, _pinch.startSize * ratio)));
    _syncSelNum(el);
  } else {
    el.scalePct = Math.round(Math.max(10, Math.min(200, _pinch.startSize * ratio)));
    _syncSelNum(el);
  }
  el.rotation = _pinch.startRot + (a - _pinch.a0);
  scheduleRedraw();
}

// ── Keyboard (nudge / delete) ───────────────────────────────────
// Nudge/delete now target the flat editor, so the step is measured against the
// flat print rect in CSS px — one arrow press moves one on-screen pixel.
function _onEdKeyDown(e) {
  if (e.defaultPrevented) return;
  const ae = document.activeElement;
  if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
  // Arrows and Backspace on a picker, menu or dialog belong to that control:
  // they must never move or delete the artwork behind it.
  if (ae && ae.closest && ae.closest('[role="radiogroup"], [role="menu"], [role="dialog"], dialog')) return;
  // LOOM-299: the desktop flow adds Enter (primary CTA) and arrows in 3D.
  const d3 = _d3() || _atlD(); // PRD-218: the Atelye desktop layout keeps LOOM-299's keys
  if (d3 && e.key === "Enter" && _d3Enter(e, ae)) return;
  if (!flatMode) { if (d3) _d3Orbit(e); return; }
  const el = _flatActiveEl();
  if (!el) {
    // Nothing selected: an arrow moves nothing, and not the page either.
    if (d3 && e.key.startsWith("Arrow")) e.preventDefault();
    return;
  }
  // The desktop flow steps 1 cm of the platen; the old flow steps 1 px.
  // LOOM-310: Atelye steps 1 cm too.
  const r = d3 || _atl() ? PLATEN_CM : (_flatRect || printRect());
  const du = (e.shiftKey ? 10 : 1) / r.w;
  const dv = (e.shiftKey ? 10 : 1) / r.h;
  if (e.key === "ArrowLeft") el.nx -= du;
  else if (e.key === "ArrowRight") el.nx += du;
  else if (e.key === "ArrowUp") el.ny -= dv;
  else if (e.key === "ArrowDown") el.ny += dv;
  else if (e.key === "Delete" || e.key === "Backspace") { deleteElement(el.id); e.preventDefault(); return; }
  else return;
  el.nx = Math.max(0, Math.min(1, el.nx));
  el.ny = Math.max(0, Math.min(1, el.ny));
  e.preventDefault();
  redrawActive();
}

/** Remove an element from the active view, then select its neighbour. */
function deleteElement(id) {
  const st = designState[designState.activeView];
  const i = st.elements.findIndex((e) => e.id === id);
  if (i < 0) return;
  markUndo("delete");
  st.elements.splice(i, 1);
  delete uploadedFileData[id];
  refreshPriceLabels();
  delete _boxes[designState.activeView][id];
  const next = st.elements[Math.min(i, st.elements.length - 1)];
  st.selId = next ? next.id : null;
  syncPanelFromState();
  redrawActive();
  updateViewToggleMarkers();
  showUndoToast(CT("cfg.deleted", "Слой удалён"));
}

function _deleteActiveElement() {
  const el = _activeDraggable();
  if (el) deleteElement(el.id);
}

// ── Edit / preview (handles on/off) ─────────────────────────────
// Orbit is allowed in BOTH states; the chip only toggles handle visibility.
function _updatePreviewChip() {
  const chip = document.getElementById("btn-toggle-preview");
  if (!chip) return;
  chip.classList.toggle("active", !editMode);
  const lbl = chip.querySelector(".chip-label");
  if (lbl) lbl.textContent = editMode ? "Скрыть рамку" : "Редактор";
}

function enterEditMode() {
  if (!EDIT_ON_3D) return enterPreviewMode();
  editMode = true;
  if (controls) controls.enabled = true; // orbit stays available while editing
  if (_ov) _ov.style.display = "block";
  drawEditor();
  _updatePreviewChip();
}

function enterPreviewMode() {
  editMode = false;
  if (controls) controls.enabled = true;
  if (_ov) _ov.style.display = "none";
  if (_stage) _stage.style.cursor = "";
  drawEditor();
  _updatePreviewChip();
}

function togglePreview() {
  if (editMode) enterPreviewMode(); else enterEditMode();
}

// Editing now lives on the flat face (SECTION 9c). The chip swaps surfaces
// rather than toggling handles, and the 3D shirt stays in preview at all times.
function setDesignEditing(active) {
  designTabActive = active;
  enterPreviewMode();          // 3D never carries handles any more
  setFlatMode(true);           // owns the chip's visibility, split-aware
}

function initDesignEditor() {
  const container = document.getElementById("three-container");
  if (!container) return;
  _stage = container;
  _ov = document.createElement("canvas");
  _ov.id = "editor-canvas";
  // pointer-events:none → empty-area drags fall through to OrbitControls (orbit).
  _ov.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;z-index:10;display:none;pointer-events:none;";
  container.appendChild(_ov);
  _ovCtx = _ov.getContext("2d");
  // Capture phase on the container → we see the gesture before OrbitControls and
  // only steal it (stopPropagation) when it lands on the design/handles.
  container.addEventListener("pointerdown", _onEdPointerDown, true);
  window.addEventListener("pointermove", _onEdPointerMove);
  window.addEventListener("pointerup", _onEdPointerUp);
  window.addEventListener("pointercancel", _onEdPointerUp);
  window.addEventListener("keydown", _onEdKeyDown);
  const chip = document.getElementById("btn-toggle-preview");
  if (chip) chip.addEventListener("click", toggleFlatMode);
}

// ================================================================
// SECTION 10 — UI INITIALIZATION
// ================================================================

function initUI() {
  buildColorSwatches();
  buildFontOptions();
  bindTabNav();
  bindViewToggle();
  bindResetViewButton();
  bindColorControls();
  bindTextControls();
  bindImageControls();
  initDesignEditor();
  bindSummaryTab();
  bindSaveDesign();
  bindMobileNav();
  bindSizeSelector();
  bindPickerKeys();
  bindCenterButtons();
  bindLayerControls();
  bindFlatEditor();
  bindSurfaceToggle();
  bindCamModes();
  bindSheet();
  bindKeyboardLayout();
  bindStepNext();
  bindPhoneFlow();
  bindLab();
  bindMoreMenu();
  bindFullscreen();
  bindCart();
  bindAtelye();
  bindSizeGuide();
  bindLangChange();
  syncPanelFromState();
  // The dock replaced the Design tab, so editing is live from page load.
  setDesignEditing(true);
  trackStep("cfg_open");
}

// Expand/collapse the size guide under the size picker
function bindSizeGuide() {
  const toggle = document.getElementById("sizeGuideToggle");
  const body = document.getElementById("sizeGuideBody");
  if (!toggle || !body) return;
  toggle.addEventListener("click", () => {
    const open = body.hasAttribute("hidden");
    if (open) body.removeAttribute("hidden"); else body.setAttribute("hidden", "");
    toggle.setAttribute("aria-expanded", String(open));
  });
}

// Refresh JS-rendered strings when the language changes
function bindLangChange() {
  window.addEventListener("loom:langchange", () => {
    // Untouched text is a localized sample on the garment, not customer copy.
    // Refresh the sample for the new language while leaving its input empty.
    let refreshedPlaceholder = false;
    ["front", "back"].forEach((view) => {
      elementsOf(view).forEach((el) => {
        if (el.type !== "text" || !el.placeholder) return;
        el.content = CT("cfg.newTextDefault", "Ваш текст");
        refreshedPlaceholder = true;
      });
    });
    if (refreshedPlaceholder) {
      syncPanelFromState();
      drawTexture("front");
      drawTexture("back");
      applyActiveTexture();
    }
    // Summary tab (if visible) uses translated color/labels
    try { if (typeof updateSummaryTab === "function") updateSummaryTab(); } catch (e) {}
    try { if (typeof renderCart === "function") renderCart(); } catch (e) {}
    // JS-written labels: the CTA swaps between two keys by state, and the
    // flat editor paints its "область печати" caption into a canvas.
    try { if (typeof updateCartCta === "function") updateCartCta(); } catch (e) {}
    try { if (typeof renderFlatEditor === "function") renderFlatEditor(); } catch (e) {}
    // The garment's name is data with its own per-language columns, so it is
    // re-resolved here rather than by i18n.apply().
    try { if (currentProduct) applyProductToHeader(currentProduct); } catch (e) {}
    try { buildColorSwatches(); } catch (e) {} // colour names in the new language
  });
}

// ----------------------------------------------------------------
// Dock toolbar — add layers, the shared numeric field, layout save/load
// ----------------------------------------------------------------
function bindLayerControls() {
  const on = (id, ev, fn) => {
    const n = document.getElementById(id);
    if (n) n.addEventListener(ev, fn);
  };

  on("btn-add-text", "click", () => addTextElement());
  on("btn-add-logo", "click", () => {
    // "Загрузить дизайн" always adds a NEW layer.
    _pendingLogoIsNew = true;
    const fi = document.getElementById("logo-file-input");
    if (fi) { fi.value = ""; fi.click(); }
  });
  on("btn-remove-selected", "click", () => {
    const el = selectedElement();
    if (el) deleteElement(el.id);
  });

  // One numeric field for both layer types: font px for text, scale % for a logo.
  on("dock-sel-num", "input", (e) => {
    const el = selectedElement();
    if (!el) return;
    const v = parseInt(e.target.value, 10);
    if (!Number.isFinite(v)) return;
    if (el.type === "text") el.size = Math.max(24, Math.min(240, v));
    else { el.scalePct = Math.max(10, Math.min(200, v)); checkPrintDpi(el); }
    scheduleRedraw();
  });

  on("btn-save-layout", "click", saveLayout);
  on("btn-load-layout", "click", loadLayout);
  on("btn-reset-design", "click", resetDesign);
}

// ── Layout save / load (this browser only) ──────────────────────
// Stores the design — including logo pixels — under one localStorage key. Logos
// are data URLs, so a big upload can blow the ~5MB quota; that's caught and
// reported rather than failing silently.
const LAYOUT_KEY = "loom.configurator.layout";

function _layoutPayload() {
  const payload = {
    design: JSON.parse(_buildDesignJson()),
    files: {},
    slug: currentProduct ? currentProduct.slug : null,
    savedAt: new Date().toISOString(),
  };
  ["front", "back"].forEach((v) => elementsOf(v).forEach((el) => {
    const f = uploadedFileData[el.id];
    if (f && f.base64) payload.files[el.id] = f;
  }));
  return JSON.stringify(payload);
}

function saveLayout(silent) { // silent === true: before the Telegram trip (LOOM-362)
  try {
    localStorage.setItem(LAYOUT_KEY, _layoutPayload());
    if (silent !== true) showToast(CT("cfg.layoutSaved", "Макет сохранён"));
  } catch (e) {
    if (silent === true) return;
    const quota = e && (e.name === "QuotaExceededError" || e.code === 22);
    showToast(quota
      ? CT("cfg.layoutTooBig", "Макет слишком большой для сохранения")
      : CT("cfg.layoutSaveError", "Не удалось сохранить макет"), "error");
  }
}

async function loadLayout(silent, key) { // key: the draft's, else the saved layout
  if (_blankOnly) return;
  let payload = null;
  try { payload = JSON.parse(localStorage.getItem(key || LAYOUT_KEY) || "null"); }
  catch (e) { /* corrupt entry — treated as none */ }
  if (!payload || !payload.design) {
    showToast(CT("cfg.layoutNone", "Сохранённых макетов нет"), "error");
    return;
  }

  const d = payload.design;
  // A colour or size this garment does not have now stays as it is.
  if (d.shirtColor && colorAvailable(d.shirtColor)) selectShirtColor(d.shirtColor, null);
  if (d.size && document.querySelector(`#size-selector .size-btn[data-size="${CSS.escape(d.size)}"]`)) {
    selectedSize = d.size;
    syncPickers();
  }

  for (const view of ["front", "back"]) {
    const st = designState[view];
    st.elements = [];
    st.selId = null;
    const src = (d.v >= 2 && Array.isArray(d[view]?.elements))
      ? d[view].elements
      : _legacyViewToElements(d[view] || {});
    for (const s of src) {
      if (s.type === "text") { st.elements.push(newTextElement(s)); continue; }
      const f = payload.files && payload.files[s.id];
      if (!f || !f.base64) continue;
      const img = await new Promise((resolve) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = f.base64;
      });
      if (!img) continue;
      const el = newImageElement(Object.assign({}, s, { img, key: null }));
      st.elements.push(el);
      uploadedFileData[el.id] = f;
    }
    st.selId = st.elements.length ? st.elements[st.elements.length - 1].id : null;
  }

  ["front", "back"].flatMap(elementsOf).forEach(checkPrintDpi);
  syncPanelFromState();
  refreshPriceLabels();
  drawTexture("front");
  drawTexture("back");
  applyActiveTexture();
  redrawActive();
  if (silent !== true) showToast(CT("cfg.layoutLoaded", "Макет загружен"));
}

// ── The unfinished design (this browser only) ───────────────────
// Leaving the page keeps the prints under a key of their own, so the layout
// the customer saved by hand is never touched. The next visit offers them; it
// never puts them on by itself. A design already in the bag, one opened from
// the bag and a template still missing photos are not kept.
const DRAFT_KEY = "loom.configurator.draft";
let _draftMine = false; // the stored draft is the design on this stage
let _draftInBag = "";   // the prints last added to the bag

/** The prints alone: a new size, colour or upload key is still the same design. */
function _draftSig() {
  return JSON.stringify(["front", "back"].map((v) => _serializeView(v).elements.map((e) =>
    Object.assign({}, e, { id: 0, key: 0, bytes: (uploadedFileData[e.id] || {}).size }))));
}

function _draftDrop() {
  _draftMine = false;
  try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* private mode */ }
}

function draftSave() {
  if (_blankOnly || window.__loomEditingCartItem) return;
  if (_tpl && _tpl.id && (_tpl.pair || !tplReady())) return; // its photos live only in _tpl
  if (!_viewHasPrint("front") && !_viewHasPrint("back")) { if (_draftMine) _draftDrop(); return; }
  if (_draftSig() === _draftInBag) return;
  try {
    localStorage.setItem(DRAFT_KEY, _layoutPayload());
    _draftMine = true;
  } catch (e) { _draftDrop(); } // over the browser's ~5 MB: no older design in its place
}
window.addEventListener("pagehide", draftSave);
document.addEventListener("visibilitychange", () => { if (document.hidden) draftSave(); });

function draftHide() {
  const box = document.getElementById("cfg-draft");
  if (box) box.remove();
}

/** Ask once per visit, on an empty stage. ?draft: already said yes on another garment's page. */
function draftOffer() {
  const q = new URLSearchParams(location.search);
  if (_blankOnly || q.has("item") || q.has("tpl") || _viewHasContent("front") || _viewHasContent("back")) return;
  let d = null;
  try { d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); } catch (e) { /* none */ }
  if (!d || !d.design) return;
  const restore = async () => {
    if (d.slug && currentProduct && d.slug !== currentProduct.slug && !q.has("draft")) {
      location.href = "configurator.html?slug=" + encodeURIComponent(d.slug) + "&draft";
      return;
    }
    draftHide();
    await loadLayout(true, DRAFT_KEY);
    _draftMine = true;
    const other = designState.activeView === "front" ? "back" : "front";
    if (!_viewHasPrint(designState.activeView) && _viewHasPrint(other)) setActiveView(other);
    if (!cfmOn()) showToast(CT("cfg.draftBack", "Дизайн возвращён")); // on the phone it would cover the button
    focusBack(null, cfmOn() ? "cfm-cta" : "btn-add-to-cart");
  };
  if (q.has("draft")) {
    try { const u = new URL(location.href); u.searchParams.delete("draft"); history.replaceState(null, "", u.toString()); } catch (e) { /* cosmetic */ }
    return restore();
  }
  document.querySelector(".studio").insertAdjacentHTML("beforeend",
    `<div class="cfg-draft" id="cfg-draft" data-ov role="group" aria-labelledby="cfg-draft-t"><span id="cfg-draft-t" data-i18n="cfg.draftAsk">${CT("cfg.draftAsk", "Продолжить прошлый дизайн?")}</span>` +
      `<button type="button" data-a="yes" data-i18n="cfg.draftYes">${CT("cfg.draftYes", "Вернуть")}</button>` +
      `<button type="button" data-a="no" data-i18n="cfg.draftNo">${CT("cfg.draftNo", "Удалить")}</button></div>`);
  document.getElementById("cfg-draft").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.a === "yes") return restore();
    _draftDrop();
    draftHide();
  });
  _modalSync(); // under the hub, if it is open
}

// ── Dialogs: what is behind one takes no focus and no taps ──────
// The last dialog opened is on top; everything beside it up to <body> is inert.
const _modals = [];
let _modalInert = [];
function _modalSync() {
  _modalInert.forEach((e) => { e.inert = false; });
  _modalInert = [];
  for (let n = _modals[_modals.length - 1]; n && n.parentElement && n !== document.body; n = n.parentElement) {
    for (const e of n.parentElement.children) {
      if (e === n || e.inert || e.matches("script, style, .lt")) continue; // .lt: the toasts
      e.inert = true;
      _modalInert.push(e);
    }
  }
}
function modalSet(box, on) {
  const i = _modals.indexOf(box);
  if (i >= 0) _modals.splice(i, 1);
  if (on) _modals.push(box);
  _modalSync();
}
/** Focus goes back to the control that opened the dialog, or to `id` when that one is gone. */
function focusBack(el, id) {
  const ok = (e) => e && e !== document.body && e.isConnected && e.getClientRects().length && !e.closest("[inert]");
  const t = ok(el) ? el : document.getElementById(id);
  if (ok(t)) t.focus({ preventScroll: true });
}

/**
 * Where to drop a new element: just under whatever is already on this side, using
 * the real drawn heights so a second layer never lands on top of the first.
 * `ownH` is the newcomer's own normalised height.
 */
function _stackNy(view, ownH) {
  const gap = 0.02;
  return Math.min(0.94 - ownH / 2, _stackTopNy(view) + gap + ownH / 2);
}

/** Bottom edge (normalised) of the lowest element already on this side. */
function _stackTopNy(view) {
  const r = printRect(view);
  const boxes = _boxes[view] || {};
  let lowest = 0;
  elementsOf(view).forEach((el) => {
    const b = boxes[el.id];
    const h = b ? b.h / r.h : 0.18;
    lowest = Math.max(lowest, el.ny + h / 2);
  });
  return lowest;
}

function addTextElement() {
  if (_blankOnly) return;
  loadFontCss(); // the font list is the next tap
  const st = designState[designState.activeView];
  const proto = newTextElement({
    content: CT("cfg.newTextDefault", "Ваш текст"),
    // The default shows on the shirt but not in the field, which stays empty
    // under its placeholder: the first keystroke replaces the default instead
    // of mixing into it. Placeholder text is omitted by _serializeView().
    placeholder: true,
    // Black-on-black is invisible; start new text with a colour that reads on
    // the current garment. The user can still pick anything afterwards.
    color: _flatDarkGarment() ? "#FFFFFF" : "#000000",
  });
  // Text box height is size × 1.25, expressed against REF_RECT (see elTexSize).
  const ownH = (proto.size * 1.25) / REF_RECT.h;
  const el = Object.assign(proto, {
    ny: st.elements.length ? _stackNy(designState.activeView, ownH) : 0.32,
  });
  st.elements.push(el);
  st.selId = el.id;
  p3NeedDesign(false);
  syncPanelFromState();
  redrawActive();
  updateViewToggleMarkers();
  trackStep("cfg_design_add");
  if (_atl()) { atlTextOpen(); return el; } // LOOM-313: the text bar on the keyboard
  const ti = document.getElementById("text-content-input");
  if (ti) ti.focus();
  return el;
}

const _ICON_TEXT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>';
const _ICON_IMG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>';

// ================================================================
// SECTION 9c — FLAT FACE EDITOR (the primary editing surface)
// ----------------------------------------------------------------
// One face at a time, at full size, over flat garment art. This is where the
// user actually designs; the 3D shirt is a preview they can flip to.
//
// Why flat and not the 3D mesh: this canvas maps 1:1 onto the print rect, so a
// drag is a straight nx/ny change — no mesh projection, no unwrap warp, and
// what you see is literally what the print master bakes. The 3D editing path
// (SECTION 9b) is kept in the file but switched off by EDIT_ON_3D; two
// draggable surfaces for one design is what made this confusing to begin with.

/** Master switch for the legacy 3D drag/scale/rotate path. Kept for reference. */
const EDIT_ON_3D = false;

// Flat garment art per face, plus where the printable area sits ON that art,
// expressed as fractions of the drawn garment box.
//
// `back` has no art yet — the source PNG only ships a front view — so the back
// face falls back to the schematic outline below. Drop a back PNG in here and
// it starts using it; nothing else needs to change.
// This is the T-shirt art; a product's config.flat_art replaces src and
// srcSmall per face, and print when it carries one (applyFlatArt).
const FLAT_ART = {
  front: {
    src: "configuratorprodutcs/tshirt_flat_white_1200.png",
    srcSmall: "configuratorprodutcs/tshirt_flat_white_600.png",
    aspect: 1, // source is square
    // Measured against the art: torso x 0.278–0.723, collar ≈0.26, hem 0.863.
    // A 30 cm print on the ~50 cm torso → w ≈ 0.267 of the image, from just
    // below the collar. `h` is nominal: the drawn rect's height is derived at
    // render time from the REAL texture print rect so both spaces agree.
    print: { x: 0.3665, y: 0.285, w: 0.267, h: 0.322 },
  },
  // No back photograph exists, so the back is DERIVED from the front art: same
  // silhouette, sleeves and shading, with the front collar painted out and a
  // shallow back neckline drawn in. Measured from the source: the collar's ink
  // is confined to x 0.300–0.698 / y ≤ 0.255 and the torso under it is pure
  // #FFFFFF, so the patch is seamless. Replace with real back art when you have
  // it — drop `deriveBack` and point src/srcSmall at the new file.
  back: {
    src: "configuratorprodutcs/tshirt_flat_white_1200.png",
    srcSmall: "configuratorprodutcs/tshirt_flat_white_600.png",
    aspect: 1,
    print: { x: 0.3665, y: 0.285, w: 0.267, h: 0.322 },
    deriveBack: {
      // band to flatten (source-atop keeps it inside the garment silhouette)
      patch: { x: 0.28, y: 0.09, w: 0.44, h: 0.18 },
      // The front art's silhouette bulges upward where the collar sits (top
      // edge y 0.140 at centre vs 0.156 at x 0.39). A back has no such bulge,
      // so that hump is cut away and replaced by a shallow neckline curve:
      // endpoints on the shoulder line, quadratic control pulling it down.
      neck: { x1: 0.39, x2: 0.61, y: 0.156, cy: 0.202, seam: 0.015 },
    },
  },
};

// Schematic fallback: the same silhouette the dock used to draw, as a path in a
// 100×118 viewBox, so a face with no photographic art still reads as a garment.
const FLAT_OUTLINE = {
  aspect: 100 / 118,
  body: "M31 8 L18 14 L8 27 L18 36 L24 31 L24 110 L76 110 L76 31 L82 36 L92 27 L82 14 L69 8 C67 13 33 13 31 8 Z",
  neck: "M31 8 C33 13 67 13 69 8",
  // Sized so a design occupies the same share of the garment as on the front
  // art (whose print band is 0.267 of the full box; this box is 0.74-shrunk).
  print: { x: 0.32, y: 0.265, w: 0.36, h: 0.4 },
};

const FLAT_HANDLE_R = 7;        // drawn handle half-size (CSS px)
const FLAT_ROTATE_OFFSET = 34;  // rotate handle distance above the box (CSS px)
// Selection colour: the page's --select token, read on the first draw and
// again on a theme switch (loom:themechange, bound in bindFlatEditor).
let _flatSelect = "";

let _flatCv = null, _flatCtx = null;
let _flatBox = null;    // garment box in CSS px
let _flatRect = null;   // print rect in CSS px — the space elements live in
let _flatUI = null;     // { corners:[4], rotate:{x,y} } in CSS px, for hit testing
let _flatBoxes = {};    // element id → drawn box, this face, this render
let _flatGesture = null;
let _flatPinch = null;
const _flatPointers = new Map();
// The default view is the whole garment, so the 2D shows the design at the
// size the 3D does. The zoom button (#btn-flat-zoom, step 1 only) scales the
// garment up around the print rect instead (_flatZoomBox). Selecting a layer
// never changes the view: an auto-zoom made every design look ~2.8x bigger in
// 2D than on the 3D garment, and jumped under the finger mid-drag.
let _flatZoomOn = false;
// Keyed by SRC, not by face: front and back share one file (the back is derived
// from it), so this keeps it to a single fetch and a single decode.
const _flatImgCache = {};

// ── Garment art ─────────────────────────────────────────────────

// A ?slug (or a bag item) product brings its own art (applyFlatArt). Until it
// has loaded, the built-in T-shirt art is not fetched, so it never flashes on
// another garment's page. Released once loadProductFromSlug settles.
// With neither, the page opens on the tee's own photo (see SECTION 4).
let _flatArtHold = true;

/** The loaded art for a face, or null if there is none / it failed / it is held. */
function _flatArtImg(face) {
  const def = FLAT_ART[face];
  if (!def || _flatArtHold) return null;
  // The editor is never wider than ~600 CSS px, so the 1200 asset covers retina
  // and the 600 covers everything else. The 4713px original is never shipped.
  const hi = (window.devicePixelRatio || 1) > 1.5;
  const src = (hi ? def.src : def.srcSmall) || def.src;
  if (!(src in _flatImgCache)) {
    const img = new Image();
    img.decoding = "async";
    _flatImgCache[src] = img;
    img.onload = () => renderFlatEditor();
    img.onerror = () => { _flatImgCache[src] = null; renderFlatEditor(); };
    img.src = src;
  }
  return _flatImgCache[src];
}

/**
 * The garment's drawn box: aspect-correct, centred, contained in the canvas.
 * tight: the phone editor's art-outline fit; the order mockup keeps the plain fit.
 */
function _flatGarmentBox(face, W, H, tight) {
  const img = _flatArtImg(face);
  // Art still coming: lay out for the art but draw no garment, rather than the
  // T-shirt outline, which is only for art that failed.
  const pending = _flatArtHold || !!(img && !img.complete);
  const usingArt = pending || !!(img && img.naturalWidth);
  const aspect = usingArt ? FLAT_ART[face].aspect : FLAT_OUTLINE.aspect;
  // Phones: the art's transparent margin left the print rect ~62 px wide, so
  // the garment's own outline (the art's alpha bbox) fills the canvas instead,
  // below the 2D/3D pill so the pill never covers the collar.
  const bb = tight && usingArt && !pending && _isSheetLayout() ? _flatArtBBox(img) : null;
  if (bb) {
    const top = _flatPillOver() + 6, Hf = H - top;
    const w = Math.min(W / bb.w, (Hf * aspect) / bb.h), h = w / aspect;
    return { x: W / 2 - (bb.x + bb.w / 2) * w, y: top + Hf / 2 - (bb.y + bb.h / 2) * h, w, h, usingArt, pending };
  }
  let w = W, h = W / aspect;
  if (h > H) { h = H; w = H * aspect; }
  if (!usingArt) {
    // The photographic art carries transparent margins (the garment fills ~72%
    // of its box); the outline path fills its box edge to edge. Shrink it so
    // switching to a face without art doesn't make the garment jump in size.
    w *= 0.74; h *= 0.74;
  }
  return { x: (W - w) / 2, y: (H - h) / 2, w, h, usingArt, pending };
}

/** How far the 2D/3D pill, floating over the canvas top on phones, reaches into the canvas (CSS px). */
function _flatPillOver() {
  const pill = document.querySelector(".surface-toggle");
  return pill && _flatCv ? Math.max(0, pill.getBoundingClientRect().bottom - _flatCv.getBoundingClientRect().top) : 0;
}

/** The art's opaque area as fractions of the image, or null (not loaded, or unreadable). */
function _flatArtBBox(img) {
  if (!img || !img.naturalWidth) return null;
  if ("_bb" in img) return img._bb;
  img._bb = null;
  try {
    const n = 128, cv = document.createElement("canvas");
    cv.width = cv.height = n;
    const c = cv.getContext("2d");
    c.drawImage(img, 0, 0, n, n);
    const a = c.getImageData(0, 0, n, n).data;
    let x0 = n, y0 = n, x1 = -1, y1 = -1;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (a[(y * n + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    if (x1 >= x0) img._bb = { x: x0 / n, y: y0 / n, w: (x1 + 1 - x0) / n, h: (y1 + 1 - y0) / n };
  } catch (_) { /* cross-origin art without CORS: keep the plain fit */ }
  return img._bb;
}

/**
 * Scale and shift the garment box so the whole print rect fills the canvas,
 * with room for the label and the handles around it.
 */
function _flatZoomBox(face, box, W, H) {
  const pf = box.usingArt ? FLAT_ART[face].print : FLAT_OUTLINE.print;
  const pr = printRect(face);
  // Same aspect renderFlatEditor forces on the rect.
  const aspect = pr && pr.w && pr.h ? pr.w / pr.h : (pf.w * box.w) / (pf.h * box.h);
  // Corner handles at the sides; the label and the rotate handle above, clear
  // of the 2D/3D pill, which floats over the canvas top on phones.
  const mx = 24, mTop = _flatPillOver() + FLAT_ROTATE_OFFSET + 14, mBot = 24;
  const rw = Math.min(W - 2 * mx, (H - mTop - mBot) * aspect);
  const ry = (H - rw / aspect + mTop - mBot) / 2;
  const s = rw / (pf.w * box.w);
  box.w *= s; box.h *= s;
  box.x = (W - rw) / 2 - pf.x * box.w;
  box.y = ry - pf.y * box.h;
}

// Tinting a 1200px image every pointermove is far too slow, so the coloured
// garment is composited once into an offscreen canvas and reused until the
// face, size or colour actually changes.
const _flatTint = { key: null, cv: null };

function _flatGarmentLayer(face, box, color) {
  const w = Math.max(1, Math.round(box.w)), h = Math.max(1, Math.round(box.h));
  const key = face + "|" + w + "x" + h + "|" + color;
  if (_flatTint.key === key && _flatTint.cv) return _flatTint.cv;

  const cv = document.createElement("canvas");
  // Capped at 2048 px: a zoomed box runs to thousands of px, and past that the
  // store only costs memory and fill time (the art itself is 1200 px).
  const dpr = Math.min(window.devicePixelRatio || 1, 2, 2048 / Math.max(w, h));
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);

  const img = _flatArtImg(face);
  if (box.usingArt) {
    c.drawImage(img, 0, 0, w, h);

    // Turn the front art into a back view before tinting, so the colour
    // multiply lands on the finished garment rather than half of one.
    const der = FLAT_ART[face] && FLAT_ART[face].deriveBack;
    if (der) {
      const n = der.neck;
      // 1. Flatten the front collar. source-atop paints only where the garment
      //    already is, so it can never spill into the transparent background.
      c.globalCompositeOperation = "source-atop";
      c.fillStyle = "#FFFFFF";
      c.fillRect(der.patch.x * w, der.patch.y * h, der.patch.w * w, der.patch.h * h);

      // 2. Cut the collar hump out of the silhouette, leaving a back neckline.
      c.globalCompositeOperation = "destination-out";
      c.beginPath();
      c.moveTo(n.x1 * w, 0);
      c.lineTo(n.x2 * w, 0);
      c.lineTo(n.x2 * w, n.y * h);
      c.quadraticCurveTo(0.5 * w, n.cy * h, n.x1 * w, n.y * h);
      c.closePath();
      c.fill();

      // 3. Neckband seam, tucked just under the new edge.
      c.globalCompositeOperation = "source-atop";
      c.beginPath();
      c.moveTo(n.x1 * w, (n.y + n.seam) * h);
      c.quadraticCurveTo(0.5 * w, (n.cy + n.seam) * h, n.x2 * w, (n.y + n.seam) * h);
      c.strokeStyle = "rgba(0,0,0,0.16)";
      c.lineWidth = Math.max(1, w * 0.004);
      c.stroke();
      c.globalCompositeOperation = "source-over";
    }

    // The art is white with soft shading, so multiply gives a coloured garment
    // that keeps its folds; destination-in then restores the cut-out alpha.
    // Both are safe here because this offscreen canvas holds nothing else.
    if (String(color).toUpperCase() !== "#FFFFFF") {
      c.globalCompositeOperation = "multiply";
      // Dark colours (LOOM-358): deepen the folds, then tint to a lifted
      // colour instead of #000, which would erase them. See DARK_FABRIC.
      const dark = darkAmount(color);
      let fill = color;
      if (dark && dark.k > 0) {
        c.globalAlpha = dark.k;
        for (let i = 0; i < DARK_FABRIC.flatContrast; i++) c.drawImage(cv, 0, 0, w, h); // squares the shading
        c.globalAlpha = 1;
        fill = "rgb(" + dark.rgb.map((v) => Math.round(v + dark.k * (Math.max(v, DARK_FABRIC.flatLift) - v))).join(",") + ")";
      }
      c.fillStyle = fill;
      c.fillRect(0, 0, w, h);
      c.globalCompositeOperation = "destination-in";
      c.drawImage(img, 0, 0, w, h);
      c.globalCompositeOperation = "source-over";
    }
  } else {
    const s = w / 100; // outline viewBox is 100 wide
    c.save();
    c.scale(s, s);
    c.fillStyle = color;
    c.strokeStyle = "rgba(0,0,0,0.22)";
    c.lineWidth = 1.6 / s;
    const body = new Path2D(FLAT_OUTLINE.body);
    c.fill(body); c.stroke(body);
    c.stroke(new Path2D(FLAT_OUTLINE.neck));
    c.restore();
  }

  _flatTint.key = key; _flatTint.cv = cv;
  return cv;
}

// ── Render ──────────────────────────────────────────────────────

/** Repaint the active face: garment, print rect, elements, selection chrome. */
function renderFlatEditor() {
  const cv = _flatCv || (_flatCv = document.getElementById("flat-canvas"));
  if (!cv) return;
  // Measure the CANVAS, not its parent. The parent's clientWidth/Height are
  // padding-box values, but the canvas is laid out in the content box, so
  // using the parent's numbers drew a surface wider and taller than the space
  // it actually occupies — and the garment, centred in that oversized surface,
  // sat off-centre by half the padding. CSS sizes the element (width/height
  // 100%); we only size the backing store, which does not affect layout.
  const cvRect = cv.getBoundingClientRect();
  if (!cvRect.width || !cvRect.height) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.round(cvRect.width), H = Math.round(cvRect.height);
  if (cv.width !== W * dpr || cv.height !== H * dpr) {
    cv.width = W * dpr; cv.height = H * dpr;
  }
  const ctx = _flatCtx || (_flatCtx = cv.getContext("2d"));
  if (!_flatSelect) _flatSelect = getComputedStyle(document.documentElement).getPropertyValue("--select").trim() || "#d6382d";
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const face = designState.activeView;
  _flatArtImg(face); // kicks off the load on first use; repaints on arrival

  const box = _flatGarmentBox(face, W, H, true);
  // Only the zoom button zooms, and only in step 1: steps 2 and 3 show the
  // whole shirt, because picking a colour needs it. LOOM-296: the phone's
  // step 3 zooms too, from its "Ko'proq" sheet.
  const zoomed = _flatZoomOn && (currentStep === "design" || (currentStep === "order" && _flow3()) || _atlD());
  if (zoomed) _flatZoomBox(face, box, W, H);
  _flatSyncZoomBtn();
  _flatBox = box;

  // Ground the garment the same way the 3D does. Without a shadow a white
  // shirt on the light studio sweep is a white shape on a near-white field —
  // it reads as a gap in the page rather than as a product. Not when zoomed:
  // the garment fills the view, and blurring a box that size is slow on a
  // mid-range phone.
  if (!box.pending) {
    ctx.save();
    if (!zoomed) {
      ctx.shadowColor = "rgba(19, 19, 17, 0.22)";
      ctx.shadowBlur = Math.max(18, box.w * 0.09);
      ctx.shadowOffsetX = Math.max(6, box.w * 0.022);
      ctx.shadowOffsetY = Math.max(8, box.w * 0.030);
    }
    ctx.drawImage(_flatGarmentLayer(face, box, designState.shirtColor), box.x, box.y, box.w, box.h);
    ctx.restore();
  }

  const rect = _flatPrintRectIn(face, box);
  _flatRect = rect;

  // Print boundary — dashed, always visible, so the printable band is a fact
  // the user can see rather than something they discover by getting clamped.
  ctx.save();
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = _flatDarkGarment() ? "rgba(255,255,255,0.42)" : "rgba(0,0,0,0.30)";
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  ctx.restore();

  // Elements, bottom-of-list first — same call the garment bake uses. Clipped
  // to the print rect, as the print file is: what is outside is not printed.
  _flatBoxes = {};
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  elementsOf(face).forEach((el) => {
    const b = drawElementIn(ctx, el, rect, false);
    if (b) _flatBoxes[el.id] = b;
  });
  ctx.restore();

  _flatDrawLabel(ctx, rect);
  _flatUI = null;
  const active = _flatActiveId();
  const cm = active && _flatBoxes[active] ? _flatCmText(_flatBoxes[active], rect) : "";
  const cmOut = document.getElementById("dock-sel-cm");
  if (cmOut) cmOut.textContent = cm;
  // Step 3 copies this canvas when the 3D preview has not been opened. Keep
  // the selection in state, but leave its editing chrome out of that picture.
  if (cm && _atl()) {
    // LOOM-310: the outline only; the corner buttons and the tag are DOM.
    // Nothing while a sheet is open.
    if (!document.documentElement.classList.contains("atl-sheet")) _atlDrawOutline(ctx, _flatBoxes[active]);
  } else if (cm && currentStep !== "order") {
    _flatDrawChrome(ctx, _flatBoxes[active]);
    // The size badge belongs to the editing step only.
    if (currentStep === "design") _flatDrawCm(ctx, _flatBoxes[active], cm, W, H);
  }
  if (_flatGesture && (_flatGesture.snapX || _flatGesture.snapY)) _flatDrawSnap(ctx, rect);

  _flatSyncEmptyState();
  updateViewToggleMarkers();
  atlSyncSel();
}

/** The print rect inside a drawn garment box, in the same px as the box. */
function _flatPrintRectIn(face, box) {
  const pf = box.usingArt ? FLAT_ART[face].print : FLAT_OUTLINE.print;
  const rect = {
    x: box.x + pf.x * box.w, y: box.y + pf.y * box.h,
    w: pf.w * box.w, h: pf.h * box.h,
  };
  // WYSIWYG contract: text sizes against rect.h, images against rect.w, and the
  // bake does the same against the texture print rect — so this rect must keep
  // that rect's aspect or the two surfaces quietly disagree about proportions.
  const pr = printRect(face);
  if (pr && pr.w && pr.h) rect.h = rect.w / (pr.w / pr.h);
  return rect;
}

/**
 * A mockup of one face drawn from the flat editor's garment art and painter,
 * for orders placed without the 3D preview. Same picture the customer edited,
 * minus the print boundary and selection chrome. Returns a JPEG data URL.
 */
const FLAT_MOCKUP_PX = 900;
const MOCKUP_GROUND = "#F2F0EB"; // JPEG has no alpha; a white garment needs a ground
async function _renderFlatMockup(face) {
  const img = _flatArtImg(face);
  if (img && !img.complete) {
    await new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
      setTimeout(resolve, 4000); // no art in time: the design alone, as in the editor
    });
  }
  const S = FLAT_MOCKUP_PX;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d");
  ctx.fillStyle = MOCKUP_GROUND;
  ctx.fillRect(0, 0, S, S);
  const box = _flatGarmentBox(face, S, S);
  if (!box.pending) {
    ctx.save();
    ctx.shadowColor = "rgba(19, 19, 17, 0.22)";
    ctx.shadowBlur = box.w * 0.09;
    ctx.shadowOffsetX = box.w * 0.022;
    ctx.shadowOffsetY = box.w * 0.030;
    ctx.drawImage(_flatGarmentLayer(face, box, designState.shirtColor), box.x, box.y, box.w, box.h);
    ctx.restore();
  }
  const rect = _flatPrintRectIn(face, box);
  elementsOf(face).forEach((el) => drawElementIn(ctx, el, rect, false));
  return c.toDataURL("image/jpeg", 0.85);
}

function _flatDarkGarment() {
  const h = String(designState.shirtColor || DEFAULT_SHIRT_COLOR).replace("#", "");
  if (h.length !== 6) return false;
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) < 140;
}

function _flatDrawLabel(ctx, rect) {
  ctx.save();
  // canvas font strings cannot resolve CSS variables — use a concrete stack
  ctx.font = '500 12px system-ui, -apple-system, sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillStyle = _flatDarkGarment() ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0.62)";
  const size = `${PLATEN_CM.w} × ${PLATEN_CM.h} ${CT("cfg.cm", "см")}`;
  ctx.fillText(CT("cfg.printArea", "область печати") + " · " + size, rect.x + rect.w / 2, rect.y - 5);
  ctx.restore();
}

/**
 * The printed size of a drawn element, "W × H cm": its share of the rect times
 * the platen. The part outside the rect is not printed, so it is cut off.
 * ponytail: clips the unrotated box only; a rotated element shows its full size.
 */
function _flatCmText(b, rect) {
  const s = _flatCmSize(b, rect);
  return `${s[0]} × ${s[1]} ${CT("cfg.cm", "см")}`;
}

/** [width, height] in whole cm, as _flatCmText prints them. */
function _flatCmSize(b, rect) {
  let w = b.w, h = b.h;
  if (!b.rot) {
    w = Math.min(b.cx + b.w / 2, rect.x + rect.w) - Math.max(b.cx - b.w / 2, rect.x);
    h = Math.min(b.cy + b.h / 2, rect.y + rect.h) - Math.max(b.cy - b.h / 2, rect.y);
  }
  const cm = (v, px, platen) => Math.max(0, Math.round((v / px) * platen));
  return [cm(w, rect.w, PLATEN_CM.w), cm(h, rect.h, PLATEN_CM.h)];
}

/** The size tag under the selection box, kept inside the canvas. */
function _flatDrawCm(ctx, b, text, W, H) {
  const c = _flatCorners(b);
  const y = Math.max(...c.map((p) => p.y)) + FLAT_HANDLE_R + 6;
  ctx.save();
  ctx.font = '600 11px system-ui, -apple-system, sans-serif';
  const tw = ctx.measureText(text).width + 12, th = 18;
  const x = Math.min(W - tw - 2, Math.max(2, b.cx - tw / 2));
  const ty = Math.min(H - th - 2, y);
  ctx.fillStyle = _flatSelect;
  ctx.fillRect(x, ty, tw, th);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + tw / 2, ty + th / 2 + 0.5);
  ctx.restore();
}

/** The zoom button: step 1 of the 2D only; pressed while zoomed. */
function _flatSyncZoomBtn() {
  const b = document.getElementById("btn-flat-zoom");
  if (!b) return;
  b.hidden = !flatMode || currentStep !== "design";
  b.classList.toggle("active", _flatZoomOn);
  b.setAttribute("aria-pressed", String(_flatZoomOn));
}

/** The element the handles belong to, or null. */
function _flatActiveId() {
  const st = designState[designState.activeView];
  const drawable = (e) => (e.type === "text" ? !!e.content : !!e.img);
  const sel = st.elements.find((e) => e.id === st.selId);
  if (sel && drawable(sel)) return sel.id;
  return null;
}

function _flatActiveEl() {
  const id = _flatActiveId();
  return id ? elementById(id, designState.activeView) : null;
}

/** Box corners (TL,TR,BR,BL) in CSS px, rotated. */
function _flatCorners(b, pad, min) {
  const rot = b.rot || 0, cs = Math.cos(rot), sn = Math.sin(rot);
  if (pad == null) pad = 4;
  const hw = Math.max(b.w / 2 + pad, min || 0), hh = Math.max(b.h / 2 + pad, min || 0);
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([dx, dy]) => ({
    x: b.cx + dx * cs - dy * sn,
    y: b.cy + dx * sn + dy * cs,
  }));
}

/** Selection box + 4 scale corners + rotate handle — same language as the 3D overlay. */
function _flatDrawChrome(ctx, b) {
  const c = _flatCorners(b);
  const topMid = { x: (c[0].x + c[1].x) / 2, y: (c[0].y + c[1].y) / 2 };
  const botMid = { x: (c[2].x + c[3].x) / 2, y: (c[2].y + c[3].y) / 2 };
  let nx = topMid.x - botMid.x, ny = topMid.y - botMid.y;
  const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
  const rotL = { x: topMid.x + nx * FLAT_ROTATE_OFFSET, y: topMid.y + ny * FLAT_ROTATE_OFFSET };

  ctx.save();
  ctx.strokeStyle = _flatSelect;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(c[0].x, c[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(c[i].x, c[i].y);
  ctx.closePath(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(topMid.x, topMid.y); ctx.lineTo(rotL.x, rotL.y); ctx.stroke();

  ctx.fillStyle = "#fff";
  c.forEach((p) => {
    ctx.beginPath();
    ctx.rect(p.x - FLAT_HANDLE_R, p.y - FLAT_HANDLE_R, FLAT_HANDLE_R * 2, FLAT_HANDLE_R * 2);
    ctx.fill(); ctx.stroke();
  });
  ctx.beginPath();
  ctx.arc(rotL.x, rotL.y, FLAT_HANDLE_R, 0, Math.PI * 2);
  ctx.fill(); ctx.stroke();
  ctx.restore();

  _flatUI = { corners: c, rotate: rotL };
}

function _flatDrawSnap(ctx, rect) {
  ctx.save();
  ctx.strokeStyle = "rgba(255,90,90,0.85)";
  ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
  if (_flatGesture.snapX) {
    const x = rect.x + rect.w / 2;
    ctx.beginPath(); ctx.moveTo(x, rect.y); ctx.lineTo(x, rect.y + rect.h); ctx.stroke();
  }
  if (_flatGesture.snapY) {
    const y = rect.y + rect.h / 2;
    ctx.beginPath(); ctx.moveTo(rect.x, y); ctx.lineTo(rect.x + rect.w, y); ctx.stroke();
  }
  ctx.restore();
}

// ── Hit testing ─────────────────────────────────────────────────

function _flatPointInQuad(px, py, q) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const xi = q[i].x, yi = q[i].y, xj = q[j].x, yj = q[j].y;
    if (((yi > py) !== (yj > py)) &&
        (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-6) + xi)) inside = !inside;
  }
  return inside;
}

/** Canvas-local coords for a pointer event. */
function _flatLocal(e) {
  const r = _flatCv.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function _flatHitTest(x, y) {
  if (!_flatUI) return null;
  const R = _coarsePointer() ? 24 : 16;
  // LOOM-310: no canvas handles in Atelye (rotate is null), the box only moves.
  if (_flatUI.rotate && Math.hypot(x - _flatUI.rotate.x, y - _flatUI.rotate.y) <= R) return { type: "rotate" };
  for (let i = 0; _flatUI.rotate && !_flatUI.noScale && i < 4; i++) {
    const c = _flatUI.corners[i];
    if (Math.hypot(x - c.x, y - c.y) <= R) return { type: "scale", corner: i };
  }
  if (_flatPointInQuad(x, y, _flatUI.corners)) return { type: "move" };
  return null;
}

/** Topmost OTHER element under the pointer, for click-to-select. */
function _flatElementAt(x, y) {
  const cur = _flatActiveId();
  const list = elementsOf(designState.activeView);
  for (let i = list.length - 1; i >= 0; i--) {
    const el = list[i];
    if (el.id === cur) continue;
    const b = _flatBoxes[el.id];
    if (b && _flatPointInQuad(x, y, _flatCorners(b))) return el.id;
  }
  return null;
}

// ── Gestures ────────────────────────────────────────────────────

function _flatOnPointerDown(e) {
  if (!_flatCv) return;
  if (e.pointerType === "mouse" && e.button != null && e.button !== 0) return;

  // Second finger on an active gesture → pinch (scale + rotate).
  if (_flatGesture && _flatPointers.size >= 1) {
    _flatPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (_flatPointers.size >= 2) { e.preventDefault(); _flatStartPinch(); }
    return;
  }

  const p = _flatLocal(e);
  let hit = _flatActiveId() ? _flatHitTest(p.x, p.y) : null;
  if (!hit) {
    const other = _flatElementAt(p.x, p.y);
    if (other) { selectElement(other, { redraw: false }); renderFlatEditor(); hit = { type: "move" }; }
  }
  if (!hit && !_flatActiveId()) {
    // Empty garment → drop the selection, the way every canvas editor does.
    // Any selection, drawn or not: an emptied text layer is still selected.
    if (selectedElement()) { selectElement(null); renderFlatEditor(); }
    return;
  }
  // Off the element this may be the first finger of a pinch, so the deselect
  // waits for pointerup (_flatOnPointerUp).
  if (!hit) hit = { type: "pending" };

  e.preventDefault();
  _flatPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { _flatCv.setPointerCapture(e.pointerId); } catch (_) {}

  const el = _flatActiveEl();
  if (!el) return;
  const b = _flatBoxes[el.id];
  const center = b ? { x: b.cx, y: b.cy } : p;

  if (hit.type === "pending") {
    _flatGesture = hit;
  } else if (hit.type === "move") {
    _flatGesture = { type: "move", lastX: p.x, lastY: p.y, rawNx: el.nx, rawNy: el.ny };
  } else if (hit.type === "scale") {
    const d0 = Math.hypot(p.x - center.x, p.y - center.y);
    _flatGesture = { type: "scale", d0: Math.max(8, d0), startSize: el.type === "text" ? el.size : el.scalePct };
  } else {
    const a0 = Math.atan2(p.y - center.y, p.x - center.x);
    _flatGesture = { type: "rotate", a0, startRot: el.rotation || 0 };
  }
}

function _flatOnPointerMove(e) {
  if (!_flatCv) return;
  if (_flatPointers.has(e.pointerId)) _flatPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (_flatPinch) { _flatUpdatePinch(); e.preventDefault(); return; }
  if (!_flatGesture) { _flatHoverCursor(e); return; }
  if (_flatGesture.type === "pending") return;

  const el = _flatActiveEl();
  if (!el || !_flatRect) return;
  const p = _flatLocal(e);
  const r = _flatRect;

  if (_flatGesture.type === "move") {
    // On a flat, unwarped canvas a screen delta IS a normalised delta.
    // Accumulate before snapping: repeated 1px moves must eventually escape
    // the magnet, rather than starting again from the displayed centre.
    _flatGesture.rawNx = Math.max(0, Math.min(1, _flatGesture.rawNx + (p.x - _flatGesture.lastX) / r.w));
    _flatGesture.rawNy = Math.max(0, Math.min(1, _flatGesture.rawNy + (p.y - _flatGesture.lastY) / r.h));
    _flatGesture.lastX = p.x; _flatGesture.lastY = p.y;
    const u = _flatGesture.rawNx;
    const v = _flatGesture.rawNy;
    const thr = 8;
    _flatGesture.snapX = !e.ctrlKey && Math.abs(u - 0.5) * r.w < thr;
    _flatGesture.snapY = !e.ctrlKey && Math.abs(v - 0.5) * r.h < thr;
    el.nx = _flatGesture.snapX ? 0.5 : u;
    el.ny = _flatGesture.snapY ? 0.5 : v;
  } else if (_flatGesture.type === "scale") {
    const b = _flatBoxes[el.id];
    if (!b) return;
    const ratio = Math.hypot(p.x - b.cx, p.y - b.cy) / _flatGesture.d0;
    _flatApplyScale(el, _flatGesture.startSize * ratio);
  } else if (_flatGesture.type === "rotate") {
    const b = _flatBoxes[el.id];
    if (!b) return;
    const a = Math.atan2(p.y - b.cy, p.x - b.cx);
    let rot = _flatGesture.startRot + (a - _flatGesture.a0);
    if (e.shiftKey) {
      const s = Math.PI / 12; rot = Math.round(rot / s) * s; // 15° steps
    } else {
      for (const s of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
        if (Math.abs(_normAngle(rot - s)) < (4 * Math.PI) / 180) { rot = s; break; }
      }
    }
    el.rotation = rot;
  }

  e.preventDefault();
  scheduleRedraw();
}

function _flatApplyScale(el, raw) {
  if (el.type === "text") el.size = Math.round(Math.max(24, Math.min(240, raw)));
  else el.scalePct = Math.round(Math.max(10, Math.min(200, raw)));
  _syncSelNum(el);
}

function _flatOnPointerUp(e) {
  if (!_flatPointers.has(e.pointerId)) return;
  _flatPointers.delete(e.pointerId);
  if (_flatPinch && _flatPointers.size < 2) _flatPinch = null;
  if (_flatPointers.size === 0) {
    // No second finger came, so it was a tap on the empty garment. A cancelled
    // touch is not a tap.
    if (e.type === "pointerup" && _flatGesture && _flatGesture.type === "pending") selectElement(null);
    _flatGesture = null;
    renderFlatEditor();
  }
  try { _flatCv.releasePointerCapture(e.pointerId); } catch (_) {}
}

function _flatHoverCursor(e) {
  if (!_flatCv || _coarsePointer()) return;
  const p = _flatLocal(e);
  let hit = _flatActiveId() ? _flatHitTest(p.x, p.y) : null;
  if (!hit && _flatElementAt(p.x, p.y)) hit = { type: "move" };
  _flatCv.style.cursor = !hit ? "default"
    : hit.type === "rotate" ? "grab"
    : hit.type === "scale" ? "nwse-resize" : "move";
}

function _flatStartPinch() {
  const el = _flatActiveEl();
  if (!el) return;
  const pts = [..._flatPointers.values()];
  const d0 = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  const a0 = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
  _flatPinch = {
    d0: Math.max(8, d0), a0,
    startSize: el.type === "text" ? el.size : el.scalePct,
    startRot: el.rotation || 0,
  };
  _flatGesture = null;
}

function _flatUpdatePinch() {
  const el = _flatActiveEl();
  if (!el || !_flatPinch) return;
  const pts = [..._flatPointers.values()];
  if (pts.length < 2) return;
  const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  const a = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
  _flatApplyScale(el, _flatPinch.startSize * (d / _flatPinch.d0));
  el.rotation = _flatPinch.startRot + (a - _flatPinch.a0);
  scheduleRedraw();
}

// ── Empty state ─────────────────────────────────────────────────
// An untouched face used to be a bare dashed rectangle with nothing to press.
// The first tap should do something, and the target should be the thing the
// user is already looking at.

function _flatSyncEmptyState() {
  const btn = document.getElementById("flat-empty");
  if (!btn || !_flatRect) return;
  // Not while a layer (an emptied text) is selected in step 1: it is being
  // edited, and the prompt would cover it.
  const editing = (currentStep === "design" || _atlD()) && !!selectedElement(designState.activeView);
  const empty = !_blankOnly && !editing && !_viewHasContent(designState.activeView);
  btn.style.display = empty ? "flex" : "none";
  if (!empty) return;
  // This is the beginner's first action, so it has to be readable ON the
  // garment — light grey on a white tee was almost invisible.
  btn.classList.toggle("on-dark", _flatDarkGarment());
  // _flatRect is canvas-local; the button is positioned in the stagebox, whose
  // padding offsets the canvas — offsetLeft/Top bridge the two spaces.
  btn.style.left = (_flatCv.offsetLeft + _flatRect.x) + "px";
  btn.style.top = (_flatCv.offsetTop + _flatRect.y) + "px";
  btn.style.width = _flatRect.w + "px";
  btn.style.height = _flatRect.h + "px";
  // The print rect is a real 30cm print area, so on a phone it is only ~75px
  // wide. A fixed label size overflowed it; scale the prompt to the rect so it
  // stays inside whatever the garment and viewport make of it.
  const s = Math.max(9, Math.min(17, _flatRect.w * 0.085));
  btn.style.fontSize = s.toFixed(1) + "px";
  // Under ~90px the longest word cannot fit on one line at any legible size,
  // so the prompt becomes just the "+" — which still reads as "tap here".
  btn.classList.toggle("compact", _flatRect.w < 90);
  const plus = btn.querySelector(".flat-empty-plus");
  if (plus) {
    const d = Math.max(24, Math.min(52, _flatRect.w * 0.26));
    plus.style.width = plus.style.height = d.toFixed(0) + "px";
    plus.style.fontSize = (d * 0.5).toFixed(0) + "px";
  }
}

function _flatOpenAddSheet() {
  if (_atl()) return atlSheetOpen("add", document.getElementById("flat-empty")); // LOOM-311
  const sheet = document.getElementById("flat-add-sheet");
  if (sheet) sheet.classList.add("open");
}

function _flatCloseAddSheet() {
  const sheet = document.getElementById("flat-add-sheet");
  if (sheet) sheet.classList.remove("open");
}

// ── Wiring ──────────────────────────────────────────────────────

function bindFlatEditor() {
  window.addEventListener("loom:themechange", () => { _flatSelect = ""; _atlSelCol = null; renderFlatEditor(); });
  const cv = document.getElementById("flat-canvas");
  if (!cv) return;
  _flatCv = cv;
  _flatCtx = cv.getContext("2d");

  cv.addEventListener("pointerdown", _flatOnPointerDown);
  const zb = document.getElementById("btn-flat-zoom");
  if (zb) zb.addEventListener("click", () => { _flatZoomOn = !_flatZoomOn; renderFlatEditor(); });
  window.addEventListener("pointermove", _flatOnPointerMove);
  window.addEventListener("pointerup", _flatOnPointerUp);
  window.addEventListener("pointercancel", _flatOnPointerUp);
  // touch-action:none keeps the pinch away from the page everywhere but iOS
  // Safari, which still zooms the page unless its gesture events are cancelled.
  const ed = cv.closest(".flat-editor") || cv;
  ["gesturestart", "gesturechange"].forEach((t) => ed.addEventListener(t, (e) => e.preventDefault(), { passive: false }));

  const empty = document.getElementById("flat-empty");
  if (empty) empty.addEventListener("click", _flatOpenAddSheet);

  const addText = document.getElementById("flat-add-text");
  if (addText) addText.addEventListener("click", () => { _flatCloseAddSheet(); addTextElement(); });

  const addImg = document.getElementById("flat-add-image");
  if (addImg) addImg.addEventListener("click", () => {
    _flatCloseAddSheet();
    _pendingLogoIsNew = true;
    const fi = document.getElementById("logo-file-input");
    if (fi) { fi.value = ""; fi.click(); }
  });

  const back = document.getElementById("flat-add-backdrop");
  if (back) back.addEventListener("click", _flatCloseAddSheet);
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") _flatCloseAddSheet(); });

  // The canvas is percentage-sized, so a viewport change needs a repaint.
  window.addEventListener("resize", () => renderFlatEditor());
  if (window.ResizeObserver && cv.parentElement) {
    new ResizeObserver(() => renderFlatEditor()).observe(cv.parentElement);
  }
  renderFlatEditor();
}

// The dock's old mini-diagram is gone; anything still calling into it lands here.
function renderPositionGuide() { renderFlatEditor(); }

// ================================================================
// SECTION 9d — MOBILE SHEET + STEPS
// ----------------------------------------------------------------
// Design → Цвет и размер → Заказ, landing on Design because that is what the
// visitor clicked "Кастомизация" for. The sheet slides over the garment rather
// than pushing it, and the price + CTA never leave the base.

const SHEET_STEPS = ["design", "color", "order"];
// Every step rests compact: the entire point of a configurator is watching the
// garment change, so the sheet never covers more than 40% of the screen until
// the customer taps or drags the handle to expand it.
// Must match --peek in the phone stylesheet: the CSS derives the stage height
// and the Перед/Зад position from it, and this drives the snap points.
const SHEET_PEEK = 40;      // dvh — every step's resting height, garment keeps the rest
const SHEET_FULL = 86;      // dvh — expanded with the handle
let currentStep = "design";
let _sheetOpen = false;

function _isSheetLayout() {
  return window.matchMedia("(max-width: 900px)").matches;
}

function setStep(step) {
  if (SHEET_STEPS.indexOf(step) < 0) step = "design";
  if (_blankOnly && step === "design") step = "color";
  if (_blankOnly && _flow3()) step = "color"; // PRD-214 A-1: a blank product ends at step 1
  if (step === "order" && !sizeChosen()) return;
  if (step !== currentStep) { setCamAccOpen(false); p3NeedDesign(false); } // collapsed on step entry
  currentStep = step;
  // The 2D zoom belongs to step 1. Repaint now, before the order summary
  // snapshots the flat canvas.
  renderFlatEditor();

  const sheet = document.getElementById("studio-sheet");
  if (sheet) sheet.dataset.step = step;

  document.querySelectorAll(".step-btn").forEach((b) => {
    const on = b.dataset.step === step;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });

  // Steps 2 and 3 reuse the existing tab bodies, so the desktop tabs and the
  // mobile steps can never drift apart — there is only one set of markup.
  const want = step === "order" ? "summary" : "color";
  document.querySelectorAll(".tab-content").forEach((tc) => {
    const on = tc.id === "tab-" + want;
    tc.classList.toggle("active", on);
    tc.style.display = on ? "flex" : "none";
  });
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const on = b.dataset.tab === want;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  if (step === "order") updateSummaryTab();

  markStepsDone();
  updateStepNext();
  p3Sync();
  animateStepIn();
  snapSheetToStep();
}

/**
 * Replay the step's entrance animation. Re-adding the class alone does
 * nothing — the browser coalesces the remove and the add into no change — so
 * force a reflow between them.
 */
function animateStepIn() {
  [document.getElementById("design-dock"), document.querySelector(".tab-scroll")]
    .forEach((el) => {
      if (!el) return;
      el.classList.remove("step-in");
      void el.offsetWidth;
      el.classList.add("step-in");
    });
}

// The wizard's forward action. Steps 1 and 2 have exactly one button and it
// says where it goes; the cart button only appears on step 3, where deciding
// is actually the task.
const NEXT_STEP = { design: "color", color: "order" };

function updateStepNext() {
  const label = document.getElementById("step-next-label");
  if (!label) return;
  if (_flow3()) {
    // Each step says where it goes (LOOM-293, LOOM-294).
    const k = currentStep === "color"
      ? ["cfg.nextDesign", "Дальше: дизайн"]
      : ["cfg.nextPlace", "К размещению"];
    label.setAttribute("data-i18n", k[0]);
    label.textContent = CT(k[0], k[1]);
    return;
  }
  // The long label wraps to two lines in a narrow panel (a 375px phone sheet,
  // the 300-400px desktop panel), so the panel's width picks the short one.
  const narrow = (document.getElementById("studio-sheet")?.clientWidth || window.innerWidth) <= 560;
  const key = currentStep === "design"
    ? (narrow ? "cfg.nextColorShort" : "cfg.nextColor")
    : (narrow ? "cfg.nextOrderShort" : "cfg.nextOrder");
  label.setAttribute("data-i18n", key);
  label.textContent = CT(
    key,
    currentStep === "design"
      ? (narrow ? "Дальше: цвет" : "Дальше: цвет и размер")
      : "Дальше: заказ",
  );
}

// ── LOOM Lab ────────────────────────────────────────────────────
// The AI half of the product. The admin harness behind it is live
// (backend/src/routes/admin-ai.ts), but nothing customer-facing is wired yet,
// so the tile explains what is coming instead of pretending to work. Flip
// LOOM_FLAGS.lab in assets/config.js to release it.

function labEnabled() {
  try { return !!(window.LOOM_FLAGS && window.LOOM_FLAGS.lab); } catch (e) { return false; }
}

function bindLab() {
  const btn = document.getElementById("btn-lab");
  const sheet = document.getElementById("lab-sheet");
  if (!btn || !sheet) return;

  const shell = document.getElementById("studio-sheet");
  if (shell) shell.classList.toggle("lab-live", labEnabled());

  const close = () => sheet.classList.remove("open");
  btn.addEventListener("click", () => {
    trackStep("cfg_lab_teaser");
    sheet.classList.add("open");
  });
  const backdrop = document.getElementById("lab-sheet-backdrop");
  if (backdrop) backdrop.addEventListener("click", close);
  const closeBtn = document.getElementById("lab-sheet-close");
  if (closeBtn) closeBtn.addEventListener("click", close);
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
}

function bindStepNext() {
  const btn = document.getElementById("btn-step-next");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (!_flow3()) { setStep(NEXT_STEP[currentStep] || "order"); return; }
    // Kiyim holds the size, and Joylash needs one: ask for it here.
    if (currentStep === "color" && !sizeChosen()) return;
    // Dizayn needs a design before Joylash: point at the two tiles.
    if (currentStep === "design" && !_viewHasContent("front") && !_viewHasContent("back")) {
      p3NeedDesign(true);
      return;
    }
    setStep(P3_NEXT[currentStep] || "order");
  });
  window.addEventListener("resize", updateStepNext);
  updateStepNext();
}

// ── LOOM-292: three-step phone shell (LOOM_FLAGS.cfgPhone) ─────
// Kiyim → Dizayn → Joylash (PRD-214 D-7) over today's panels: Kiyim is the
// colour + size tab, Dizayn the design dock, Joylash the order summary.
// html.cfg-phone3 is set only while the flag is on and every branch also
// needs the phone breakpoint (A-7), so desktop and the flag-off page run
// today's code. The step contents are LOOM-293..295.
const P3_STEPS = ["color", "design", "order"];
const P3_NEXT = { color: "design", design: "order" };
const P3_NAME = {
  color: ["cfg.stepGarment", "Одежда"],
  design: ["cfg.stepDesign", "Дизайн"],
  order: ["cfg.stepPlace", "Размещение"],
};
// The hint chip reuses each panel's existing one-line guidance.
const P3_HINT = {
  color: ["cfg.step2Lead", "Выберите размер, затем нажмите на квадрат, чтобы сменить цвет ткани."],
  design: ["cfg.flatHint", "Тяните дизайн — двигать · углы — размер · кружок — поворот"],
  order: ["cfg.step3Lead", "Всё верно? Нажмите большую кнопку внизу — мы сошьём и привезём."],
};

function phoneFlowEnabled() {
  // LOOM-307: the Atelye phone UI replaces this flow whatever cfgPhone says.
  if (atelyeEnabled()) return false;
  try { return !!(window.LOOM_FLAGS && window.LOOM_FLAGS.cfgPhone); } catch (e) { return false; }
}
function _p3() { return phoneFlowEnabled() && _isSheetLayout(); }
// LOOM-298: the same three steps on desktop (LOOM_FLAGS.cfgDesktop, >= 901px).
function desktopFlowEnabled() {
  if (atelyeDeskEnabled()) return false; // PRD-218: the Atelye desktop layout replaces it
  try { return !!(window.LOOM_FLAGS && window.LOOM_FLAGS.cfgDesktop); } catch (e) { return false; }
}
function _d3() { return desktopFlowEnabled() && !_isSheetLayout(); }
/** The three-step flow runs here: the phone shell or the desktop accordion. */
function _flow3() { return _p3() || _d3(); }

/** Header progress, its label and the hint chip follow currentStep. */
function p3Sync() {
  if (!_flow3()) return;
  const i = P3_STEPS.indexOf(currentStep);
  document.querySelectorAll(".p3-seg").forEach((b) => {
    const j = P3_STEPS.indexOf(b.dataset.step);
    b.dataset.st = j < i ? "done" : j === i ? "now" : "todo";
    b.setAttribute("aria-disabled", String(j > i));
    if (j === i) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current");
  });
  p3EnsureGarments();
  const count = document.getElementById("p3-count");
  if (count) count.textContent = (i + 1) + "/3";
  [["p3-name", P3_NAME], ["p3-hint", P3_HINT]].forEach(([id, map]) => {
    const el = document.getElementById(id);
    const k = map[currentStep];
    if (!el || !k) return;
    el.setAttribute("data-i18n", k[0]); // i18n.apply re-translates it
    el.textContent = CT(k[0], k[1]);
  });
  p3SyncPlace();
  tmaSync();
}

// ── LOOM-307: Atelye phone shell (LOOM_FLAGS.cfgAtelye, PRD-215) ──
// Below 901px with the flag on, html.cfg-atelye (assets/cfg-atelye.css)
// shows the garment full screen under a top row (Orqaga, 2D / 3D) and over
// an action bar (price, Hozir sotib olish, Savatga qo'shish). The bar holds
// today's #btn-place-order and #btn-add-to-cart and the row today's
// .surface-toggle, moved in while the mode applies and put back when the
// window widens past 900px, so their handlers, busy state and labels stay
// the ones the flag-off page runs. cfgPhone is ignored while this is on.
function atelyeEnabled() {
  try { return !!(window.LOOM_FLAGS && window.LOOM_FLAGS.cfgAtelye); } catch (e) { return false; }
}
// PRD-218: the same shell from 901px (LOOM_FLAGS.cfgAtelyeDesktop); missing = off.
function atelyeDeskEnabled() {
  try { return !!(window.LOOM_FLAGS && window.LOOM_FLAGS.cfgAtelyeDesktop); } catch (e) { return false; }
}
// LOOM-341: the layout is decided once, by the pre-paint script in
// configurator.html's <head> ("p" phone, "d" desktop, "" off).
function _atlLayout() { return window.__loomAtlMode ? window.__loomAtlMode() : ""; }
/** The Atelye desktop layout applies now (html.cfg-atelye-d). */
function _atlD() { return _atlLayout() === "d"; }
function _atl() { return _atlLayout() !== ""; }

const _ATL_BACK_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
let _atlHomes = null; // [element, placeholder comment] pairs while moved

function bindAtelye() {
  if (!atelyeEnabled() && !atelyeDeskEnabled()) return;
  const studio = document.querySelector(".studio");
  if (!studio || document.getElementById("atl-bar")) return;
  studio.insertAdjacentHTML("beforeend",
    '<div class="atl-top" id="atl-top" data-ov>' +
      `<button type="button" class="atl-ibtn" id="atl-back" data-i18n-attr="aria-label:cfg.back" aria-label="${_esc(CT("cfg.back", "Назад"))}">${_ATL_BACK_ICON}</button>` +
    '</div>' +
    '<div class="atl-bar" id="atl-bar" data-ov>' +
      '<p class="atl-pr"><b id="atl-price"></b><span id="atl-cap"></span></p>' +
    '</div>' +
    atlRailHtml() +
    `<div class="atl-col" id="atl-col" data-ov role="group" data-i18n-attr="aria-label:cfg.colorChoice" aria-label="${_esc(CT("cfg.colorChoice", "Выбор цвета"))}"></div>` +
    atlStripHtml() + atlSelHtml() + atlSheetHtml() + atlKbHtml());
  bindCfm(studio); // the canvas flow on the phone
  // LOOM-308: Ko'proq opens the step 3 sheet, which the phone flow builds
  // only when cfgPhone runs (it is off while this mode is on).
  if (!document.getElementById("p3-sheet")) {
    p3BuildSheet(studio, (k, fb) => `<span data-i18n="${k}">${CT(k, fb)}</span>`);
  }
  document.getElementById("atl-back").addEventListener("click", atlBack);
  bindAtelyeSel();
  bindAtelyeStrip(); // before the rail: its first sync draws the strip
  bindAtelyeMsg(); // LOOM-312
  bindAtelyeRail();
  bindAtelyeSheet();
  bindFontButtons();
  bindAtelyeKb(); // LOOM-313
  if (!_p3Base) _p3SnapshotBase(); // LOOM-311: p3PickGarment's base (bindPhoneFlow skips it in this mode)
  atlBuildColors();
  window.addEventListener("loom:langchange", () => { atlSyncCaption(); refreshPriceLabels(); }); // the currency word
  bindTmaButtons(); // LOOM-314: inside Telegram, its own buttons replace the bar
  const mq = window.matchMedia("(max-width: 900px)");
  const apply = () => {
    if (!mq.matches) { atlSheetClose(false); atlTextClose(false); } // LOOM-311, LOOM-313: phone-only
    else if (atelyeDeskEnabled()) atlSheetClose(false); // PRD-218: a desktop dialog does not follow onto the phone
    atlPlace(_atl());
    updateCartCta();
    refreshPriceLabels();
    atlSyncCaption();
    atlSyncSurface();
    atlSyncStrip();
    cfmSync();
  };
  mq.addEventListener("change", apply);
  apply();
}

/** Move the shared controls into the Atelye rows (on) or back home (off). */
function atlPlace(on) {
  const root = document.documentElement;
  // PRD-218: from 901px the same shell is html.cfg-atelye-d; the buy buttons
  // go to the order list's foot and 2D / 3D stays on the stage.
  const mode = !on ? "" : _atlD() ? "d" : "p";
  root.classList.toggle("cfg-atelye", mode === "p");
  root.classList.toggle("cfg-atelye-d", mode === "d");
  if (_atlHomes && _atlHomes.mode !== mode) {
    _atlHomes.forEach(([el, home]) => { home.parentNode.insertBefore(el, home); home.remove(); });
    _atlHomes = null;
  }
  if (mode && !_atlHomes) {
    if (mode === "d") atdBuild();
    const top = document.getElementById("atl-top");
    const bar = document.getElementById(mode === "d" ? "atd-foot" : "atl-bar");
    const moves = (mode === "d" ? [
      [document.getElementById("btn-add-to-cart"), bar],
      [document.getElementById("btn-place-order"), bar],
    ] : [
      [document.querySelector(".surface-toggle"), top],
      [document.getElementById("btn-place-order"), bar],
      [document.getElementById("btn-add-to-cart"), bar],
    ]).filter(([el, dest]) => el && dest);
    _atlHomes = moves.map(([el, dest]) => {
      const home = document.createComment("atl-home");
      el.parentNode.insertBefore(home, el);
      dest.appendChild(el);
      return [el, home];
    });
    _atlHomes.mode = mode;
  }
}

/** The 2D / 3D pair is a pressed-button group in this mode, tabs elsewhere. */
function atlSyncSurface() {
  if (!atelyeEnabled() && !atelyeDeskEnabled()) return;
  const on = _atl();
  const group = document.querySelector(".surface-toggle");
  if (group) group.setAttribute("role", on ? "group" : "tablist");
  document.querySelectorAll(".surface-btn").forEach((b) => {
    if (on) {
      b.removeAttribute("role");
      b.removeAttribute("aria-selected"); // a plain button may not carry it
      b.setAttribute("aria-pressed", String(b.classList.contains("active")));
    } else {
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(b.classList.contains("active")));
      b.removeAttribute("aria-pressed");
    }
  });
}

/** "M · Oq" under the price, or "o'lcham yo'q" in the alert colour. */
function atlSyncCaption() {
  const cap = document.getElementById("atl-cap");
  if (!cap) return;
  cap.classList.toggle("warn", !selectedSize);
  cap.textContent = selectedSize
    ? [selectedSize, getColorName(designState.shirtColor)].filter(Boolean).join(" · ")
    : CT("cfg.noSize", "размер не выбран");
}

// ── LOOM-308: tool rail (right edge) and colour stack (left edge) ──
// The rail replaces the steps: Kiyim, Rasm, Matn, Orqa / Old, Ko'proq, each
// running the handler the old control ran. On a blank product (body.blank-only)
// CSS leaves only Kiyim. The colour stack shows while neither face has an
// element (LOOM-306:A-1). Both hide while a sheet or the keyboard is open.
const _ATL_IC = {
  garment: '<path d="M8.5 3.5 4 6 2.5 10l3 1.2V20h13v-8.8l3-1.2L20 6l-4.5-2.5c-.6 1.6-2 2.5-3.5 2.5s-2.9-.9-3.5-2.5Z"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m5 18 5-5 3.5 3.5L16 14l4 4"/>',
  text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  face: '<path d="M12 3v18M8 7 4 12l4 5V7ZM16 7l4 5-4 5V7Z"/>',
  more: '<circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/>',
};
const ATL_RAIL = [
  ["garment", "cfg.stepGarment", "Одежда"],
  ["image", "cfg.railImage", "Картинка"],
  ["text", "cfg.addText", "Текст"],
  ["face", "cfg.viewBack", "Зад"],
  ["more", "cfg.more", "Ещё"],
];
const ATL_MAX_COLORS = 5; // R-6: the first five colours of the product

function atlRailHtml() {
  return `<div class="atl-rail" id="atl-rail" data-ov role="toolbar" aria-orientation="vertical" data-i18n-attr="aria-label:cfg.tools" aria-label="${_esc(CT("cfg.tools", "Инструменты"))}">` +
    ATL_RAIL.map(([act, k, fb]) =>
      `<button type="button" class="atl-tool${act === "garment" ? "" : " atl-print"}" id="atl-${act}" data-act="${act}"` +
        (act === "more" || act === "garment" ? ' aria-haspopup="dialog" aria-expanded="false"' : "") + ">" +
        `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${_ATL_IC[act]}</svg>` +
        `<span data-i18n="${k}">${CT(k, fb)}</span></button>`).join("") +
    "</div>";
}

function bindAtelyeRail() {
  const rail = document.getElementById("atl-rail");
  rail.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    if (act === "image") {
      _pendingLogoIsNew = true; // as "Rasm yuklash": always a new layer
      const fi = document.getElementById("logo-file-input");
      if (fi) { fi.value = ""; fi.click(); }
    } else if (act === "text") {
      addTextElement();
    } else if (act === "face") {
      // In 3D the flip lands on the 2D editor of the other face.
      if (!flatMode) setFlatMode(true);
      setActiveView(designState.activeView === "front" ? "back" : "front");
    } else if (act === "more") {
      p3SheetOpen(b);
    } else if (act === "garment") {
      atlSheetOpen("garment", b); // LOOM-311
    }
  });
  // The arrow keys move along the toolbar too (WAI-ARIA toolbar pattern).
  rail.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    const items = [...rail.querySelectorAll("button")].filter((b) => b.offsetParent);
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    items[(i + step + items.length) % items.length].focus();
  });
  window.addEventListener("loom:langchange", atlBuildColors); // colour names
  atlSyncTools();
}

/** One 44 px button per product colour (30 px swatch), the first five. */
function atlBuildColors() {
  const col = document.getElementById("atl-col");
  if (!col) return;
  col.textContent = "";
  SHIRT_COLORS.slice(0, ATL_MAX_COLORS).forEach((def) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "atl-sw";
    b.dataset.hex = def.hex;
    b.setAttribute("aria-label", colorLabel(def));
    b.disabled = def.available === false; // keeps its place, refuses the tap
    const i = document.createElement("i");
    i.style.backgroundColor = def.hex;
    b.appendChild(i);
    b.addEventListener("click", () => selectShirtColor(def.hex, null));
    col.appendChild(b);
  });
  atdBuildColors(); // PRD-218: the order list's Rang row, every colour
  atlSyncColors();
}

function atlSyncColors() {
  const hex = String(designState.shirtColor || "").toUpperCase();
  document.querySelectorAll("#atl-col .atl-sw, #atl-sh .atl-sw, #atd-colors .atl-sw").forEach((b) => {
    b.setAttribute("aria-pressed", String(String(b.dataset.hex).toUpperCase() === hex));
  });
  cfmSync();
}

/** The side button names the face it goes to; the stack follows "any element?". */
function atlSyncTools() {
  // The rail id is atl-face: shell.js owns #atl-side (the site menu drawer).
  const side = document.getElementById("atl-face");
  if (!side) return;
  const toBack = designState.activeView === "front";
  const label = side.querySelector("span");
  const k = toBack ? ["cfg.viewBack", "Зад"] : ["cfg.viewFront", "Перед"];
  label.setAttribute("data-i18n", k[0]); // i18n.apply re-translates it
  label.textContent = CT(k[0], k[1]);
  const any = elementsOf("front").length + elementsOf("back").length > 0;
  const col = document.getElementById("atl-col");
  if (col) col.hidden = any;
  atlSyncStrip(); // LOOM-309: an empty design shows the sizes
}

// ── LOOM-310: corner buttons on the selected print ──
// In 2D the selected element carries four DOM buttons on the corners of its
// outline (O'chirish, Burish, resize, Ko'proq or "Matnni tahrirlash"), a size
// tag under it, and is itself one focusable group. The canvas draws only the
// outline (_atlDrawOutline). A tap runs the step (15°, 10 → 20 → 28 cm); a
// drag that starts on Burish or resize becomes today's rotate / scale gesture
// (_flatGesture), so the window's pointer handlers finish it. The buttons are
// kept inside the free area between the top row, the rail and the strip.
const ATL_SEL_PAD = 8;   // gap between the element and its outline (CSS px)
const ATL_SEL_MIN = 24;  // smallest half-side: 44 px targets stay 4 px apart
const ATL_CM_STEPS = [10, 20, 28];
const _ATL_CB_IC = {
  del: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
  rot: '<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/>',
  scale: '<path d="M5 19 19 5M13 5h6v6M11 19H5v-6"/>',
  more: _ATL_IC.more,
  edit: _ATL_IC.text,
  dup: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 5.5v-1a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h1"/>',
  replace: '<path d="M4 8.5h14l-3.5-3.5M20 15.5H6l3.5 3.5"/>',
};
// Corner order of _flatCorners: top-left, top-right, bottom-right, bottom-left.
const _ATL_CB = [
  ["del", "cfg.remove", "Удалить"],
  ["rot", "cfg.rotate15", "Повернуть на 15 градусов"],
  ["scale", "cfg.resize", "Изменить размер"],
  ["more", "cfg.more", "Ещё"],
];
const _ATL_CB_EDIT = ["edit", "cfg.editText", "Изменить текст"];
const _ATL_CB_DUP = ["dup", "cfg.duplicate", "Дублировать"];        // PRD-218, desktop
const _ATL_CB_REPLACE = ["replace", "cfg.replace", "Заменить"];     // PRD-218, desktop
let _atlSelCol = null; // { th, ink, sur }: the outline colours of the current theme

function atlSelHtml() {
  return '<div class="atl-hand" id="atl-hand" role="group" tabindex="0" hidden><i class="atl-hand-ring"></i>' +
    _ATL_CB.map(([act, k, fb]) =>
      `<button type="button" class="atl-cb" data-ov data-act="${act}" data-i18n-attr="aria-label:${k}" aria-label="${_esc(CT(k, fb))}">` +
        `<i><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${_ATL_CB_IC[act]}</svg></i></button>`).join("") +
    '<span class="atl-hand-tag" id="atl-hand-tag" data-ov aria-hidden="true" hidden></span></div>';
}

function _atlDrawOutline(ctx, b) {
  const root = document.documentElement;
  const th = root.getAttribute("data-theme") || "";
  if (!_atlSelCol || _atlSelCol.th !== th) {
    const cs = getComputedStyle(root);
    _atlSelCol = { th, ink: cs.getPropertyValue("--ink").trim() || "#14171a", sur: cs.getPropertyValue("--surface").trim() || "#ffffff" };
  }
  const c = _flatCorners(b, ATL_SEL_PAD, ATL_SEL_MIN);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(c[0].x, c[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(c[i].x, c[i].y);
  ctx.closePath();
  ctx.lineWidth = 3.4; ctx.strokeStyle = _atlSelCol.sur; ctx.stroke();
  ctx.lineWidth = 1.3; ctx.strokeStyle = _atlSelCol.ink; ctx.stroke();
  // PRD-218: desktop keeps today's rotate handle (a circle over the top edge).
  let rot = null;
  if (_atlD()) {
    const tm = { x: (c[0].x + c[1].x) / 2, y: (c[0].y + c[1].y) / 2 };
    const bm = { x: (c[2].x + c[3].x) / 2, y: (c[2].y + c[3].y) / 2 };
    const l = Math.hypot(tm.x - bm.x, tm.y - bm.y) || 1;
    rot = { x: tm.x + (tm.x - bm.x) / l * FLAT_ROTATE_OFFSET, y: tm.y + (tm.y - bm.y) / l * FLAT_ROTATE_OFFSET };
    ctx.beginPath(); ctx.moveTo(tm.x, tm.y); ctx.lineTo(rot.x, rot.y); ctx.stroke();
    ctx.beginPath(); ctx.arc(rot.x, rot.y, FLAT_HANDLE_R, 0, Math.PI * 2);
    ctx.fillStyle = _atlSelCol.sur; ctx.fill();
    ctx.lineWidth = 1.6; ctx.stroke();
  }
  ctx.restore();
  // The box moves the element; the corners are DOM buttons, never canvas handles.
  _flatUI = { corners: c, rotate: rot, noScale: true };
}

/** The free area for the buttons: under the top row, over the strip / bar, left of the rail. */
function _atlSelSafe() {
  if (_atlD()) { // PRD-218: the stage right of the order list
    const r = document.getElementById("flat-editor").getBoundingClientRect();
    return { l: r.left + 4, t: r.top + 4, r: r.right - 4, b: r.bottom - 4 };
  }
  const edge = (id, side, fb) => {
    const e = document.getElementById(id);
    return e && e.getClientRects().length ? e.getBoundingClientRect()[side] : fb;
  };
  return {
    l: edge("atl-col", "right", 0) + 4,
    t: Math.max(edge("atl-top", "bottom", 0), edge("cfm-top", "bottom", 0)) + 4,
    r: edge("atl-rail", "left", window.innerWidth) - 4,
    b: Math.min(edge("atl-strip", "top", Infinity), edge("atl-bar", "top", window.innerHeight), edge("cfm-card", "top", Infinity)) - 4,
  };
}

/** Place the group, its four buttons and the tag on the drawn selection, or hide them. */
function atlSyncSel() {
  const box = document.getElementById("atl-hand");
  if (!box) return;
  tmaBackSync(); // LOOM-314: selection, sheet and text bar changes all land here
  if (_atlKb) { // LOOM-313: the bar edits the selected text layer only
    const t = _atl() && flatMode ? _flatActiveEl() : null;
    if (!t || t.type !== "text") atlTextClose(false);
    else { box.hidden = true; return atlKbPlace(); }
  }
  const el = _atl() && flatMode && !document.documentElement.classList.contains("atl-sheet") ? _flatActiveEl() : null;
  const b = el && _flatCv && _flatRect && _flatBoxes[el.id];
  box.hidden = !b;
  if (!b) { atdBarPlace(null); return; }
  const text = el.type === "text";
  const size = _flatCmSize(b, _flatRect);
  box.setAttribute("aria-label", text
    ? CT("cfg.layerTextAria", "Текстовый слой: {text}").replace("{text}", el.content)
    : CT("cfg.layerImageAria", "Слой с картинкой, {w} × {h} см").replace("{w}", size[0]).replace("{h}", size[1]));
  // Bottom-left: Ko'proq on an image, "Matnni tahrirlash" on text.
  // PRD-218, desktop: Nusxa olish top-right; bottom-left Almashtirish on an image.
  const btns = box.querySelectorAll(".atl-cb");
  const desk = _atlD();
  const setCb = (btn, cb) => {
    if (btn.dataset.act !== cb[0]) {
      btn.dataset.act = cb[0];
      btn.setAttribute("data-i18n-attr", "aria-label:" + cb[1]);
      btn.querySelector("svg").innerHTML = _ATL_CB_IC[cb[0]];
    }
    btn.setAttribute("aria-label", CT(cb[1], cb[2]));
  };
  setCb(btns[3], text ? _ATL_CB_EDIT : desk ? _ATL_CB_REPLACE : _ATL_CB[3]);
  if (desk || btns[1].dataset.act !== "rot") setCb(btns[1], desk ? _ATL_CB_DUP : _ATL_CB[1]);

  const cr = _flatCv.getBoundingClientRect();
  const c = _flatCorners(b, ATL_SEL_PAD, ATL_SEL_MIN);
  const safe = _atlSelSafe();
  const fit = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v)));
  btns.forEach((btn, i) => {
    const x = fit(cr.left + c[i].x, safe.l + 22, safe.r - 22);
    const y = fit(cr.top + c[i].y, safe.t + 22, safe.b - 22);
    btn.style.transform = `translate(${x - 22}px, ${y - 22}px)`;
  });
  const hw = Math.max(b.w / 2 + ATL_SEL_PAD, ATL_SEL_MIN), hh = Math.max(b.h / 2 + ATL_SEL_PAD, ATL_SEL_MIN);
  const ring = box.querySelector(".atl-hand-ring");
  ring.style.width = hw * 2 + "px";
  ring.style.height = hh * 2 + "px";
  ring.style.transform = `translate(${cr.left + b.cx - hw}px, ${cr.top + b.cy - hh}px) rotate(${b.rot || 0}rad)`;

  if (desk) atdBarPlace(el, b, c, cr, safe);
  const tag = document.getElementById("atl-hand-tag");
  tag.hidden = text;
  if (text) return;
  tag.textContent = _flatCmText(b, _flatRect);
  const tw = tag.offsetWidth, thh = tag.offsetHeight;
  const ys = c.map((p) => cr.top + p.y);
  // Under the buttons; over them when there is no room below.
  let ty = Math.max(...ys) + 22;
  if (ty + thh > safe.b) ty = Math.max(safe.t, Math.min(...ys) - 22 - thh);
  const tx = fit(cr.left + b.cx - tw / 2, safe.l, safe.r - tw);
  tag.style.transform = `translate(${tx}px, ${Math.round(ty)}px)`;
}

/** A tap on a corner button (or Enter / Space on it). */
function atlSelAct(act, byKey) {
  const el = _flatActiveEl();
  if (!el) return;
  if (el.tpl && (act === "replace" || act === "edit")) return tplEdit(); // LOOM-401
  if (act === "del") {
    deleteElement(el.id);
    // The buttons are gone with the last layer: a keyboard user lands on the rail.
    const first = byKey && document.getElementById("atl-hand").hidden &&
      (_atlD() ? document.getElementById("atd-add-image") : document.querySelector("#atl-rail button"));
    if (first) first.focus();
  } else if (act === "rot") {
    const deg = Math.round((el.rotation || 0) * 18000 / Math.PI) / 100;
    el.rotation = ((((deg + 15) % 360) + 360) % 360) * Math.PI / 180;
    redrawActive();
  } else if (act === "scale") {
    const now = p3WidthCm(el);
    const steps = ATL_CM_STEPS.map((v) => Math.min(v, PLATEN_CM.w));
    const want = steps.find((v) => v > now + 0.5) || steps[0];
    p3SetWidthCm(el, want);
    // The scale limits stopped it short of the preset: start over at the smallest.
    if (want > now && p3WidthCm(el) < now + 0.1) p3SetWidthCm(el, steps[0]);
  } else if (act === "more") {
    p3SheetOpen(document.querySelector('#atl-hand .atl-cb[data-act="more"]'));
  } else if (act === "edit") {
    atlTextOpen(); // LOOM-313
  } else if (act === "dup") {
    atdDuplicate(el);
  } else if (act === "replace") {
    p3Replace(el);
  }
}

function bindAtelyeSel() {
  const box = document.getElementById("atl-hand");
  let press = null;     // { id, x, y, type, on }: a press on Burish / resize that may turn into a drag
  let dragged = false;  // the click after a drag is not a tap
  box.addEventListener("click", (e) => {
    const b = e.target.closest(".atl-cb");
    if (!b) return;
    const byKey = e.detail === 0; // Enter / Space: never the click that ends a drag
    if (dragged && !byKey) { dragged = false; return; }
    dragged = false;
    atlSelAct(b.dataset.act, byKey);
  });
  box.addEventListener("pointerdown", (e) => {
    dragged = false;
    const b = e.target.closest(".atl-cb");
    const type = b && { rot: "rotate", scale: "scale" }[b.dataset.act];
    if (!type || _flatGesture || (e.pointerType === "mouse" && e.button)) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, type, on: false };
    try { b.setPointerCapture(e.pointerId); } catch (_) {}
  });
  box.addEventListener("pointermove", (e) => {
    if (!press || press.on || e.pointerId !== press.id) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) return;
    const el = _flatActiveEl();
    const b = el && _flatBoxes[el.id];
    if (!b) return;
    // From here it is today's handle gesture, measured from this point so
    // nothing jumps; the window's pointermove / pointerup run and end it.
    const p = _flatLocal(e);
    _flatGesture = press.type === "scale"
      ? { type: "scale", d0: Math.max(8, Math.hypot(p.x - b.cx, p.y - b.cy)), startSize: el.type === "text" ? el.size : el.scalePct }
      : { type: "rotate", a0: Math.atan2(p.y - b.cy, p.x - b.cx), startRot: el.rotation || 0 };
    _flatPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    press.on = dragged = true;
  });
  box.addEventListener("pointerup", (e) => { if (press && e.pointerId === press.id) press = null; });
  // No click follows a cancelled touch.
  box.addEventListener("pointercancel", (e) => { if (press && e.pointerId === press.id) { press = null; dragged = false; } });
}

// ── LOOM-309: the context strip over the action bar ──
// One strip, its content following the state: the sizes (empty design, or a
// cart / buy tap refused for a missing size), the cm presets and Markazga
// (image selected, 2D), the text options (text selected, 2D) or the camera
// row (3D, model on screen). Nothing selected: the sizes while none is
// chosen, else no strip. A tag above it asks
// for the size, or says a blank product is sold without print (R-13).
// Every control runs today's code: the size buttons click #size-selector's,
// the presets p3SetWidthCm, the camera p3Camera, the font and colour feed
// today's #font-family-select and #text-color-picker.
let _atlNeed = null;     // { run } while a cart / buy tap waits for a size; run null = not replayable
let _atlMode = "";       // the strip content last drawn
let _atlCam = "front";   // the camera preset last snapped to
const _ATL_SVG = (d, w) => `<svg viewBox="0 0 24 24" width="${w || 19}" height="${w || 19}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

function atlStripHtml() {
  const span = (k, fb) => `<span data-i18n="${k}">${CT(k, fb)}</span>`;
  const lab = (k, fb) => `data-i18n-attr="aria-label:${k}" aria-label="${_esc(CT(k, fb))}"`;
  return '<p class="atl-tag" id="atl-tag" data-ov role="status" hidden></p>' +
    '<div class="atl-strip" id="atl-strip" data-ov hidden>' +
      `<div class="atl-grp" data-strip="sizes" role="group" ${lab("cfg.sizeChoice", "Выбор размера")}></div>` +
      `<div class="atl-grp" data-strip="presets" role="group" ${lab("cfg.sizeSlider", "Размер")}>` +
        P3_PRESETS.map(([cm, k, fb]) => `<button type="button" class="atl-chip" data-cm="${cm}" aria-pressed="false">${span(k, fb)}</button>`).join("") +
        `<button type="button" class="atl-chip atl-ico" data-act="center" ${lab("cfg.center", "По центру")}>${_ATL_SVG("M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4M12 5.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13z")}</button>` +
      "</div>" +
      '<div class="atl-grp" data-strip="text">' +
        // "Tahrirlash" opens the text bar (LOOM-313).
        `<button type="button" class="atl-chip" data-act="edit">${_ATL_SVG("M5 7V5h14v2M12 5v14M9 19h6", 17)}${span("cfg.edit", "Изменить")}</button>` +
        `<button type="button" id="atl-font" class="atl-chip atl-fbtn" aria-haspopup="dialog" aria-expanded="false"><span>Arial</span>${_ATL_SVG("M6 9l6 6 6-6", 15)}</button>` +
        `<input type="color" id="atl-tcolor" class="atl-dot" value="#000000" ${lab("cfg.textColor", "Цвет текста")} />` +
      "</div>" +
      `<div class="atl-grp" data-strip="cam" role="group" ${lab("cfg.preview", "Предпросмотр")}>` +
        [["front", "cfg.viewFront", "Перед"], ["side", "cfg.camSide", "Сбоку"], ["back", "cfg.viewBack", "Зад"]]
          .map(([c, k, fb]) => `<button type="button" class="atl-chip" data-cam="${c}" aria-pressed="false">${span(k, fb)}</button>`).join("") +
        `<button type="button" class="atl-chip atl-ico" data-cam="reset" ${lab("cfg.resetView", "Сброс вида")}>${_P3_RESET_ICON}</button>` +
      "</div>" +
      // LOOM-312: upload, low-quality and 3D messages (atlMsg).
      '<div class="atl-grp atl-msg" data-strip="msg"><span class="atl-msg-ic" aria-hidden="true"></span>' +
        '<span class="atl-msg-t"></span><button type="button" class="atl-chip" data-act="msg"></button></div>' +
    "</div>" +
    '<div class="atl-up-ph" id="atl-up-ph" data-ov aria-hidden="true" hidden></div>' +
    `<div class="atl-toast" id="atl-toast" data-ov role="status" aria-live="polite">${_ATL_SVG(_ATL_ALERT, 18)}<span></span>` +
      `<button type="button" data-i18n="cfg.undo">${CT("cfg.undo", "Отменить")}</button></div>`;
}

function bindAtelyeStrip() {
  const strip = document.getElementById("atl-strip");
  strip.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    if (b.dataset.act === "msg") return atlMsgRun();
    if (b.dataset.act === "edit") return atlTextOpen(); // LOOM-313
    if (b.dataset.size) return atlPickSize(b.dataset.size);
    if (b.dataset.cam) {
      p3Camera(b.dataset.cam);
      _atlCam = b.dataset.cam === "reset" ? "front" : b.dataset.cam;
      return atlSyncStrip();
    }
    const el = selectedElement();
    if (!el) return;
    if (b.dataset.cm) return p3SetWidthCm(el, +b.dataset.cm);
    if (b.dataset.act === "center") return centerSelected();
  });
  // Font and colour write today's controls, so today's handlers apply them.
  const feed = (id, origId, type) => document.getElementById(id).addEventListener(type, (e) => {
    const o = document.getElementById(origId);
    if (!o) return;
    o.value = e.target.value;
    o.dispatchEvent(new Event(type));
  });
  feed("atl-tcolor", "text-color-picker", "input");
  // A tap on the garment drops a refused cart / buy tap.
  ["flat-editor", "three-container"].forEach((id) => {
    const c = document.getElementById(id);
    if (c) c.addEventListener("pointerdown", () => {
      if (!_atlNeed) return;
      _atlNeed = null;
      atlSyncStrip();
    }, true); // capture: the editor's own pointer handlers stop propagation
  });
  window.addEventListener("loom:langchange", atlSyncStrip); // the "O'lcham M" labels
}

/** A strip size: today's size button picks it, then a refused cart / buy tap runs once. */
function atlPickSize(sz) {
  const orig = [...document.querySelectorAll("#size-selector .size-btn")].find((b) => b.dataset.size === sz);
  if (orig) orig.click();
  const need = _atlNeed;
  _atlNeed = null;
  atlSyncStrip();
  if (need && need.run && selectedSize) need.run();
}

/** Cart or buy with no size: ask on the strip and keep `run` for the size tap. True = refused. */
function atlAskSize(run) {
  if (!_atl() || selectedSize) return false;
  _atlNeed = { run };
  atlSyncStrip();
  atdFocusSizes(); // PRD-218: desktop asks in the order list's size row
  return true;
}

function atlStripMode() {
  if (_atlMsg) return "msg"; // LOOM-312
  if (_atlD()) return ""; // PRD-218: sizes are in the order list, tools under the print
  if (cfmOn()) return ""; // the canvas flow: sizes on the wheel, the card holds the tools
  if (_atlNeed) return "sizes";
  if (elementsOf("front").length + elementsOf("back").length === 0) return "sizes";
  if (!flatMode) return _preview3DReady ? "cam" : "";
  const el = selectedElement();
  // Nothing selected: the garment gets the space once a size is chosen.
  if (!el) return selectedSize ? "" : "sizes";
  return el.type === "text" ? "text" : "presets";
}

function atlSyncStrip() {
  atlSyncSel(); // LOOM-310: surface, selection and language changes land here
  const strip = document.getElementById("atl-strip");
  if (!strip) return;
  const mode = _atl() ? atlStripMode() : "";
  if (mode === "cam" && _atlMode !== "cam") _atlCam = designState.activeView; // 3D opens on the face being edited
  _atlMode = mode;
  strip.hidden = !mode;
  strip.classList.toggle("need", !!_atlNeed);
  atlSyncMsg(strip, mode === "msg");
  strip.querySelectorAll(".atl-grp").forEach((g) => { g.hidden = g.dataset.strip !== mode; });
  if (mode === "sizes") atlSyncSizes(strip.querySelector('[data-strip="sizes"]'));
  const shSizes = document.querySelector("#atl-sh [data-sizes]"); // LOOM-311: the Kiyim sheet's size row
  if (shSizes) atlSyncSizes(shSizes);
  else if (mode === "presets") {
    const el = selectedElement();
    const cm = p3WidthCm(el);
    strip.querySelectorAll("[data-cm]").forEach((b) => {
      b.setAttribute("aria-pressed", String(Math.abs(cm - Math.min(+b.dataset.cm, PLATEN_CM.w)) < 0.5));
    });
  } else if (mode === "text") {
    const el = selectedElement();
    fontBtnsSync(el.font);
    document.getElementById("atl-tcolor").value = el.color;
  } else if (mode === "cam") {
    strip.querySelectorAll("[data-cam]").forEach((b) => {
      if (b.dataset.cam !== "reset") b.setAttribute("aria-pressed", String(b.dataset.cam === _atlCam));
    });
  }
  // The tag: the size prompt (cta red), or the blank note (ink on surface).
  const tag = document.getElementById("atl-tag");
  const text = mode !== "sizes" ? ""
    : !selectedSize ? CT("cfg.pickSize", "Выберите размер")
    : _blankOnly ? unsoldText("print_unavailable") : "";
  tag.hidden = !text;
  tag.classList.toggle("note", !!selectedSize);
  if (tag.textContent !== text) tag.textContent = text;
  atdSync(); // PRD-218: the desktop order list follows the same changes
  cfmSync();
}

/** The product's sizes from #size-selector, in its order; pressed, disabled and labels mirrored. */
function atlSyncSizes(grp) {
  const src = [...document.querySelectorAll("#size-selector .size-btn")];
  if ([...grp.children].map((b) => b.dataset.size).join() !== src.map((b) => b.dataset.size).join()) {
    grp.innerHTML = src.map((b) => `<button type="button" class="atl-chip atl-sz" data-size="${_esc(b.dataset.size)}">${_esc(b.dataset.size)}</button>`).join("");
  }
  grp.querySelectorAll("button").forEach((b, i) => {
    const o = src[i];
    b.disabled = o.disabled || o.getAttribute("aria-disabled") === "true"; // out of stock, as today
    b.setAttribute("aria-pressed", String(o.dataset.size === selectedSize));
    b.setAttribute("aria-label", CT("cfg.sizeN", "Размер {size}").replace("{size}", o.dataset.size));
  });
}

// ── LOOM-312: upload, low-quality and 3D messages in the strip; toasts ──
// A message takes the strip (atlStripMode "msg") with one chip that fixes it:
// "load" (spinner, role=status, Bekor qilish), "err" (alert look, role=alert,
// Qayta urinish) and "low" (role=status, Kichik 10 sm). err and low go on the
// next tap anywhere outside the strip; load ends when the upload does. The
// toast is one persistent polite live region under the top row.
const _ATL_ALERT = "M12 4 2.5 20h19L12 4ZM12 10v5M12 17.6v.2";
let _atlMsg = null;     // { kind, key, fb, btn: [key, fb], run, el? }
let _atlUpSeq = 0;      // the upload the strip waits for; any other read is ignored
let _atlUpBusy = null;  // the buy buttons the upload disabled
let _atlToastT = 0, _atlToastSeq = 0;

function atlMsg(kind, key, fb, btn, run, el) {
  _atlMsg = kind ? { kind, key, fb, btn, run, el } : null;
  atlSyncStrip();
}

function atlMsgRun() {
  const m = _atlMsg;
  if (!m) return;
  const chip = document.activeElement && document.activeElement.closest && document.activeElement.closest("#atl-strip");
  if (m.kind !== "load") atlMsg(null);
  m.run();
  // The chip is gone with the message: a keyboard user lands on Rasm.
  if (chip && !document.activeElement.closest("#atl-strip:not([hidden]) .atl-grp:not([hidden])")) {
    const img = document.getElementById("atl-image");
    if (img && img.offsetParent) img.focus();
  }
}

function atlSyncMsg(strip, on) {
  const m = on ? _atlMsg : null;
  strip.classList.toggle("msg", !!m);
  strip.classList.toggle("err", !!m && m.kind === "err");
  if (!m) { strip.removeAttribute("role"); strip.removeAttribute("aria-busy"); return; }
  const role = m.kind === "err" ? "alert" : "status";
  const t = strip.querySelector(".atl-msg-t");
  const text = CT(m.key, m.fb);
  if (strip.getAttribute("role") !== role) {
    strip.setAttribute("role", role);
    t.textContent = ""; // the role first, then the words, so the change is announced
  }
  if (t.textContent !== text) setTimeout(() => { if (_atlMsg === m) t.textContent = CT(m.key, m.fb); }, 50);
  strip.setAttribute("aria-busy", String(m.kind === "load"));
  const ic = strip.querySelector(".atl-msg-ic");
  const icon = m.kind === "load" ? '<i class="atl-spin"></i>' : _ATL_SVG(_ATL_ALERT, 20);
  if (ic.dataset.k !== m.kind) { ic.dataset.k = m.kind; ic.innerHTML = icon; }
  const b = strip.querySelector('[data-act="msg"]');
  b.setAttribute("data-i18n", m.btn[0]);
  b.textContent = CT(m.btn[0], m.btn[1]);
}

/** The picker again, for the same purpose (new layer or replace) as the refused file. */
function atlRepick() {
  const fi = document.getElementById("logo-file-input");
  if (fi) { fi.value = ""; fi.click(); }
}

function atlUpStart() {
  atlMsg("load", "cfg.uploading", "Загружаем картинку…", ["cfg.cancel", "Отмена"], atlUpCancel);
  if (!_atlUpBusy) {
    _atlUpBusy = ["btn-place-order", "btn-add-to-cart"].map((id) => document.getElementById(id)).filter((b) => b && !b.disabled);
    _atlUpBusy.forEach((b) => { b.disabled = true; });
  }
  document.documentElement.classList.add("atl-up"); // hides the empty "Dizayn qo'shish" under the block
  const ph = document.getElementById("atl-up-ph");
  const r = flatMode && _flatCv && _flatRect;
  if (!ph || !r) return;
  // A block in the middle of the print area, where the image lands.
  const cr = _flatCv.getBoundingClientRect();
  const w = Math.round(Math.min(_flatRect.w * 0.5, _flatRect.h * 0.4)), h = Math.round(w * 1.2);
  ph.style.width = w + "px";
  ph.style.height = h + "px";
  ph.style.transform = `translate(${Math.round(cr.left + _flatRect.x + (_flatRect.w - w) / 2)}px, ${Math.round(cr.top + _flatRect.y + (_flatRect.h - h) / 2)}px)`;
  ph.hidden = false;
}

function atlUpEnd() {
  if (_atlUpBusy) { _atlUpBusy.forEach((b) => { b.disabled = false; }); _atlUpBusy = null; }
  document.documentElement.classList.remove("atl-up");
  const ph = document.getElementById("atl-up-ph");
  if (ph) ph.hidden = true;
  if (_atlMsg && _atlMsg.kind === "load") atlMsg(null);
}

/** Bekor qilish: nothing is placed, and the read still running is ignored when it ends. */
function atlUpCancel() {
  _atlUpSeq++;
  atlUpEnd();
}

// undo: the delete toast keeps today's Undo button and its 6 s (showUndoToast).
function atlToast(message, type, undo) {
  const t = document.getElementById("atl-toast");
  if (!t) return;
  clearTimeout(_atlToastT);
  const err = type === "error";
  _atlToastSeq++;
  t.classList.toggle("err", err);
  t.classList.toggle("undo", !!undo);
  t.querySelector("span").textContent = message;
  t.classList.remove("show");
  void t.offsetWidth; // the newer toast replaces the older one with its own entrance
  t.classList.add("show");
  if (!err) _atlToastT = setTimeout(atlToastHide, undo ? 6000 : 2000);
}

function atlToastHide() {
  const t = document.getElementById("atl-toast");
  if (!t || !t.classList.contains("show")) return;
  clearTimeout(_atlToastT);
  t.classList.remove("show");
  const seq = _atlToastSeq;
  setTimeout(() => { if (seq === _atlToastSeq) t.querySelector("span").textContent = ""; }, 200);
}

function bindAtelyeMsg() {
  document.querySelector("#atl-toast button").addEventListener("click", () => { atlToastHide(); performUndo(); });
  // The next tap anywhere ends an error toast and a strip error or hint
  // (the strip's own chip runs first: it is inside the strip).
  document.addEventListener("pointerdown", (e) => {
    if (!_atl()) return;
    const t = document.getElementById("atl-toast");
    if (t && t.classList.contains("err")) atlToastHide();
    if (_atlMsg && _atlMsg.kind !== "load" && !e.target.closest("#atl-strip")) atlMsg(null);
  }, true);
}

// ── LOOM-313: the text bar on the keyboard ──
// One bar on the visual viewport's bottom edge (the keyboard top): the field
// and Tayyor, then font, B, I and colour. Each control feeds today's text
// control (#text-content-input, #font-family-select, #btn-bold, #btn-italic,
// #text-color-picker), so today's handlers change the layer. While it is open
// html.atl-typing puts the rail, strip, tag, corner buttons and action bar away
// (the outline stays), and the 2D editor slides up so the layer stays above
// the bar. Tayyor, Enter, Esc or a tap on the garment close it; the layer
// stays selected. Without visualViewport the bar sits on the bottom edge.
let _atlKb = false;
let _atlKbDy = 0; // how far the editor is slid up, px

function atlKbHtml() {
  const lab = (k, fb) => `data-i18n-attr="aria-label:${k}" aria-label="${_esc(CT(k, fb))}"`;
  return `<div class="atl-kb" id="atl-kb" data-ov role="group" ${lab("cfg.layerText", "Текст")} hidden>` +
    '<div class="atl-kb-r">' +
      '<input type="text" id="atl-tin" name="print-text" class="atl-kb-in" enterkeyhint="done" autocomplete="off" spellcheck="false" aria-describedby="atl-kb-err"' +
        ` data-i18n-attr="aria-label:cfg.layerText;placeholder:cfg.textPlaceholder" aria-label="${_esc(CT("cfg.layerText", "Текст"))}" placeholder="${_esc(CT("cfg.textPlaceholder", "Введите текст…"))}" />` +
      `<button type="button" class="atl-kb-done" data-act="done" data-i18n="cfg.done">${CT("cfg.done", "Готово")}</button>` +
    "</div>" +
    '<p class="atl-kb-err" id="atl-kb-err" role="alert" hidden></p>' +
    '<div class="atl-kb-r">' +
      `<button type="button" id="atl-kfont" class="atl-chip atl-fbtn" aria-haspopup="dialog" aria-expanded="false"><span>Arial</span>${_ATL_SVG("M6 9l6 6 6-6", 15)}</button>` +
      `<button type="button" class="atl-chip atl-ico atl-kb-b" data-act="bold" aria-pressed="false" ${lab("cfg.bold", "Жирный")}>B</button>` +
      `<button type="button" class="atl-chip atl-ico atl-kb-i" data-act="italic" aria-pressed="false" ${lab("cfg.italic", "Курсив")}>I</button>` +
      `<input type="color" id="atl-kcolor" class="atl-dot" value="#000000" ${lab("cfg.textColor", "Цвет текста")} />` +
    "</div></div>";
}

/** Opens the bar on the selected text layer. err: the empty-text look (cart refused). */
function atlTextOpen(err) {
  const el = selectedElement();
  if (!_atl() || !el || el.type !== "text") return false;
  if (_atlD()) return atdTextFocus(err); // PRD-218: the field in the bar under the print
  if (_atlSh) atlSheetClose(false);
  if (!flatMode) setFlatMode(true);
  _atlKb = true;
  document.documentElement.classList.add("atl-typing");
  document.getElementById("atl-kb").hidden = false;
  atlKbSync(el);
  atlKbErr(!!err);
  // Focus inside the tap itself: iOS opens the keyboard for no other focus.
  document.getElementById("atl-tin").focus({ preventScroll: true });
  atlSyncStrip(); // hides the corner buttons and places the bar (atlSyncSel)
  return true;
}

/** Closes the bar; the layer stays selected. focus: to the selection (keyboard users). */
function atlTextClose(focus = true) {
  if (!_atlKb) return;
  _atlKb = false;
  const tin = document.getElementById("atl-tin");
  if (document.activeElement === tin) tin.blur(); // the keyboard goes
  atlKbErr(false);
  const bar = document.getElementById("atl-kb");
  bar.hidden = true;
  bar.style.transform = "";
  document.documentElement.classList.remove("atl-typing");
  const ed = document.getElementById("flat-editor");
  if (ed) ed.style.transform = "";
  _atlKbDy = 0;
  atlSyncStrip();
  const hand = document.getElementById("atl-hand");
  if (focus && hand && !hand.hidden) hand.focus({ preventScroll: true });
}

/** The bar's controls show the layer. */
function atlKbSync(el) {
  const tin = document.getElementById("atl-tin");
  const v = el.placeholder ? "" : el.content;
  if (tin.value !== v) tin.value = v;
  fontBtnsSync(el.font);
  document.getElementById("atl-kcolor").value = el.color;
  document.querySelector("#atl-kb .atl-kb-b").setAttribute("aria-pressed", String(!!el.bold));
  document.querySelector("#atl-kb .atl-kb-i").setAttribute("aria-pressed", String(!!el.italic));
}

function atlKbErr(on) {
  const tin = document.getElementById("atl-tin");
  const p = document.getElementById("atl-kb-err");
  tin.classList.toggle("is-err", on);
  if (on) tin.setAttribute("aria-invalid", "true");
  else tin.removeAttribute("aria-invalid");
  p.hidden = !on;
  const text = on ? CT("cfg.untouchedTextCart", "Введите текст или удалите этот текстовый слой, чтобы добавить товар в корзину.") : "";
  if (p.textContent !== text) p.textContent = text;
  atlKbPlace(); // the bar's height changed
}

/** The bar on the visual viewport's bottom edge; the editor slides the layer above it. */
function atlKbPlace() {
  const bar = document.getElementById("atl-kb");
  if (!_atlKb || !bar) return;
  const vv = window.visualViewport;
  const lift = vv ? Math.max(0, Math.round(window.innerHeight - vv.offsetTop - vv.height)) : 0;
  bar.style.transform = lift ? `translateY(${-lift}px)` : "";
  bar.classList.toggle("up", lift > 0); // no home-indicator inset over a keyboard
  const ed = document.getElementById("flat-editor");
  const el = _flatActiveEl();
  const b = el && _flatCv && _flatBoxes[el.id];
  if (!ed || !b) return;
  // Measured as if not slid, so a re-run lands on the same place.
  const cr = _flatCv.getBoundingClientRect();
  const ys = _flatCorners(b, ATL_SEL_PAD, ATL_SEL_MIN).map((p) => cr.top + _atlKbDy + p.y);
  const top = document.getElementById("atl-top");
  const lo = Math.max(vv ? vv.offsetTop : 0, top ? top.getBoundingClientRect().bottom : 0) + 4;
  const hi = bar.getBoundingClientRect().top - 8;
  // Up until the layer's bottom clears the bar, never past its top under the top row.
  const dy = Math.round(Math.max(0, Math.min(Math.max(...ys) - hi, Math.min(...ys) - lo)));
  if (dy === _atlKbDy) return;
  _atlKbDy = dy;
  ed.style.transform = dy ? `translateY(${-dy}px)` : "";
}

function bindAtelyeKb() {
  const bar = document.getElementById("atl-kb");
  const tin = document.getElementById("atl-tin");
  tin.addEventListener("input", () => {
    const o = document.getElementById("text-content-input");
    if (!o) return;
    o.value = tin.value;
    o.dispatchEvent(new Event("input"));
    if (tin.value.trim()) atlKbErr(false);
  });
  tin.addEventListener("keydown", (e) => {
    if (e.isComposing) return; // an IME is still choosing
    if (e.key === "Enter") { e.preventDefault(); atlTextClose(); } // Esc: the bar's own handler
  });
  // B, I and Tayyor keep the focus in the field, so the keyboard stays up.
  bar.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.act === "done") return atlTextClose();
    const o = document.getElementById(b.dataset.act === "bold" ? "btn-bold" : "btn-italic");
    if (o) o.click();
    const el = selectedElement();
    if (el) atlKbSync(el);
  });
  bar.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); atlTextClose(); } });
  const feed = (id, origId, type) => document.getElementById(id).addEventListener(type, (e) => {
    const o = document.getElementById(origId);
    if (!o) return;
    o.value = e.target.value;
    o.dispatchEvent(new Event(type));
  });
  feed("atl-kcolor", "text-color-picker", "input");
  // A tap on the garment closes the bar and is used up: the layer stays
  // selected. Window capture runs before the editor's own handlers.
  window.addEventListener("pointerdown", (e) => {
    if (!_atlKb || bar.contains(e.target)) return;
    if (e.target.closest && e.target.closest("#flat-editor, #three-container")) {
      e.preventDefault();
      e.stopPropagation();
      atlTextClose(false);
    } else {
      atlTextClose(false); // the top row: its own tap runs too
    }
  }, true);
  const vv = window.visualViewport;
  if (vv) { vv.addEventListener("resize", atlKbPlace); vv.addEventListener("scroll", atlKbPlace); }
  window.addEventListener("resize", atlKbPlace);
}

/** The previous page, or the catalogue when the page was opened directly (OPEN-3). */
function atlBack() {
  if (_atlHasPrev()) history.back();
  else location.href = "catalog.html";
}

/** Did the visitor come here from another page of the site? */
function _atlHasPrev() {
  let sameSite = false;
  try { sameSite = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch (e) { /* bad referrer */ }
  return sameSite && history.length > 1;
}

// ── LOOM-400: the canvas flow on the phone (canvas Main, M02–M05, L401–L404) ──
// Below 901px the Atelye shell runs as three steps under one header (Orqaga /
// ✕, the step title, a four-part progress bar, Savat with its count):
// "Rang va o'lcham" (size wheel, colours) → "Dizayn" (Rasm, Matn) →
// "3D ko'rish" (the 2D fades into the 3D, Miqdor wheel, Jami), then Savat.
// One card holds the step's two cells and one button drives it: "Keyingisi",
// "Avval rasm yoki matn qo'shing" (disabled), "Savatga qo'shish", "Savatga
// o'tish". Hozir sotib olish is not on the phone (founder 2026-12-19). The
// rail, colour stack, strip and action bar give way to it (cfg-atelye.css,
// html.cfm); the 2D editor, the corner buttons, the text bar and the sheets
// stay. Every control runs the function the rail ran. Inside Telegram the
// MainButton is this button (tmaSync).
const CFM_STAGES = [
  ["cfm.stColor", "Цвет и размер"],
  ["cfg.stepDesign", "Дизайн"],
  ["cfm.st3d", "3D-просмотр"],
  ["cfm.stCart", "Корзина"],
];
const CFM_ROW = 40, CFM_FOCUS = 104, CFM_WH = 248; // the wheel: row height, focus row top, box height
const _CFM_IC = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  bag: '<path d="M5 8h14l-1 12H6zM9 8V7a3 3 0 016 0v1"/>',
  bagAdd: '<path d="M5 8h14l-1 12H6zM9 8V7a3 3 0 016 0v1M12 11v6M9 14h6"/>',
  check: '<path d="M4 12l5 5L20 6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M3 18l6-5 4 3 3-2 5 4"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  turn: '<ellipse cx="12" cy="12" rx="10" ry="4"/><path d="M18 8.5l3 .5-1 3"/>',
  swap: '<path d="M7 7h11l-3-3M17 17H6l3 3"/>',
};
const _cfmSvg = (k, w, sw) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="${sw || 2}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${_CFM_IC[k]}</svg>`;
let _cfm = null; // { step, last, qty, busy, wheel, move } once built

/** The canvas flow applies now (phone Atelye layout). */
function cfmOn() { return !!_cfm && _atl() && !_atlD(); }

function cfmHtml() {
  const span = (k, fb) => `<span data-i18n="${k}">${CT(k, fb)}</span>`;
  return '<div class="cfm-top" id="cfm-top" data-ov>' +
      `<button type="button" class="cfm-back" id="cfm-back">${_cfmSvg("close", 20, 2.4)}</button>` +
      `<nav class="cfm-prog" data-i18n-attr="aria-label:cfm.progress" aria-label="${_esc(CT("cfm.progress", "Шаги"))}">` +
        `<span class="cfm-title" aria-live="polite"><i class="cfm-ok" aria-hidden="true">${_cfmSvg("check", 10, 3.6)}</i><span id="cfm-title"></span></span>` +
        '<span class="cfm-segs">' + CFM_STAGES.map((_, i) => `<button type="button" class="cfm-seg" data-i="${i}"><i><b></b></i></button>`).join("") + "</span>" +
      "</nav>" +
      `<button type="button" class="cfm-cart" id="cfm-cart">${_cfmSvg("bag", 22, 1.9)}<b class="cfm-n" id="cfm-n" aria-hidden="true" hidden></b></button>` +
    "</div>" +
    // LOOM-405: Old / Orqa under the header (desktop's control, canvas W105).
    `<div class="cfm-face" id="cfm-face" role="group" data-ov data-i18n-attr="aria-label:cfm.side" aria-label="${_esc(CT("cfm.side", "Сторона"))}" hidden>` +
      [["front", "cfg.viewFront", "Перед"], ["back", "cfg.viewBack", "Зад"]].map(([v, k, fb]) =>
        `<button type="button" data-view="${v}" aria-pressed="false">${span(k, fb)}<i aria-hidden="true"></i></button>`).join("") +
    "</div>" +
    `<button type="button" class="cfm-move" id="cfm-move" data-ov hidden>${_cfmSvg("swap", 16, 2.2)}<span></span></button>` +
    `<span class="cfm-360" id="cfm-360" data-ov hidden>${_cfmSvg("turn", 16)}${span("cfm.turn", "Покрутите на 360°")}</span>` +
    // One line over the card: the garment and its price, the templates, then what is being bought.
    '<div class="cfm-line" id="cfm-line" data-ov>' +
      `<button type="button" class="cfm-gar" id="cfm-gar" aria-haspopup="dialog" aria-expanded="false"><b></b> <span></span>${_ATL_SVG("M9 6l6 6-6 6", 16)}</button>` +
      `<button type="button" class="cfm-tpl" id="cfm-tpl" data-i18n="cfg.fromTemplate">${CT("cfg.fromTemplate", "Или начните с готового шаблона")}</button>` +
      '<p class="cfm-what" id="cfm-what"></p>' +
    "</div>" +
    '<section class="cfm-card" id="cfm-card" data-ov><div class="cfm-strip" id="cfm-strip">' +
      '<div class="cfm-pane" data-p="0">' +
        `<button type="button" class="cfm-cell" id="cfm-size" aria-haspopup="listbox" aria-expanded="false">${span("cfg.size", "Размер")}<b class="cfm-v" id="cfm-size-v"></b></button>` +
        `<div class="cfm-cell cfm-cols" id="cfm-cols" role="radiogroup"></div>` +
      "</div>" +
      '<div class="cfm-pane" data-p="1">' +
        `<button type="button" class="cfm-cell cfm-add" id="cfm-img" aria-pressed="false"><b>${_cfmSvg("image", 18, 1.9)}${span("cfg.railImage", "Картинка")}</b><span class="cfm-h"></span></button>` +
        `<button type="button" class="cfm-cell cfm-add" id="cfm-txt" aria-pressed="false"><b>${_cfmSvg("text", 18, 1.9)}${span("cfg.addText", "Текст")}</b><span class="cfm-h"></span></button>` +
      "</div>" +
      '<div class="cfm-pane" data-p="2">' +
        `<button type="button" class="cfm-cell" id="cfm-qty" aria-haspopup="listbox" aria-expanded="false">${span("cfm.qty", "Количество")}<b class="cfm-v" id="cfm-qty-v">1</b></button>` +
        `<div class="cfm-cell">${span("cfg.total", "Итого")}<b class="cfm-sum" id="cfm-total"></b></div>` +
      "</div>" +
    "</div></section>" +
    '<button type="button" class="cfm-cta" id="cfm-cta" data-ov><i class="cfm-shine" aria-hidden="true"></i>' +
      `<span class="cfm-ic cfm-ic-bag">${_cfmSvg("bagAdd", 22)}</span><span class="cfm-ic cfm-ic-ok">${_cfmSvg("check", 20, 2.6)}</span>` +
      `<span id="cfm-cta-t"></span><span class="cfm-ic cfm-ic-go">${_cfmSvg("arrow", 20, 2.4)}</span></button>` +
    '<div class="cfm-shade" id="cfm-shade" aria-hidden="true" hidden></div>' +
    '<div class="cfm-wheel" id="cfm-wheel" role="listbox" tabindex="0" hidden><i class="cfm-wf" aria-hidden="true"></i><div class="cfm-rows"></div><i class="cfm-wg" aria-hidden="true"></i></div>' +
    // Beside the size wheel: what to do, and the size table.
    `<div class="cfm-wa" id="cfm-wa" data-ov hidden><b>${span("cfm.sizeHint", "Нажмите на размер")}</b>` +
      `<button type="button" id="cfm-table" aria-haspopup="dialog" aria-expanded="false">${span("cfg.sizeTable", "Таблица размеров")}</button></div>` +
    '<div class="cfm-flash" id="cfm-flash" aria-hidden="true" hidden></div>';
}

function bindCfm(studio) {
  if (!atelyeEnabled() || _cfm) return;
  _cfm = { step: 0, last: null, qty: 1, busy: false, wheel: null };
  studio.insertAdjacentHTML("beforeend", cfmHtml());
  const $ = (id) => document.getElementById(id);
  $("cfm-back").addEventListener("click", cfmBack);
  $("cfm-cart").addEventListener("click", () => window.LOOM_CART && window.LOOM_CART.open());
  $("cfm-top").addEventListener("click", (e) => {
    const b = e.target.closest(".cfm-seg");
    if (b && !b.disabled) cfmGo(+b.dataset.i);
  });
  $("cfm-size").addEventListener("click", () => cfmWheelOpen("size"));
  $("cfm-qty").addEventListener("click", () => cfmWheelOpen("qty"));
  $("cfm-gar").addEventListener("click", (e) => atlSheetOpen("garment", e.currentTarget));
  $("cfm-tpl").addEventListener("click", () => tplPickOpen(false));
  $("cfm-cols").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b && !b.disabled) selectShirtColor(b.dataset.hex, null);
  });
  $("cfm-img").addEventListener("click", () => cfmAdd("image"));
  $("cfm-txt").addEventListener("click", () => cfmAdd("text"));
  $("cfm-cta").addEventListener("click", () => cfmCta());
  $("cfm-shade").addEventListener("click", cfmWheelClose);
  $("cfm-table").addEventListener("click", (e) => atlSheetOpen("size", e.currentTarget)); // over the wheel, which waits under it
  $("cfm-wa").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); cfmWheelClose(); } });
  $("cfm-face").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) cfmFace(b.dataset.view);
  });
  $("cfm-move").addEventListener("click", cfmMove);
  bindCfmWheel($("cfm-wheel"));
  window.addEventListener("loom:cart", cfmSyncCart);
  window.addEventListener("loom:langchange", () => { cfmBuildColors(); cfmSync(); });
  // Back from the cart page (bfcache): the step and the count are as left.
  window.addEventListener("pageshow", (e) => { if (e.persisted) { cfmSyncCart(); cfmSync(); } });
  cfmBuildColors();
  cfmSyncCart();
  cfmHub(studio);
}

/** The step's colours: the first five of the product, as the colour stack had. */
function cfmBuildColors() {
  const box = document.getElementById("cfm-cols");
  if (!box) return;
  const list = SHIRT_COLORS.slice(0, ATL_MAX_COLORS);
  box.setAttribute("aria-label", CT("cfg.colorChoice", "Выбор цвета"));
  box.style.setProperty("--n", list.length);
  box.innerHTML = list.map((def) =>
    `<button type="button" role="radio" class="cfm-sw" data-hex="${_esc(def.hex)}" aria-label="${_esc(colorLabel(def))}"${def.available === false ? " disabled" : ""}><i style="background:${_esc(def.hex)}"></i></button>`).join("");
  cfmSync();
}

function _cfmHas(type) {
  return ["front", "back"].some((v) => elementsOf(v).some((e) => e.type === type && !e.placeholder)); // the sample text is not a design
}
function _cfmReady(step) {
  if (step === 1 && _tpl && _tpl.id) return tplReady(); // LOOM-401
  if (step === 1) return _blankOnly || _cfmHas("image") || _cfmHas("text");
  return true;
}
function _cfmMoney(n) { return priceText(n) + " " + CT("cfg.currency", "сум"); }

/** The button's label and look for the current step. */
function cfmCtaState() {
  const s = _cfm.step;
  if (s === 3) return { label: CT("cfm.toCart", "Перейти в корзину"), kind: "done", on: true };
  if (s === 2) return { label: _tpl && _tpl.pair ? CT("tpl.addPair", "В корзину · 2 шт.") : CT("cfg.addToBag", "Добавить в корзину"), kind: "cart", on: !_cfm.busy };
  if (_tpl && _tpl.id) return tplCtaState(s); // LOOM-401
  if (!_cfmReady(s)) return { label: CT("cfm.needDesign", "Добавьте картинку или текст"), kind: "off", on: false };
  return { label: CT("cfm.next", "Далее"), kind: "next", on: true };
}

function cfmSync() {
  if (!_cfm) return;
  const root = document.documentElement;
  const on = cfmOn();
  root.classList.toggle("cfm", on);
  if (!on) return;
  const s = _cfm.step;
  const cur = s === 3 ? 4 : s; // "Savat" only once the item is in it
  const title = document.getElementById("cfm-title");
  root.classList.toggle("cfm-done", cur === 4);
  title.textContent = cur === 4 ? CT("cart.added", "Добавлено в корзину") : CT(CFM_STAGES[cur][0], CFM_STAGES[cur][1]);
  document.querySelectorAll(".cfm-seg").forEach((b, i) => {
    const done = i < cur, now = i === cur;
    b.dataset.st = done ? "done" : now ? "now" : "todo";
    b.disabled = !(done && i <= 2);
    b.setAttribute("aria-label", CT(CFM_STAGES[i][0], CFM_STAGES[i][1]) +
      (done ? " — " + CT("cfm.stDone", "выполнено") : now ? " — " + CT("cfm.stNow", "текущий шаг") : ""));
  });
  const back = document.getElementById("cfm-back");
  const leave = s === 0;
  if (back.dataset.leave !== String(leave)) {
    back.dataset.leave = String(leave);
    back.innerHTML = leave ? _cfmSvg("close", 20, 2.4) : _cfmSvg("back", 20, 2.4);
  }
  back.setAttribute("aria-label", leave ? CT("cfm.toShop", "Вернуться в магазин") : CT("cfg.back", "Назад"));
  document.getElementById("cfm-strip").style.transform = `translateX(${-248 * Math.min(2, s)}px)`;
  document.querySelectorAll(".cfm-pane").forEach((p) => {
    const mine = +p.dataset.p === Math.min(2, s);
    p.inert = !mine;
    p.setAttribute("aria-hidden", String(!mine));
  });
  document.getElementById("cfm-card").setAttribute("aria-label", CT(CFM_STAGES[Math.min(2, s)][0], CFM_STAGES[Math.min(2, s)][1]));
  document.getElementById("cfm-360").hidden = s < 2;
  cfmSyncFace();
  cfmSyncLine(s);
  // Step 1: size (none until chosen) and colour.
  document.getElementById("cfm-size-v").textContent = selectedSize || "—";
  document.getElementById("cfm-size").setAttribute("aria-label", CT("cfg.size", "Размер") + ": " + (selectedSize || CT("cfg.noSize", "размер не выбран")));
  const hex = String(designState.shirtColor || "").toUpperCase();
  document.querySelectorAll("#cfm-cols .cfm-sw").forEach((b) => b.setAttribute("aria-checked", String(String(b.dataset.hex).toUpperCase() === hex)));
  // Step 2: what is on the garment.
  [["cfm-img", "image", "cfm.imgHint", "PNG, JPG"], ["cfm-txt", "text", "cfm.textHint", "Свой текст"]].forEach(([id, type, k, fb]) => {
    const b = document.getElementById(id);
    const has = _cfmHas(type);
    b.setAttribute("aria-pressed", String(has));
    b.disabled = _blankOnly;
    b.querySelector(".cfm-h").textContent = has ? CT("cfm.added", "✓ Добавлено") : CT(k, fb);
  });
  // Step 3: quantity and total.
  document.getElementById("cfm-qty-v").textContent = String(_cfm.qty);
  document.getElementById("cfm-qty").setAttribute("aria-label", CT("cfm.qty", "Количество") + ": " + _cfm.qty);
  document.getElementById("cfm-total").textContent = _cfmMoney(currentUnitPrice() * _cfm.qty * (_tpl && _tpl.pair ? 2 : 1));
  if (_tpl && _tpl.id) tplCells(); // LOOM-401: Rasm n / 8 | Matn, or Print eni | Tomon
  // The button.
  const st = cfmCtaState();
  const cta = document.getElementById("cfm-cta");
  cta.dataset.kind = st.kind;
  cta.disabled = !st.on;
  cta.classList.toggle("busy", _cfm.busy);
  document.getElementById("cfm-cta-t").textContent = st.label;
  tplSync();
  tmaSync();
}

/** The line over the card, per step. */
function cfmSyncLine(s) {
  const $ = (id) => document.getElementById(id);
  const gar = $("cfm-gar"), what = $("cfm-what");
  const name = currentProduct ? productName(currentProduct) : CT("cfg.changeGarment", "Сменить товар");
  const price = currentProduct ? _cfmMoney(currentUnitPrice()) : "";
  gar.hidden = s !== 0;
  gar.children[0].textContent = name;
  gar.children[1].textContent = price;
  gar.setAttribute("aria-label", [name, price].filter(Boolean).join(" ") + ", " + CT("cfg.changeGarment", "Сменить товар"));
  $("cfm-tpl").hidden = s !== 1 || _blankOnly || !!(_tpl && _tpl.id) || _viewHasContent("front") || _viewHasContent("back");
  what.hidden = s < 2;
  const f = _viewHasPrint("front"), b = _viewHasPrint("back");
  what.textContent = [selectedSize, getColorName(designState.shirtColor),
    f && b ? CT("cfm.printBoth", "принт с двух сторон") : f ? CT("cfm.printFront", "принт спереди") : b ? CT("cfm.printBack", "принт сзади") : ""]
    .filter(Boolean).join(" · ");
}

function cfmSyncCart() {
  const n = (((window.LOOM_CART && window.LOOM_CART.state) || {}).items || []).reduce((a, i) => a + (i.quantity || 1), 0);
  const b = document.getElementById("cfm-n");
  if (!b) return;
  b.hidden = !n;
  b.textContent = n > 9 ? "9+" : String(n);
  document.getElementById("cfm-cart").setAttribute("aria-label", n ? CT("cfm.cartN", "Корзина: {n} шт.").replace("{n}", n) : CT("cfm.stCart", "Корзина"));
}

/** Go to a step: 2 shows the 3D (the 2D fades out), 0 and 1 the 2D editor. */
function cfmGo(step) {
  if (!_cfm || step === _cfm.step) return;
  cfmWheelClose(true);
  if (_tpl && _tpl.id && _cfm.step === 1) { _tpl.view = "print"; _tpl.sel = null; tplPlace(); } // LOOM-401
  const root = document.documentElement;
  const from = _cfm.step;
  _cfm.step = step;
  if (step === 2) {
    trackStep("cfg_preview_3d");
    const view = designState.activeView, sel = selectedElement() || elementsOf(view).slice(-1)[0];
    if (from === 1) _cfm.last = sel ? { view, id: sel.id } : null; // selected again on the way back
    selectElement(null);
    if (flatMode) {
      root.classList.add("cfm-to3d"); // the 2D fades and shrinks a little
      setTimeout(() => {
        if (_cfm.step < 2) return root.classList.remove("cfm-to3d");
        const other = view === "front" ? "back" : "front";
        if (!_viewHasPrint(view) && _viewHasPrint(other)) setActiveView(other); // never open on the empty side
        setFlatMode(false);
        root.classList.remove("cfm-to3d");
      }, 260);
    }
  } else if (step < 2) {
    if (!flatMode) setFlatMode(true);
    const last = step === 1 && from >= 2 && !(_tpl && _tpl.id) && _cfm.last;
    if (last && elementById(last.id, last.view)) {
      if (designState.activeView !== last.view) setActiveView(last.view);
      selectElement(last.id);
    }
  }
  cfmSync();
}

function cfmBack() {
  if (!_cfm) return;
  if (_cfm.step === 0) return atlBack();
  cfmGo(_cfm.step - 1);
}

/** The one button. Returns the add-to-cart promise on step 3. */
function cfmCta() {
  const s = _cfm.step;
  if (_cfm.busy) return;
  if (s === 0) {
    if (!selectedSize) return cfmWheelOpen("size"); // no size by default: the wheel asks
    if (_tpl && _tpl.pair) return _tpl.cur ? tplSwitch(0).then(() => cfmGo(1)) : tplSwitch(1); // LOOM-401: each tee's size and colour
    return cfmGo(1);
  }
  if (s === 1 && _tpl && _tpl.id) return tplNext(); // LOOM-401
  if (s === 1) { if (_cfmReady(1) && !atlAskText()) cfmGo(2); return; }
  if (s === 3) return window.LOOM_CART && window.LOOM_CART.open();
  return cfmAddToCart();
}

async function cfmAddToCart() {
  if (!selectedSize) { cfmGo(0); return cfmWheelOpen("size"); }
  trackStep("cfg_cart");
  _cfm.busy = true;
  cfmSync();
  let added = false;
  try {
    added = await addToCart({ quantity: _cfm.qty, onAdded: () => { added = true; } });
  } finally {
    _cfm.busy = false;
    cfmSync();
  }
  if (added) cfmAdded();
  return added;
}

/** "Savatga qo'shish" landed: the screen flashes and the cart opens. */
function cfmAdded() {
  const flash = document.getElementById("cfm-flash");
  const calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  flash.hidden = false;
  flash.classList.remove("go");
  void flash.offsetWidth;
  flash.classList.add("go");
  setTimeout(() => {
    _cfm.step = 3;
    cfmSync();
    const cart = document.getElementById("cfm-cart");
    cart.classList.remove("bump");
    void cart.offsetWidth;
    cart.classList.add("bump");
  }, calm ? 0 : 170);
  setTimeout(() => { flash.hidden = true; if (window.LOOM_CART) window.LOOM_CART.open(); }, calm ? 200 : 480);
}

/** Rasm / Matn: add one, or bring the one there to the front for editing. */
function cfmAdd(type) {
  if (_blankOnly) return;
  if (_tpl && _tpl.id) return tplCell(type); // LOOM-401
  if (!flatMode) setFlatMode(true);
  const hit = ["front", "back"].map((v) => [v, elementsOf(v).find((e) => e.type === type)]).find((p) => p[1]);
  if (hit) {
    if (designState.activeView !== hit[0]) setActiveView(hit[0]);
    selectElement(hit[1].id);
    if (type === "text") atlTextOpen();
    return;
  }
  if (type === "text") { addTextElement(); return; }
  _pendingLogoIsNew = true; // as the rail's Rasm: always a new layer
  const fi = document.getElementById("logo-file-input");
  if (fi) { fi.value = ""; fi.click(); }
}

// LOOM-405: Old / Orqa on the phone flow. In 2D it turns the garment,
// on 3D ko'rish it turns the model. A flip while a print is selected offers,
// in place, to carry that print to the side now shown, until the customer
// picks something on this side, flips back or changes step.
function cfmFace(view) {
  if (!_cfm || _blankOnly || designState.activeView === view) return;
  const from = designState.activeView;
  const sel = _cfm.step === 1 && flatMode ? selectedElement(from) : null;
  setActiveView(view);
  _cfm.move = sel ? { from, id: sel.id } : null;
  cfmSync();
}

/** The selected print of the other side comes to this side, at the same place. */
function cfmMove() {
  const m = _cfm && _cfm.move;
  _cfm.move = null;
  const to = designState.activeView;
  const src = m && designState[m.from];
  const i = src ? src.elements.findIndex((e) => e.id === m.id) : -1;
  if (i < 0 || m.from === to) return cfmSync();
  markUndo("move");
  const [el] = src.elements.splice(i, 1);
  if (src.selId === el.id) src.selId = null;
  delete _boxes[m.from][el.id];
  designState[to].elements.push(el);
  designState[to].selId = el.id;
  if (el.type === "image") { el._lowDpi = false; checkPrintDpi(el); } // the other side's print area
  drawTexture(m.from);
  syncPanelFromState();
  redrawActive();
  updateViewToggleMarkers();
  showToast(to === "back" ? CT("cfm.movedBack", "Перенесено на спину") : CT("cfm.movedFront", "Перенесено на перед"));
  cfmSync();
  const b = document.querySelector(`#cfm-face [data-view="${to}"]`);
  if (b) b.focus({ preventScroll: true });
}

function cfmSyncFace() {
  const face = document.getElementById("cfm-face");
  // Every step, so the layout never jumps; a template's step 2 has Tomon in its card (LOOM-401).
  const on = !_blankOnly && _cfm.step < 3 && !(_tpl && _tpl.id && _cfm.step === 1);
  face.hidden = !on;
  face.querySelectorAll("button").forEach((b) => {
    const n = elementsOf(b.dataset.view).filter((e) => e.type === "text" ? !!e.content : !!e.img).length;
    b.setAttribute("aria-pressed", String(b.dataset.view === designState.activeView));
    b.lastElementChild.textContent = n ? String(n) : "";
    b.setAttribute("aria-label", b.firstElementChild.textContent + (n ? ", " + CT("cfg.layers", "Слои") + ": " + n : ""));
  });
  const m = _cfm.move;
  const live = on && _cfm.step === 1 && m && m.from !== designState.activeView && !selectedElement() &&
    designState[m.from].elements.some((e) => e.id === m.id);
  if (!live && m) _cfm.move = null;
  const mv = document.getElementById("cfm-move");
  mv.hidden = !live;
  if (live) mv.lastElementChild.textContent = designState.activeView === "back"
    ? CT("cfm.moveBack", "Перенести выбранное на спину") : CT("cfm.moveFront", "Перенести выбранное на перед");
}

// The wheel (canvas M02): a 112 × 248 drum over the cell, the focus row in the
// middle. While a finger is down the rows follow it 1:1; on release they snap
// to the nearest row. Tap a row, scroll, or use the arrow keys; Enter, Esc or
// a tap outside closes it. The quantity keeps the row in focus; a size must be
// tapped (or Enter), and the tap closes the wheel.
function _cfmWheelList(key) {
  if (key === "qty") return Array.from({ length: 20 }, (_, i) => String(i + 1));
  return [...document.querySelectorAll("#size-selector .size-btn")]
    .filter((b) => !b.disabled && b.getAttribute("aria-disabled") !== "true").map((b) => b.dataset.size);
}

function cfmWheelOpen(key) {
  const list = _cfmWheelList(key);
  if (!list.length) return;
  const w = document.getElementById("cfm-wheel");
  const cell = document.getElementById(key === "qty" ? "cfm-qty" : "cfm-size");
  clearTimeout(_cfm.wt);
  const cur = key === "qty" ? String(_cfm.qty) : selectedSize;
  let idx = list.indexOf(cur);
  if (idx < 0) idx = Math.max(0, list.indexOf("M")); // no size yet: the drum starts on M
  _cfm.wheel = { key, list, idx, off: 0, drag: null, acc: 0, cell };
  const cr = cell.getBoundingClientRect(), card = document.getElementById("cfm-card").getBoundingClientRect();
  w.style.left = Math.round(cr.left + cr.width / 2 - 56) + "px";
  w.style.top = Math.round(card.bottom - 9 - CFM_WH) + "px";
  w.setAttribute("aria-label", CT(key === "qty" ? "cfm.qty" : "cfg.size", key === "qty" ? "Количество" : "Размер") + " — " + (key === "qty" ? CT("cfm.wheelHint", "прокрутите, нажмите снаружи, чтобы выбрать") : CT("cfm.sizeHint", "Нажмите на размер")));
  w.querySelector(".cfm-rows").innerHTML = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((k) => `<div role="option" class="cfm-row" data-k="${k}"></div>`).join("");
  w.hidden = false;
  document.getElementById("cfm-shade").hidden = false;
  const wa = document.getElementById("cfm-wa");
  wa.hidden = key !== "size";
  wa.style.left = w.offsetLeft + 120 + "px";
  const top = document.getElementById("cfm-gar").getBoundingClientRect().top || card.top; // above the garment line
  wa.style.bottom = Math.round(window.innerHeight - top + 8) + "px";
  w.classList.remove("out");
  cell.setAttribute("aria-expanded", "true");
  cell.classList.add("open");
  cfmWheelDraw();
  w.focus({ preventScroll: true });
}

function cfmWheelDraw() {
  const W = _cfm.wheel;
  if (!W) return;
  const n = W.list.length, mod = (v) => ((v % n) + n) % n;
  const w = document.getElementById("cfm-wheel");
  w.classList.toggle("drag", !!(W.drag && W.drag.moved));
  w.querySelectorAll(".cfm-row").forEach((r) => {
    const k = +r.dataset.k;
    const dist = Math.min(5, Math.abs(k * CFM_ROW - W.off) / CFM_ROW);
    const top = CFM_FOCUS - k * CFM_ROW + W.off;
    const fs = dist < 0.5 ? 21 : Math.max(13, 17 - dist * 1.1);
    r.style.visibility = W.key === "qty" && !W.list[W.idx + k] ? "hidden" : ""; // nothing past the ends
    r.textContent = W.list[mod(W.idx + k)];
    r.dataset.i = mod(W.idx + k);
    r.setAttribute("aria-selected", String(k === 0));
    r.style.transform = `translateY(${top.toFixed(1)}px) scale(${(fs / 21).toFixed(3)})`;
    r.style.fontWeight = dist < 0.5 ? 800 : 500;
    r.style.opacity = Math.max(0.15, 1 - dist * 0.2).toFixed(2);
  });
}

/** Sizes go round; the quantity stops at 1 and at 20. */
function _cfmWheelAt(W, i) {
  const n = W.list.length;
  return W.key === "qty" ? Math.max(0, Math.min(n - 1, i)) : ((i % n) + n) % n;
}

function cfmWheelStep(d) {
  const W = _cfm.wheel;
  if (!W) return;
  W.idx = _cfmWheelAt(W, W.idx + d);
  W.off = 0;
  cfmWheelDraw();
}

/** Close (now = no animation). The quantity keeps the row in focus; a size is
 *  taken only when it was tapped (or Enter), never from a tap outside. */
function cfmWheelClose(now) {
  const W = _cfm && _cfm.wheel;
  if (!W) return;
  _cfm.wheel = null;
  const v = W.list[W.idx];
  W.cell.setAttribute("aria-expanded", "false");
  W.cell.classList.remove("open");
  if (W.key === "qty") _cfm.qty = +v;
  else if (W.picked && v !== selectedSize) atlPickSize(v);
  const w = document.getElementById("cfm-wheel"), shade = document.getElementById("cfm-shade");
  shade.hidden = true;
  document.getElementById("cfm-wa").hidden = true;
  const calm = now === true || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  if (calm) w.hidden = true;
  else {
    w.classList.add("out");
    _cfm.wt = setTimeout(() => { w.hidden = true; w.classList.remove("out"); }, 250);
  }
  if (now !== true) W.cell.focus({ preventScroll: true });
  cfmSync();
}

function bindCfmWheel(w) {
  w.addEventListener("pointerdown", (e) => {
    const W = _cfm.wheel;
    if (!W) return;
    W.drag = { id: e.pointerId, y0: e.clientY, y: e.clientY, moved: false };
    W.moved = false;
  });
  w.addEventListener("pointermove", (e) => {
    const W = _cfm.wheel, d = W && W.drag;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved) {
      if (Math.abs(e.clientY - d.y0) < 5) return;
      d.moved = true;
      try { w.setPointerCapture(e.pointerId); } catch (_) {}
    }
    W.off += e.clientY - d.y;
    d.y = e.clientY;
    if (W.key === "qty") W.off = Math.max(-CFM_ROW * W.idx - 12, Math.min(CFM_ROW * (W.list.length - 1 - W.idx) + 12, W.off)); // a little give at the ends
    while (W.off >= CFM_ROW / 2) { W.idx = _cfmWheelAt(W, W.idx + 1); W.off -= CFM_ROW; }
    while (W.off <= -CFM_ROW / 2) { W.idx = _cfmWheelAt(W, W.idx - 1); W.off += CFM_ROW; }
    cfmWheelDraw();
  });
  const up = (e) => {
    const W = _cfm.wheel, d = W && W.drag;
    if (!d || d.id !== e.pointerId) return;
    W.drag = null;
    W.moved = d.moved;
    if (!d.moved) return;
    W.off = 0; // snap to the row in focus
    cfmWheelDraw();
  };
  w.addEventListener("pointerup", up);
  w.addEventListener("pointercancel", up);
  w.addEventListener("click", (e) => {
    const W = _cfm.wheel, r = e.target.closest(".cfm-row");
    if (!W || !r || W.moved) return;
    W.idx = +r.dataset.i;
    W.off = 0;
    cfmWheelDraw();
    if (W.key === "size") { W.picked = true; cfmWheelClose(); }
  });
  w.addEventListener("wheel", (e) => {
    const W = _cfm.wheel;
    if (!W) return;
    e.preventDefault();
    W.acc += e.deltaY;
    if (Math.abs(W.acc) >= 40) { cfmWheelStep(W.acc > 0 ? -1 : 1); W.acc = 0; }
  }, { passive: false });
  w.addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp") { e.preventDefault(); cfmWheelStep(1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); cfmWheelStep(-1); }
    else if (e.key === "Tab" && _cfm.wheel && _cfm.wheel.key === "size") return; // on to the size table link
    else if (e.key === "Enter" || e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      if (e.key === "Enter" && _cfm.wheel) _cfm.wheel.picked = true;
      cfmWheelClose();
    }
  });
}

/** Telegram: MainButton is the flow's button. */
function cfmTmaParams() {
  const st = cfmCtaState();
  return {
    text: st.label,
    color: st.kind === "off" ? "#c3c7ce" : st.kind === "done" ? "#14171a" : "#D93529",
    text_color: "#ffffff", is_active: st.on, is_visible: true,
  };
}

// ── L401: "Nima yaratamiz?" (the site menu's "Dizayn yaratish" opens
// configurator.html?hub). Blank garment closes it onto the editor (L402);
// a ready template and the pair set open the templates on the tee (LOOM-401);
// my designs is the account page (LOOM-397).
function cfmHub(studio) {
  const q = new URLSearchParams(location.search);
  if (!q.has("hub") || q.has("slug") || q.has("item")) return;
  try { if (sessionStorage.getItem(PENDING_ART_KEY)) return; } catch (e) { /* private mode */ }
  const tile = (cls, k, fb, inner, attrs) =>
    `<${attrs.href ? "a" : "button type=\"button\""} class="cfm-tile ${cls}" ${attrs.href ? `href="${attrs.href}"` : ""}${attrs.dis ? " disabled" : ""}${attrs.id ? ` id="${attrs.id}"` : ""}>` +
      `<b data-i18n="${k}">${CT(k, fb)}</b>${attrs.sub || ""}${inner}</${attrs.href ? "a" : "button"}>`;
  studio.insertAdjacentHTML("beforeend",
    '<div class="cfm-hub" id="cfm-hub" role="dialog" aria-modal="true" aria-labelledby="cfm-hub-h" tabindex="-1">' +
      `<button type="button" class="cfm-back" id="cfm-hub-x" data-i18n-attr="aria-label:cfm.toShop" aria-label="${_esc(CT("cfm.toShop", "Вернуться в магазин"))}">${_cfmSvg("close", 20, 2.4)}</button>` +
      `<h1 id="cfm-hub-h" data-i18n="cfm.hubTitle">${CT("cfm.hubTitle", "Что создаём?")}</h1>` +
      '<div class="cfm-tiles">' +
        tile("t-blank", "cfm.hubBlank", "Дизайн на чистой одежде",
          '<img alt="" src="images/garments/tee-back-v1.webp" class="i1"><img alt="" src="images/garments/hoodie-front-v1.webp" class="i2">', { id: "cfm-hub-blank" }) +
        tile("t-tpl", "cfm.hubTpl", "Готовый шаблон", '<img alt="" src="images/garments/sweatshirt-front-v1.webp" class="i1">', { href: "configurator.html?slug=tshirt-regular&tpl" }) +
        tile("t-pair", "cfm.hubPair", "Парный комплект",
          '<img alt="" src="images/garments/tee-back-v1.webp" class="i1"><img alt="" src="images/garments/sweatshirt-back-v1.webp" class="i2">',
          { href: "configurator.html?slug=tshirt-regular&tpl&pair=1" }) + // LOOM-401
        tile("t-mine", "atl.cat.ownMine", "Мои дизайны", "", { href: "account.html#designs" }) +
      "</div></div>");
  document.documentElement.classList.add("cfm-hub-on");
  const hub = document.getElementById("cfm-hub");
  modalSet(hub, true);
  window.addEventListener("load", _modalSync); // the site header is built after this
  hub.focus({ preventScroll: true });
  const close = () => {
    modalSet(hub, false);
    hub.remove();
    document.documentElement.classList.remove("cfm-hub-on");
    try { const u = new URL(location.href); u.searchParams.delete("hub"); history.replaceState(null, "", u.toString()); } catch (e) { /* cosmetic */ }
    document.getElementById("cfm-back").focus({ preventScroll: true });
  };
  document.getElementById("cfm-hub-blank").addEventListener("click", close);
  document.getElementById("cfm-hub-x").addEventListener("click", atlBack);
}

// ── LOOM-401: ready templates and the matching pair (canvas Shablon L405,
// S02–S12, J01–J09; desktop W106, W106b). A template is drawn on a canvas
// with ShPrint's layout (a 30 × 40 cm print on a 300 × 400 grid) from the
// customer's photos and words. The finished picture goes on the garment as
// one ordinary image layer (el.tpl), so the upload, the print master, the
// mockups and the cart are today's: no new payload, no backend change.
// The pair is two tees, each with its own colour, size and copy of the
// template; adding to the cart adds both, one line each (tplAddPair).
// Phone: the template replaces step 2's tools (cfm). Desktop: a dialog.
const TPL_PX = { w: 1536, h: 2048 }; // 3:4 inside the 2048 px texture a layer can hold
const TPLS = {
  "only-you": {
    name: "Only You", color: "#FFFFFF",
    slots: [[20, 112, 60, 50], [82, 112, 48, 50], [132, 112, 68, 68], [202, 112, 78, 100], [20, 164, 110, 86], [132, 182, 68, 68], [202, 214, 38, 36], [242, 214, 38, 36]],
    tx: { hl: [20, 10, 260, 97], nm: [20, 256, 126, 14], dt: [20, 271, 126, 14], qt: [148, 272, 132, 30] },
    def: { hl: "ONLY YOU", nm: "ALINA", dt: "06.12.2024", qt: "HAPPINESS IS\nSOMEWHERE NEARBY,\nLOOK AROUND." }, alt: { nm: "AZIZ" },
    k: { hl: 12.5, nm: 3.7, nmT: 86, dtT: 91, hT: 86, iT: 96.3, qT: 91.3 },
  },
  girlfriend: {
    name: "Girlfriend", color: "#000000",
    slots: [[20, 112, 56, 46], [78, 112, 56, 46], [136, 112, 144, 78], [20, 160, 114, 90], [136, 192, 71, 58], [209, 192, 71, 58]],
    tx: { hl: [20, 10, 260, 80], nm: [20, 255, 126, 17], dt: [20, 276, 126, 17], qt: [148, 272, 132, 30] },
    def: { hl: "GIRLFRIEND", nm: "IRISHKA", dt: "12.09.25", qt: "SOME FEELINGS ENDURE\nYEARS BECAUSE THEY WERE\nBORN TO LAST FOREVER" }, alt: { hl: "BOYFRIEND", nm: "AZIZ" },
    k: { hl: 10, nm: 5, nmT: 85.3, dtT: 92.3, hT: 86.3, iT: 99.3, qT: 91 },
  },
  wifey: {
    name: "I ♥ my Wifey", color: "#000000", slots: [],
    tx: { wd: [40, 176, 220, 84], ln: [80, 278, 140, 22] },
    def: { wd: "Wifey", ln: "EST. 2024" }, alt: { wd: "Hubby" },
  },
  "super-hot": {
    name: "Super Hot Girlfriend", color: "#000000", slots: [],
    tx: { a1: [30, 105, 240, 28], a2: [30, 133, 240, 28], who: [30, 162, 240, 28] },
    def: { a1: "SUPER HOT", a2: "BEAUTIFUL", who: "GIRLFRIEND" }, alt: { a1: "SUPER COOL", a2: "HANDSOME", who: "BOYFRIEND" },
  },
};
// Per field: how many characters fit the print (canvas Shablon rule()).
const TPL_RULES = {
  hl: { max: 10, up: 1 }, nm: { max: 12, up: 1 }, dt: { max: 10, date: 1, ph: "06.12.2024" },
  qt: { max: 60, lines: 3, up: 1 }, wd: { max: 8 }, ln: { max: 14, up: 1 },
  a1: { max: 12, up: 1 }, a2: { max: 12, up: 1 }, who: { max: 12, up: 1 },
};
const TPL_ZOOMS = [100, 125, 150];
const TPL_WIDTHS = [30, 28, 20, 10]; // "Print eni" (canvas: 10 / 20 / 28 sm, full size 30)
const TPL_HEART = "M50 88C20 65 0 48 0 26 0 10 12 0 27 0c11 0 19 6 23 15C54 6 62 0 73 0c15 0 27 10 27 26 0 22-20 39-50 62z";
const TPL_ICON = {
  del: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
  rot: '<path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5"/>',
  zoom: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M11 8v6M8 11h6"/>',
  replace: '<path d="M4 8.5h14l-3.5-3.5M20 15.5H6l3.5 3.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  width: '<path d="M5 19 19 5M13 5h6v6M11 19H5v-6"/>',
};
const _tplSvg = (k, w) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TPL_ICON[k] || _CFM_IC[k]}</svg>`;

// var, not let: paintShirtColor reads _tpl and may run before this line has.
var _tpl = null; // { id, pair, cur, tees: [tee, tee | null], view, sel, undo, dlg, was, ok }
var _tplFonts = null;
var _tplPlacing = false; // a tee swap paints its own colour: not a customer's change

function _tplTee(id, alt) {
  const T = TPLS[id];
  const color = colorAvailable(T.color) ? T.color : designState.shirtColor;
  return { photos: T.slots.map(() => null), tx: Object.assign({}, T.def, alt ? T.alt : {}), color, size: selectedSize, side: "back", place: null };
}
function tplTee() { return _tpl && _tpl.tees[_tpl.cur]; }
function _tplDark(hex) {
  const n = parseInt(String(hex || "#ffffff").replace("#", "").slice(0, 6), 16);
  return ((n >> 16 & 255) * 299 + (n >> 8 & 255) * 587 + (n & 255) * 114) / 1000 < 140;
}
function _tplEmpty(t) { return t ? t.photos.filter((p) => !p).length : 0; }
function _tplTextOk(f, v) {
  const r = TPL_RULES[f] || { max: 20 };
  const s = String(v || "");
  const n = s.replace(/\n/g, "").length;
  if (!n) return "empty";
  if (n > r.max) return "long";
  if (r.date && !/^\d{2}\.\d{2}\.\d{2,4}$/.test(s)) return "date";
  return "";
}
function tplReady(t) {
  t = t || tplTee();
  return !!t && !_tplEmpty(t) && Object.keys(t.tx).every((f) => !_tplTextOk(f, t.tx[f]));
}

/** Archivo Black and Bitter (ShPrint's faces) load on the first template; Pacifico is already here. */
function _tplLoadFonts() {
  if (_tplFonts) return _tplFonts;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "https://fonts.googleapis.com/css2?family=Archivo+Black&family=Bitter:wght@900&display=swap";
  document.head.appendChild(link);
  const want = ['40px "Archivo Black"', '900 40px Bitter', '40px Pacifico', '800 40px Archivo'];
  _tplFonts = new Promise((res) => { link.onload = res; link.onerror = res; setTimeout(res, 4000); })
    .then(() => document.fonts ? Promise.all(want.map((f) => document.fonts.load(f, "AaЯя").catch(() => {}))) : null)
    .then(() => { tplPaint(); tplPaintCards(); });
  return _tplFonts;
}

// ── Drawing: ShPrint, in canvas pixels (u = 1 % of the width, as its cqw) ──
function _tplFit(ctx, text, maxW, size, font) {
  ctx.font = font(size);
  const w = ctx.measureText(text).width;
  if (w > maxW) ctx.font = font(size * maxW / w);
}
function _tplPhoto(ctx, p, x, y, w, h) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const iw = p.img.width, ih = p.img.height, k = Math.max(w / iw, h / ih) * (p.zoom / 100);
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(p.rot * Math.PI / 180);
  ctx.drawImage(p.img, -iw * k / 2, -ih * k / 2, iw * k, ih * k);
  ctx.restore();
}
function _tplSlotPh(ctx, x, y, w, h, dark) {
  ctx.save();
  ctx.fillStyle = dark ? "#3b3b39" : "#d3d1cc";
  ctx.fillRect(x, y, w, h);
  const s = Math.min(w, h * 0.88) / 100;
  ctx.translate(x + (w - 100 * s) / 2, y + h - 100 * s);
  ctx.scale(s, s);
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = dark ? "#565653" : "#b9b6b0";
  ctx.beginPath();
  ctx.arc(50, 42, 17, 0, Math.PI * 2);
  ctx.moveTo(14, 100);
  ctx.bezierCurveTo(14, 76, 30, 62, 50, 62);
  ctx.bezierCurveTo(70, 62, 86, 76, 86, 100);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
function _tplHeart(ctx, x, y, w) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 100, w / 100);
  ctx.fillStyle = "#d61f26";
  ctx.fill(new Path2D(TPL_HEART));
  ctx.restore();
}
/** Letter-spaced text (canvas letterSpacing is not everywhere yet). align: left | center. */
function _tplSpaced(ctx, text, x, y, gap, align) {
  const chars = [...text];
  const ws = chars.map((c) => ctx.measureText(c).width);
  const total = ws.reduce((a, b) => a + b, 0) + gap * Math.max(0, chars.length - 1);
  let cx = align === "center" ? x - total / 2 : x;
  const prev = ctx.textAlign;
  ctx.textAlign = "left";
  chars.forEach((c, i) => { ctx.fillText(c, cx, y); cx += ws[i] + gap; });
  ctx.textAlign = prev;
}

/**
 * Draw template `id` for tee `t` into ctx, W px wide (the height is W × 4/3).
 * ph: show the empty slots' placeholders (the editor and the cards), never on
 * the print itself. Ink follows the garment: light ink on a dark tee (S07).
 */
function tplDraw(ctx, W, id, t, dark, ph) {
  const T = TPLS[id], u = W / 100, ink = dark ? "#f6f6f2" : "#121212";
  const up = (f) => { const v = String(t.tx[f] || ""); return TPL_RULES[f] && TPL_RULES[f].up ? v.toUpperCase() : v; };
  const AB = (s) => `${s}px "Archivo Black", Archivo, sans-serif`;
  const A8 = (s) => `800 ${s}px Archivo, sans-serif`;
  ctx.clearRect(0, 0, W, W * 4 / 3);
  ctx.fillStyle = ink;
  ctx.strokeStyle = ink;
  if (T.slots.length) {
    const K = T.k;
    // Sarlavha three times: filled, then two outlines.
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    _tplFit(ctx, up("hl"), 86.67 * u, K.hl * u, AB);
    ctx.lineWidth = 0.3 * u;
    for (let i = 0; i < 3; i++) {
      const y = 3.3 * u + (i + 0.55) * 0.86 * K.hl * u;
      if (i) ctx.strokeText(up("hl"), 50 * u, y); else ctx.fillText(up("hl"), 50 * u, y);
    }
    T.slots.forEach((r, i) => {
      const [x, y, w, h] = r.map((v) => v / 3 * u);
      const p = t.photos[i];
      if (p) _tplPhoto(ctx, p, x, y, w, h);
      else if (ph) _tplSlotPh(ctx, x, y, w, h, dark);
    });
    ctx.fillStyle = ink;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    _tplFit(ctx, up("nm"), 42 * u, K.nm * u, AB);
    ctx.fillText(up("nm"), 6.67 * u, K.nmT * u);
    _tplFit(ctx, "SINCE " + up("dt"), 42 * u, K.nm * u, AB);
    ctx.fillText("SINCE " + up("dt"), 6.67 * u, K.dtT * u);
    // The hatch bar.
    ctx.save();
    ctx.beginPath();
    ctx.rect(50.67 * u, K.hT * u, 42.67 * u, 2.7 * u);
    ctx.clip();
    ctx.lineWidth = 0.35 * u;
    ctx.beginPath();
    for (let x = 50.67 * u - 3 * u; x < 93.34 * u + 3 * u; x += 0.95 * u * Math.SQRT2) {
      ctx.moveTo(x, K.hT * u + 2.7 * u);
      ctx.lineTo(x + 2.7 * u, K.hT * u);
    }
    ctx.stroke();
    ctx.restore();
    ctx.font = A8(3.2 * u);
    _tplSpaced(ctx, "×○×××", 6.67 * u, K.iT * u, 1.6 * u, "left");
    ctx.textAlign = "right";
    up("qt").split("\n").slice(0, 3).forEach((line, i) => {
      _tplFit(ctx, line, 44 * u, 2.2 * u, A8);
      ctx.fillText(line, 93.33 * u, K.qT * u + i * 2.75 * u);
    });
  } else if (id === "wifey") {
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.font = AB(27 * u);
    const wI = ctx.measureText("I").width, row = 27 * 0.9 * u;
    const x0 = 50 * u - (wI + 3 * u + 22 * u) / 2;
    ctx.fillText("I", x0, 13 * u + row / 2);
    _tplHeart(ctx, x0 + wI + 3 * u, 13 * u + row / 2 - 22 * 0.44 * u, 22 * u);
    ctx.textAlign = "center";
    let y = 13 * u + row + 1 * u;
    ctx.font = `${17 * u}px Pacifico, cursive`;
    ctx.fillText("my", 50 * u, y + 17 * 1.15 * u / 2);
    y += 17 * 1.15 * u;
    _tplFit(ctx, up("wd"), 92 * u, 24 * u, (s) => `${s}px Pacifico, cursive`);
    ctx.fillText(up("wd"), 50 * u, y + 24 * 1.2 * u / 2);
    y += 24 * 1.2 * u - 1 * u;
    const k = 64 * u / 200;
    ctx.save();
    ctx.translate(18 * u, y);
    ctx.scale(k, k);
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(4, 14);
    ctx.bezierCurveTo(60, 2, 140, 2, 196, 10);
    ctx.stroke();
    ctx.restore();
    y += 6.4 * u + 4 * u;
    ctx.textBaseline = "top";
    _tplFit(ctx, up("ln"), 80 * u, 3.4 * u, A8);
    _tplSpaced(ctx, up("ln"), 50 * u, y, 0.41 * u, "center");
  } else {
    const B = (s) => `900 ${s}px Bitter, Georgia, serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.font = B(15 * u);
    const a = ctx.measureText("I ").width, b = ctx.measureText(" MY").width, hw = 13.5 * u;
    const x0 = 50 * u - (a + hw + b) / 2, yc = 16 * u + 7.5 * u;
    ctx.fillText("I ", x0, yc);
    _tplHeart(ctx, x0 + a, yc - hw * 0.44 + 0.06 * 15 * u, hw);
    ctx.fillText(" MY", x0 + a + hw, yc);
    ctx.textAlign = "center";
    [up("a1"), up("a2"), up("who"), "SO PLEASE STAY", "AWAY FROM ME"].forEach((line, i) => {
      _tplFit(ctx, line, 92 * u, 8.6 * u, B);
      ctx.fillText(line, 50 * u, 16 * u + 15 * u + 4 * u + (i + 0.5) * 9.46 * u);
    });
  }
}

/** The finished print as a PNG blob: what goes on the garment. */
function _tplRender(t) {
  const c = document.createElement("canvas");
  c.width = TPL_PX.w;
  c.height = TPL_PX.h;
  tplDraw(c.getContext("2d"), TPL_PX.w, _tpl.id, t, _tplDark(t.color), false);
  return c;
}

// ── Markup ──
function tplBuild() {
  if (document.getElementById("tpl-ed")) return;
  const span = (k, fb) => `<span data-i18n="${k}">${CT(k, fb)}</span>`;
  const studio = document.querySelector(".studio") || document.body;
  studio.insertAdjacentHTML("beforeend",
    `<div class="tpl-pick" id="tpl-pick" role="dialog" aria-modal="true" aria-labelledby="tpl-pick-h" hidden><div class="tpl-pick-box">` +
      `<button type="button" class="cfm-back tpl-x" id="tpl-pick-x" data-i18n-attr="aria-label:cfg.close" aria-label="${_esc(CT("cfg.close", "Закрыть"))}">${_cfmSvg("close", 20, 2.4)}</button>` +
      `<h1 id="tpl-pick-h" data-i18n="tpl.pickTitle">${CT("tpl.pickTitle", "Готовые шаблоны")}</h1>` +
      `<p class="tpl-sub" data-i18n="tpl.pickSub">${CT("tpl.pickSub", "Добавьте свои фото и имена")}</p>` +
      `<button type="button" class="tpl-pairsw" id="tpl-pair" role="switch" aria-checked="false"><b>${span("tpl.pair", "Парный комплект")}${span("tpl.pairSub", "2 футболки, один заказ")}</b><i aria-hidden="true"></i></button>` +
      '<div class="tpl-cards" id="tpl-cards"></div>' +
    "</div></div>" +
    '<div class="tpl-ed" id="tpl-ed" hidden>' +
      `<div class="tpl-card" id="tpl-card"><canvas id="tpl-cv" aria-hidden="true"></canvas><div class="tpl-hits" id="tpl-hits"></div></div>` +
      '<div class="tpl-st" id="tpl-st" aria-live="polite"></div>' +
    "</div>" +
    `<div class="tpl-seg" id="tpl-seg" role="group" data-i18n-attr="aria-label:tpl.view" aria-label="${_esc(CT("tpl.view", "Вид"))}" hidden>` +
      `<button type="button" data-v="print" aria-pressed="true">${span("tpl.design", "Дизайн")}</button>` +
      `<button type="button" data-v="place" aria-pressed="false">${span("tpl.onTee", "На футболке")}</button>` +
    "</div>" +
    `<div class="tpl-tabs" id="tpl-tabs" role="group" data-i18n-attr="aria-label:tpl.tees" aria-label="${_esc(CT("tpl.tees", "Футболки"))}" hidden>` +
      '<button type="button" data-i="0" aria-pressed="true"><b></b><span></span></button><button type="button" data-i="1" aria-pressed="false"><b></b><span></span></button>' +
    "</div>" +
    `<div class="tpl-dlg" id="tpl-dlg" role="dialog" aria-modal="true" aria-labelledby="tpl-dlg-h" hidden><div class="tpl-dlg-box">` +
      `<header><h2 id="tpl-dlg-h"></h2><button type="button" class="tpl-ib" id="tpl-dlg-x" data-i18n-attr="aria-label:cfg.close" aria-label="${_esc(CT("cfg.close", "Закрыть"))}">${_cfmSvg("close", 18, 2.2)}</button></header>` +
      '<div class="tpl-dlg-body" id="tpl-dlg-body"><div class="tpl-dlg-side">' +
        '<div class="tpl-dlg-tabs" id="tpl-dlg-tabs"></div>' +
        `<button type="button" class="tpl-cell" id="tpl-c-img"><b>${_tplSvg("image", 18)}${span("tpl.photo", "Фото")}</b><span></span></button>` +
        `<button type="button" class="tpl-cell" id="tpl-c-txt"><b>${_tplSvg("text", 18)}${span("tpl.text", "Текст")}</b><span data-i18n="tpl.textHint">${CT("tpl.textHint", "Имя, дата…")}</span></button>` +
      "</div></div>" +
      `<footer><button type="button" class="tpl-btn" id="tpl-dlg-cancel">${span("cfg.cancel", "Отмена")}</button><button type="button" class="tpl-btn tpl-go" id="tpl-dlg-ok"></button></footer>` +
    "</div></div>" +
    `<div class="tpl-sheet" id="tpl-sheet" role="dialog" aria-modal="true" aria-labelledby="tpl-sheet-h" hidden><div class="tpl-sheet-box">` +
      '<label class="tpl-sheet-h" id="tpl-sheet-h" for="tpl-in"></label>' +
      '<input class="tpl-in" id="tpl-in" type="text" autocomplete="off" spellcheck="false" aria-describedby="tpl-hint tpl-cnt">' +
      '<textarea class="tpl-in" id="tpl-ta" rows="3" autocomplete="off" spellcheck="false" aria-labelledby="tpl-sheet-h" aria-describedby="tpl-hint tpl-cnt" hidden></textarea>' +
      '<div class="tpl-sheet-row"><span id="tpl-hint"></span><b id="tpl-cnt" aria-live="polite"></b></div>' +
      `<button type="button" class="tpl-btn tpl-go" id="tpl-ok">${span("tpl.done", "Готово")}</button>` +
    "</div></div>" +
    `<div class="tpl-offer" id="tpl-offer" role="dialog" aria-modal="true" aria-labelledby="tpl-offer-h" hidden><div class="tpl-offer-box">` +
      `<canvas id="tpl-offer-cv" aria-hidden="true"></canvas>` +
      `<h2 id="tpl-offer-h" data-i18n="tpl.teeReady">${CT("tpl.teeReady", "1-я футболка готова")}</h2>` +
      `<button type="button" class="tpl-btn tpl-go" id="tpl-offer-new">${span("tpl.makeSecond", "Сделать 2-ю футболку")}</button>` +
      `<button type="button" class="tpl-btn" id="tpl-offer-copy">${span("tpl.copyFirst", "Начать с копии 1-й")}</button>` +
    "</div></div>" +
    '<input type="file" id="tpl-file" accept="image/*" hidden>');
  const $ = (id) => document.getElementById(id);
  $("tpl-pick-x").addEventListener("click", tplPickClose);
  $("tpl-pair").addEventListener("click", () => {
    const b = $("tpl-pair");
    b.setAttribute("aria-checked", String(b.getAttribute("aria-checked") !== "true"));
  });
  $("tpl-cards").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tpl]");
    if (b) tplStart(b.dataset.tpl, $("tpl-pair").getAttribute("aria-checked") === "true");
  });
  $("tpl-hits").addEventListener("click", tplHit);
  $("tpl-st").addEventListener("click", tplStAct);
  $("tpl-card").addEventListener("click", (e) => { if (e.target.id === "tpl-cv" || e.target.id === "tpl-hits") tplSelect(null); });
  $("tpl-seg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) tplView(b.dataset.v); });
  $("tpl-tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) tplSwitch(+b.dataset.i); });
  $("tpl-c-img").addEventListener("click", () => tplAddPhoto());
  $("tpl-c-txt").addEventListener("click", () => tplText(_tplFirstField()));
  $("tpl-dlg-x").addEventListener("click", tplDlgCancel);
  $("tpl-dlg-cancel").addEventListener("click", tplDlgCancel);
  $("tpl-dlg-ok").addEventListener("click", tplDlgOk);
  $("tpl-file").addEventListener("change", tplFile);
  [$("tpl-in"), $("tpl-ta")].forEach((f) => {
    f.addEventListener("input", tplTextInput);
    f.addEventListener("keydown", (e) => { if (e.key === "Enter" && f.tagName === "INPUT") { e.preventDefault(); tplTextDone(); } });
  });
  $("tpl-ok").addEventListener("click", tplTextDone);
  $("tpl-sheet").addEventListener("click", (e) => { if (e.target.id === "tpl-sheet") tplTextDone(); });
  $("tpl-offer-new").addEventListener("click", () => tplSecond(false));
  $("tpl-offer-copy").addEventListener("click", () => tplSecond(true));
  $("tpl-offer").addEventListener("click", (e) => { if (e.target.id === "tpl-offer") tplOfferClose(); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("tpl-sheet").hidden) return tplTextDone();
    if (!$("tpl-offer").hidden) return tplOfferClose();
    if (!$("tpl-pick").hidden) return tplPickClose();
    if (!$("tpl-dlg").hidden) return tplDlgCancel();
  });
  window.addEventListener("loom:langchange", () => { tplPaintCards(); tplSync(); });
  // The editor card keeps its 3:4 at any height; the canvas follows its size.
  if (window.ResizeObserver) new ResizeObserver(() => tplPaint()).observe($("tpl-card"));
}

function _tplFirstField() { return _tpl && (TPLS[_tpl.id].tx.nm ? "nm" : Object.keys(TPLS[_tpl.id].tx)[0]); }

// ── The picker (L405 / W106) ──
let _tplPickBack = null;
function tplPickOpen(pair) {
  if (_blankOnly || productUnavailable) return;
  if (!_tplIsTee()) { location.href = "configurator.html?slug=tshirt-regular&tpl" + (pair ? "&pair=1" : ""); return; }
  tplBuild();
  _tplLoadFonts();
  const $ = (id) => document.getElementById(id);
  $("tpl-pair").setAttribute("aria-checked", String(!!pair));
  $("tpl-cards").innerHTML = Object.keys(TPLS).map((id) => {
    const T = TPLS[id];
    const meta = T.slots.length ? CT("tpl.photos", "{n} фото").replace("{n}", T.slots.length) : CT("tpl.textOnly", "Только текст");
    return `<button type="button" class="tpl-opt" data-tpl="${id}"><span class="tpl-paper${_tplDark(T.color) ? " dark" : ""}"><canvas data-cv="${id}" aria-hidden="true"></canvas></span><b>${_esc(T.name)}</b><span>${_esc(meta)}</span></button>`;
  }).join("");
  $("tpl-pick").hidden = false;
  document.documentElement.classList.add("tpl-pick-on");
  tplPaintCards();
  _tplPickBack = document.activeElement;
  modalSet($("tpl-pick"), true);
  requestAnimationFrame(() => $("tpl-cards").querySelector("button").focus({ preventScroll: true }));
}
function tplPaintCards() {
  document.querySelectorAll("#tpl-cards canvas[data-cv]").forEach((c) => {
    const id = c.dataset.cv, w = c.clientWidth || 140, dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(w * dpr);
    c.height = Math.round(w * dpr * 4 / 3);
    tplDraw(c.getContext("2d"), c.width, id, { tx: TPLS[id].def, photos: TPLS[id].slots.map(() => null) }, _tplDark(TPLS[id].color), true);
  });
}
function tplPickClose() {
  const p = document.getElementById("tpl-pick");
  if (!p || p.hidden) return;
  p.hidden = true;
  document.documentElement.classList.remove("tpl-pick-on");
  modalSet(p, false);
  focusBack(_tplPickBack, _atlD() ? "atd-tpl" : "cfm-cta");
  // Opened from the page link (?tpl) with nothing chosen: the configurator stays as it was.
  try { const u = new URL(location.href); u.searchParams.delete("tpl"); u.searchParams.delete("pair"); history.replaceState(null, "", u.toString()); } catch (e) { /* cosmetic */ }
}
/** No product (GET /api/products/<slug> failed or timed out): the page's own ?slug= says it, or ?tpl would reload forever. */
function _tplIsTee() { return /^tshirt/.test((currentProduct ? currentProduct.slug : new URLSearchParams(location.search).get("slug")) || ""); }

/** A template chosen: on the phone the flow starts at Rang va o'lcham, on desktop the editor opens. */
function tplStart(id, pair) {
  if (!TPLS[id]) return;
  tplBuild();
  _tplLoadFonts();
  const prev = _tpl;
  const was = prev ? prev.was : { color: designState.shirtColor, view: designState.activeView };
  _tpl = { id, pair: !!pair, cur: 0, tees: [_tplTee(id, false), null], view: "print", sel: null, undo: null, was, ok: false };
  if (pair) _tpl.tees[1] = _tplTee(id, true);
  if (prev && prev.id) _tplDrop();
  tplPickClose();
  document.documentElement.classList.toggle("tpl-pair", !!pair);
  const t = tplTee();
  if (t.color) paintShirtColor(t.color);
  trackStep("cfg_design_add");
  tplPlace().then(() => {
    if (cfmOn()) { if (_cfm.step) cfmGo(0); cfmSync(); } // Rang va o'lcham first, the print already on the tee
    else tplDlgOpen();
    tplSync();
  });
}

// ── The print on the garment ──
function _tplEl() {
  for (const v of ["front", "back"]) {
    const el = elementsOf(v).find((e) => e.tpl);
    if (el) return [v, el];
  }
  return [null, null];
}
/** Take the template layer off the garment (another template, or the other tee comes in). */
function _tplDrop() {
  const [v, el] = _tplEl();
  if (!el) return;
  const st = designState[v];
  st.elements.splice(st.elements.indexOf(el), 1);
  if (st.selId === el.id) st.selId = null;
  delete uploadedFileData[el.id];
  delete _boxes[v][el.id];
  drawTexture(v);
}
/** Remember where the customer put the print (Futbolkada) before it is redrawn. */
function _tplStash() {
  const t = tplTee(), [, el] = _tplEl();
  if (!t || !el) return;
  t.place = { nx: el.nx, ny: el.ny, scalePct: el.scalePct, rotation: el.rotation };
}
/**
 * Draw the current tee's print and put it on its side as one image layer,
 * at 30 cm wide and centred unless the customer moved or resized it.
 */
async function tplPlace() {
  const t = tplTee();
  if (!t) return;
  _tplStash();
  await _tplLoadFonts();
  const c = _tplRender(t);
  const data = c.toDataURL("image/png");
  const img = new Image();
  img.src = data;
  try { await img.decode(); } catch (e) { return; }
  if (tplTee() !== t) return; // the other tee came in meanwhile
  _tplDrop();
  const side = t.side || "back";
  if (designState.activeView !== side) setActiveView(side, !flatMode);
  const el = newImageElement({ nx: 0.5, ny: 0.5, img, name: TPLS[_tpl.id].name, tpl: _tpl.id });
  designState[side].elements.push(el);
  uploadedFileData[el.id] = { base64: data, name: _tpl.id + ".png", type: "image/png", size: Math.round(data.length * 0.75) };
  if (t.place) Object.assign(el, t.place);
  else {
    el.scalePct = firstImageScale(img);
    p3SetWidthCm(el, PLATEN_CM.w);
  }
  designState[side].selId = null;
  drawTexture(side);
  syncPanelFromState();
  redrawActive();
  updateViewToggleMarkers();
  refreshPriceLabels();
  if (typeof atdSync === "function") atdSync();
}
/** The garment colour changed: the ink follows it (S07), and the pair tee keeps its own. */
let _tplColorT = 0;
function tplOnColor() {
  const t = tplTee();
  if (!t || t.color === designState.shirtColor) return;
  t.color = designState.shirtColor;
  tplPaint();
  clearTimeout(_tplColorT);
  _tplColorT = setTimeout(() => tplPlace(), 120);
}

// ── Pair: the tee being edited comes in, the other is stashed ──
async function tplSwitch(i) {
  if (!_tpl || !_tpl.pair || i === _tpl.cur) return;
  if (i === 1 && !_tpl.tees[1]) return tplOfferOpen();
  const now = tplTee();
  _tplStash();
  now.color = designState.shirtColor;
  now.size = selectedSize;
  _tpl.cur = i;
  _tpl.sel = null;
  const t = tplTee();
  selectedSize = t.size || null;
  _tplPlacing = true;
  paintShirtColor(t.color || designState.shirtColor);
  _tplPlacing = false;
  syncPickers();
  tplPaint();
  await tplPlace();
  tplSync();
  if (_cfm) cfmSync();
}

function tplOfferOpen() {
  const $ = (id) => document.getElementById(id);
  const c = $("tpl-offer-cv"), t = _tpl.tees[0];
  c.width = 240;
  c.height = 320;
  tplDraw(c.getContext("2d"), 240, _tpl.id, t, _tplDark(t.color), true);
  c.className = _tplDark(t.color) ? "dark" : "";
  $("tpl-offer").hidden = false;
  modalSet($("tpl-offer"), true);
  $("tpl-offer-new").focus({ preventScroll: true });
}
function tplOfferClose() {
  const o = document.getElementById("tpl-offer");
  o.hidden = true;
  modalSet(o, false);
  focusBack(null, _tpl && _tpl.dlg ? "tpl-dlg-ok" : "cfm-cta");
}
/** The second tee: fresh (its own names, canvas freshB) or a copy of the first with the second name. */
function tplSecond(copy) {
  tplOfferClose();
  const a = _tpl.tees[0];
  const b = _tplTee(_tpl.id, true);
  if (copy) {
    b.photos = a.photos.map((p) => p && Object.assign({}, p));
    b.tx = Object.assign({}, a.tx, TPLS[_tpl.id].alt || {});
    b.side = a.side;
    b.place = a.place && Object.assign({}, a.place);
  }
  const was = _tpl.tees[1]; // its size and colour, picked on Rang va o'lcham, stay
  b.color = was ? was.color : a.color;
  b.size = was ? was.size : null;
  _tpl.tees[1] = b;
  tplSwitch(1).then(() => { if (copy) showToast(CT("tpl.copied", "Скопировано с 1-й: поменяйте имя")); });
}

// ── The editor ──
function tplPaint() {
  const t = tplTee(), c = document.getElementById("tpl-cv");
  if (!t || !c) return;
  const card = document.getElementById("tpl-card");
  const w = card.clientWidth;
  if (!w) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = Math.round(w * dpr);
  c.height = Math.round(w * dpr * 4 / 3);
  const dark = _tplDark(t.color || designState.shirtColor);
  card.classList.toggle("dark", dark);
  card.style.background = t.color || designState.shirtColor;
  tplDraw(c.getContext("2d"), c.width, _tpl.id, t, dark, true);
}

/** A name or a date still as the template came: someone else's, not the customer's. */
function _tplSample(t, f) {
  const T = TPLS[_tpl.id];
  return /^(nm|dt|ln)$/.test(f) && (t.tx[f] === T.def[f] || t.tx[f] === (T.alt || {})[f]);
}

/** The tap targets over the print: "+" on empty slots, the photos, the texts. */
function tplHits() {
  const box = document.getElementById("tpl-hits"), t = tplTee();
  if (!box || !t) return;
  const T = TPLS[_tpl.id];
  const pos = (r) => `left:${r[0] / 3}%;top:${r[1] / 4}%;width:${r[2] / 3}%;height:${r[3] / 4}%`;
  const f = (k, fb, n) => CT(k, fb).replace("{n}", n);
  box.innerHTML = T.slots.map((r, i) => t.photos[i]
    ? `<button type="button" class="tpl-hit tpl-ph${t.photos[i].low ? " low" : ""}" data-s="${i}" aria-pressed="${_tpl.sel === i}" style="${pos(r)}" aria-label="${_esc(f("tpl.photoN", "Фото {n}", i + 1) + (t.photos[i].low ? ", " + CT("tpl.low", "") : ""))}"></button>`
    : `<button type="button" class="tpl-hit tpl-plus" data-s="${i}" style="${pos(r)}" aria-label="${_esc(f("tpl.addPhoto", "Добавить фото в место {n}", i + 1))}"><i>${_tplSvg("plus", 14)}</i></button>`).join("") +
    Object.keys(T.tx).map((k) => {
      const bad = _tplTextOk(k, t.tx[k]), sample = _tplSample(t, k);
      return `<button type="button" class="tpl-hit tpl-tx${bad ? " bad" : sample ? " sample" : ""}" data-f="${k}" style="${pos(T.tx[k])}" aria-label="${_esc(CT("tpl.f." + k, k) + ": " + String(t.tx[k] || "").replace(/\n/g, " ") + (sample ? ", " + CT("tpl.sample", "образец") : ""))}"></button>`;
    }).join("");
}
function tplHit(e) {
  const b = e.target.closest(".tpl-hit");
  if (!b) return;
  if (b.dataset.f) return tplText(b.dataset.f);
  const i = +b.dataset.s;
  if (!tplTee().photos[i]) return tplAddPhoto(i);
  tplSelect(_tpl.sel === i ? null : i);
}
function tplSelect(i) {
  if (!_tpl) return;
  _tpl.sel = i;
  _tpl.undo = null;
  tplSync();
}

/** The line under the print: a hint, the selected photo's tools, or the delete's undo. */
function tplStatus() {
  const st = document.getElementById("tpl-st"), t = tplTee();
  if (!st || !t) return;
  const n = _tplEmpty(t);
  if (_tpl.undo) {
    st.innerHTML = `<span>${_esc(CT("tpl.deleted", "Фото удалено"))}</span><button type="button" class="tpl-link" data-a="undo">${_esc(CT("cfg.undo", "Отменить"))}</button>`;
    return;
  }
  const p = _tpl.sel != null && t.photos[_tpl.sel];
  if (p) {
    const b = (a, k, fb, extra) => `<button type="button" class="tpl-tool" data-a="${a}" aria-label="${_esc(CT(k, fb) + (extra || ""))}" title="${_esc(CT(k, fb))}">${_tplSvg(a, 18)}${a === "zoom" ? `<small>${p.zoom}%</small>` : ""}</button>`;
    st.innerHTML = (p.low ? `<span class="tpl-low">${_esc(CT("tpl.low", "Низкое качество"))}</span>` : "") +
      b("del", "tpl.del", "Удалить") + b("rot", "tpl.rot", "Повернуть", ", 15°") + b("zoom", "tpl.zoom", "Приблизить", ": " + p.zoom + "%") + b("replace", "tpl.replace", "Заменить");
    return;
  }
  const T = TPLS[_tpl.id];
  st.innerHTML = `<span>${_esc(T.slots.length ? (n ? CT("tpl.hintEmpty", "Пустых мест: {n}").replace("{n}", n) : CT("tpl.hintFull", "")) : CT("tpl.hintText", ""))}${
    Object.keys(T.tx).some((f) => _tplSample(t, f)) ? ". " + _esc(CT("tpl.sampleHint", "В пунктире образец: впишите своё")) : ""}</span>`;
}
function tplStAct(e) {
  const b = e.target.closest("[data-a]");
  if (!b || !_tpl) return;
  const t = tplTee(), i = _tpl.sel, a = b.dataset.a;
  if (a === "undo") {
    const u = _tpl.undo;
    if (u && u.tee === t) { t.photos[u.i] = u.p; _tpl.sel = u.i; }
    _tpl.undo = null;
    return tplChanged();
  }
  const p = i != null && t.photos[i];
  if (!p) return;
  if (a === "del") { _tpl.undo = { tee: t, i, p }; t.photos[i] = null; _tpl.sel = null; tplChanged(); document.querySelector("#tpl-st [data-a='undo']").focus(); return; }
  if (a === "rot") p.rot = (p.rot + 15) % 360;
  if (a === "zoom") p.zoom = TPL_ZOOMS[(TPL_ZOOMS.indexOf(p.zoom) + 1) % TPL_ZOOMS.length];
  if (a === "replace") return tplAddPhoto(i);
  tplChanged();
  const again = document.querySelector(`#tpl-st [data-a="${a}"]`);
  if (again) again.focus();
}

/** Rasm: the slot asked for, or the first empty one. */
let _tplSlot = null;
function tplAddPhoto(i) {
  const t = tplTee();
  if (!t) return;
  if (i == null) i = t.photos.indexOf(null);
  if (i < 0 || !TPLS[_tpl.id].slots.length) {
    if (TPLS[_tpl.id].slots.length) showToast(CT("tpl.noSlot", "Свободных мест нет"));
    return;
  }
  _tplSlot = i;
  const fi = document.getElementById("tpl-file");
  fi.value = "";
  fi.click();
}
async function tplFile() {
  const fi = document.getElementById("tpl-file"), file = fi.files && fi.files[0], t = tplTee(), i = _tplSlot;
  if (!file || !t || i == null) return;
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch (e) {
    return showToast(CT("tpl.badFile", "Не удалось открыть фото"), "error");
  }
  // Keep at most 1600 px on the long edge: more never shows in a slot of a 1536 px print.
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)); // low is judged on the original pixels
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  // Below 150 dpi at the slot's printed size it looks soft (canvas S03 "sifati past").
  const r = TPLS[_tpl.id].slots[i], dpcm = 150 / 2.54;
  const low = Math.max(r[2] / 10 * dpcm / c.width, r[3] / 10 * dpcm / c.height) > 1 / k;
  t.photos[i] = { img: c, rot: 0, zoom: 100, low };
  _tpl.sel = i;
  _tpl.undo = null;
  tplChanged();
}

// ── Text (Ism / Sana / Iqtibos): a sheet with the phone's own keyboard ──
let _tplField = null;
function tplText(f) {
  const t = tplTee();
  if (!t || !f) return;
  _tplField = f;
  const r = TPL_RULES[f] || { max: 20 };
  const $ = (id) => document.getElementById(id);
  const area = !!r.lines;
  const fld = area ? $("tpl-ta") : $("tpl-in");
  $("tpl-ta").hidden = !area;
  $("tpl-in").hidden = area;
  $("tpl-sheet-h").textContent = CT("tpl.f." + f, f);
  $("tpl-sheet-h").htmlFor = fld.id;
  fld.value = t.tx[f] || "";
  fld.setAttribute("inputmode", r.date ? "decimal" : "text");
  fld.setAttribute("autocapitalize", r.up ? "characters" : "sentences");
  fld.placeholder = r.ph || TPLS[_tpl.id].def[f].split("\n")[0];
  $("tpl-sheet").hidden = false;
  modalSet($("tpl-sheet"), true);
  tplTextInput();
  fld.focus({ preventScroll: true });
  fld.select();
}
function tplTextInput() {
  const $ = (id) => document.getElementById(id), f = _tplField, t = tplTee();
  if (!f || !t) return;
  const r = TPL_RULES[f] || { max: 20 };
  const fld = r.lines ? $("tpl-ta") : $("tpl-in");
  let v = fld.value;
  if (r.lines) v = v.split("\n").slice(0, r.lines).join("\n");
  if (r.date) v = v.replace(/[^\d.]/g, "").replace(/^(\d{2})(\d)/, "$1.$2").replace(/^(\d{2}\.\d{2})(\d)/, "$1.$2");
  if (v !== fld.value) fld.value = v;
  t.tx[f] = v;
  const bad = _tplTextOk(f, v), n = v.replace(/\n/g, "").length;
  $("tpl-cnt").textContent = n + " / " + r.max;
  $("tpl-cnt").classList.toggle("bad", n > r.max);
  $("tpl-hint").textContent = bad === "long" ? CT("tpl.tooLong", "").replace("{n}", r.max)
    : bad === "date" && n >= 8 ? CT("tpl.badDate", "Дата в виде ДД.ММ.ГГГГ")
    : bad === "empty" ? CT("tpl.empty", "Не может быть пустым")
    : r.lines ? CT("tpl.lines", "До {n} строк").replace("{n}", r.lines) : CT("tpl.live", "");
  $("tpl-hint").classList.toggle("bad", !!bad && (bad !== "date" || n >= 8));
  fld.setAttribute("aria-invalid", String(!!bad));
  $("tpl-ok").disabled = !!bad;
  tplPaint();
}
function tplTextDone() {
  const t = tplTee(), f = _tplField;
  if (!f || !t) return;
  if (_tplTextOk(f, t.tx[f])) return; // Tayyor is off until it fits
  _tplField = null;
  document.getElementById("tpl-sheet").hidden = true;
  modalSet(document.getElementById("tpl-sheet"), false);
  tplChanged();
  const b = document.querySelector(`#tpl-hits [data-f="${f}"]`);
  if (b) b.focus({ preventScroll: true });
}

function tplChanged() { tplPaint(); tplSync(); if (_cfm) cfmSync(); }

/** Dizayn (the editor) or Futbolkada (the print on the real garment, where it moves and turns). */
function tplView(v) {
  if (!_tpl || _tpl.view === v) return;
  _tpl.view = v;
  _tpl.sel = null;
  if (v === "place") tplPlace().then(() => { tplSync(); if (_cfm) cfmSync(); });
  else _tplStash();
  tplSync();
  if (_cfm) cfmSync();
}

// ── Desktop: the editor in a dialog over the stage (W106) ──
let _tplDlgBack = null;
function tplDlgOpen() {
  if (!_tpl) return;
  const $ = (id) => document.getElementById(id);
  _tplDlgBack = document.activeElement;
  $("tpl-dlg-body").prepend($("tpl-ed"));
  $("tpl-dlg-tabs").append($("tpl-tabs"));
  $("tpl-dlg").hidden = false;
  _tpl.view = "print";
  _tpl.dlg = true;
  document.documentElement.classList.add("tpl-dlg-on");
  modalSet($("tpl-dlg"), true);
  tplSync();
  requestAnimationFrame(() => { tplPaint(); $(TPLS[_tpl.id].slots.length ? "tpl-c-img" : "tpl-c-txt").focus({ preventScroll: true }); });
}
function _tplDlgClose() {
  const $ = (id) => document.getElementById(id);
  $("tpl-dlg").hidden = true;
  _tpl.dlg = false;
  document.documentElement.classList.remove("tpl-dlg-on");
  (document.querySelector(".studio") || document.body).append($("tpl-tabs"));
  tplSync();
  modalSet($("tpl-dlg"), false);
  focusBack(_tplDlgBack, "atd-tpl");
}
function tplDlgCancel() {
  if (!_tpl) return;
  _tplDlgClose();
  if (!_tpl.ok) return tplForget(true); // never confirmed: it does not stay on the tee
  tplPlace();
}
/** The template leaves the garment. cancelled: the colour and side are as before it, photos can come back. */
function tplForget(cancelled) {
  const gone = _tpl;
  _tplDrop();
  _tpl = null;
  if (cancelled) {
    if (gone.was.color !== designState.shirtColor) paintShirtColor(gone.was.color);
    if (gone.was.view !== designState.activeView) setActiveView(gone.was.view);
  }
  tplSync();
  const link = document.getElementById("atd-tpl");
  if (link) { link.dataset.i18n = "cfg.fromTemplate"; link.textContent = CT("cfg.fromTemplate", "Или начните с готового шаблона"); }
  syncPanelFromState();
  redrawActive();
  refreshPriceLabels();
  if (!cancelled || !window.LOOM_TOAST || !gone.tees.some((t) => t && t.photos.some(Boolean))) return;
  window.LOOM_TOAST(CT("tpl.removed", "Шаблон убран"), "info", 8000, { label: CT("tpl.reopen", "Вернуть"), run: () => {
    if (_tpl) return;
    _tpl = gone;
    paintShirtColor(tplTee().color);
    tplPlace().then(tplDlgOpen);
  } });
}
/** The cart refused a template with empty places: say what is missing and open it. */
function tplAskFill() {
  if (cfmOn()) { _tpl.view = "print"; cfmGo(1); cfmSync(); return false; } // the step's button says what is missing
  const n = _tplEmpty(tplTee());
  showToast(n ? CT("tpl.need", "Добавьте ещё {n} фото").replace("{n}", n) : CT("tpl.empty", "Не может быть пустым"), "error");
  tplDlgOpen();
  return false;
}
async function tplDlgOk() {
  if (!_tpl) return;
  const t = tplTee();
  if (!tplReady(t)) return;
  _tpl.ok = true;
  // The pair: the first tee done, the second starts (the offer), then both are on.
  if (_tpl.pair && _tpl.cur === 0 && !(_tpl.tees[1] && tplReady(_tpl.tees[1]))) {
    await tplPlace();
    if (!_tpl.tees[1] || _tpl.tees[1].photos.every((p) => !p)) return tplOfferOpen();
    return tplSwitch(1);
  }
  _tplDlgClose();
  await tplPlace();
}

/** Keeps every template control in step with the state. */
function tplSync() {
  const $ = (id) => document.getElementById(id);
  if (!$("tpl-ed")) return;
  const root = document.documentElement;
  const on = !!(_tpl && _tpl.id);
  const phone = on && cfmOn();
  const edit = on && (phone ? _cfm.step === 1 && _tpl.view === "print" : !!_tpl.dlg);
  root.classList.toggle("tpl-on", on);
  root.classList.toggle("tpl-edit", edit);
  root.classList.toggle("tpl-pair", on && _tpl.pair);
  $("tpl-ed").hidden = !edit;
  $("tpl-seg").hidden = !(phone && _cfm.step === 1);
  $("tpl-tabs").hidden = !(on && _tpl.pair && (phone ? _cfm.step < 3 : true));
  if (!on) return;
  const t = tplTee(), T = TPLS[_tpl.id];
  $("tpl-seg").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === _tpl.view)));
  // Pair tabs: the name on each tee (canvas pair 3D: ALINA | AZIZ), its size and colour.
  $("tpl-tabs").querySelectorAll("button").forEach((b) => {
    const i = +b.dataset.i, tee = _tpl.tees[i];
    const nm = tee && String(tee.tx.nm || tee.tx.wd || tee.tx.who || "").trim();
    const name = nm || CT("tpl.teeN", "{n}-я футболка").replace("{n}", i + 1);
    const color = tee ? getColorName(i === _tpl.cur ? designState.shirtColor : tee.color) : "";
    const size = tee ? (i === _tpl.cur ? selectedSize : tee.size) : "";
    b.querySelector("b").textContent = name;
    b.querySelector("span").textContent = tee ? [size, color].filter(Boolean).join(" · ") : "+";
    b.setAttribute("aria-pressed", String(i === _tpl.cur));
    b.setAttribute("aria-label", CT("tpl.teeN", "{n}-я футболка").replace("{n}", i + 1) + ": " + name + (b.querySelector("span").textContent !== "+" ? ", " + b.querySelector("span").textContent : ""));
  });
  if (edit) { tplHits(); tplStatus(); }
  // Desktop dialog: title, Rasm n / 8, the button.
  const n = _tplEmpty(t), slots = T.slots.length;
  $("tpl-dlg-h").textContent = CT("tpl.title", "Шаблон {name}").replace("{name}", T.name);
  $("tpl-c-img").hidden = !slots;
  $("tpl-c-img").querySelector("span:last-child").textContent = n ? CT("tpl.slots", "{a} / {b}").replace("{a}", slots - n).replace("{b}", slots) : CT("tpl.allFull", "✓");
  $("tpl-c-img").classList.toggle("need", !!n);
  const ok = $("tpl-dlg-ok");
  ok.disabled = !tplReady(t);
  ok.textContent = n ? CT("tpl.need", "Добавьте ещё {n} фото").replace("{n}", n)
    : _tpl.pair && _tpl.cur === 0 && !(_tpl.tees[1] && tplReady(_tpl.tees[1])) ? CT("tpl.next2", "Далее: 2-я футболка") : CT("tpl.done", "Готово");
  const link = $("atd-tpl");
  if (link) { link.dataset.i18n = "tpl.edit"; link.textContent = CT("tpl.edit", "Изменить шаблон"); }
}

/** Phone step 2's cells and button while a template is on (canvas S02: Rasm n / 8 joy | Matn; Futbolkada: Print eni | Tomon). */
function tplCells() {
  const t = tplTee(), T = TPLS[_tpl.id];
  const img = document.getElementById("cfm-img"), txt = document.getElementById("cfm-txt");
  const set = (b, icon, k, fb, hint, need) => {
    b.querySelector("b").innerHTML = _tplSvg(icon, 18) + `<span>${_esc(CT(k, fb))}</span>`;
    b.querySelector(".cfm-h").textContent = hint;
    b.classList.toggle("need", !!need);
    b.setAttribute("aria-pressed", "false");
    b.disabled = false;
  };
  if (_tpl.view === "place") {
    const [, el] = _tplEl();
    const cm = el ? Math.round(p3WidthCm(el)) : 30;
    set(img, "width", "tpl.width", "Ширина принта", cm + " " + CT("cfg.cm", "см"));
    set(txt, "swap", "cfm.side", "Сторона", (t.side || "back") === "back" ? CT("cfg.viewBack", "Зад") : CT("cfg.viewFront", "Перед"));
    return;
  }
  const n = _tplEmpty(t), slots = T.slots.length;
  if (slots) set(img, "image", "tpl.photo", "Фото", n ? CT("tpl.slots", "").replace("{a}", slots - n).replace("{b}", slots) : CT("tpl.allFull", "✓"), n);
  else { const k = Object.keys(T.tx)[0]; set(img, "text", "tpl.f." + k, k, String(t.tx[k] || "").slice(0, 12)); }
  const k2 = slots ? null : Object.keys(T.tx)[1];
  set(txt, "text", k2 ? "tpl.f." + k2 : "tpl.text", "Текст", k2 ? String(t.tx[k2] || "").slice(0, 12) : CT("tpl.textHint", "Имя, дата…"));
}
/** Phone cell taps while a template is on. */
function tplCell(which) {
  const t = tplTee(), T = TPLS[_tpl.id];
  if (_tpl.view === "place") {
    const [, el] = _tplEl();
    if (which === "image" && el) {
      const now = p3WidthCm(el);
      const next = TPL_WIDTHS.find((w) => w < now - 0.5) || TPL_WIDTHS[0];
      p3SetWidthCm(el, next);
      _tplStash();
    } else if (which === "text") {
      _tplStash();
      t.side = t.side === "front" ? "back" : "front";
      t.place = null;
      tplPlace().then(() => { cfmSync(); });
    }
    return cfmSync();
  }
  if (!T.slots.length) return tplText(Object.keys(T.tx)[which === "image" ? 0 : 1] || Object.keys(T.tx)[0]);
  if (which === "image") return tplAddPhoto();
  tplText(_tplFirstField());
}

/** The cart: a pair adds both tees, one line each, with their own size and colour. */
async function tplAddPair(opts) {
  _tplStash();
  tplTee().size = selectedSize;
  tplTee().color = designState.shirtColor;
  const bad = _tpl.tees.findIndex((t) => !t || !tplReady(t) || !t.size);
  if (bad >= 0) {
    await tplSwitch(bad);
    if (!tplReady()) {
      showToast(CT("tpl.pairNeed", "Сначала заполните обе футболки"), "error");
      if (cfmOn()) { if (_cfm.step !== 1) cfmGo(1); } else tplDlgOpen();
    } else if (cfmOn()) { cfmGo(0); cfmWheelOpen("size"); } else sizeChosen(); // this tee's size
    return false;
  }
  const back = _tpl.cur;
  let ok = true;
  for (const i of [0, 1]) {
    await tplSwitch(i);
    ok = await addToCart(Object.assign({}, opts, { _tplOne: true, onAdded: i ? opts.onAdded : () => {}, openDrawer: i ? opts.openDrawer : false }));
    if (!ok) break;
  }
  if (_tpl.cur !== back) await tplSwitch(back);
  return ok;
}

/** Phone step 2's button while a template is on (canvas S02, S04, J03, S10). */
function tplCtaState(s) {
  const t = tplTee();
  if (s === 0) return _tpl.pair && !_tpl.cur && selectedSize
    ? { label: CT("tpl.next2", "Далее: 2-я футболка"), kind: "next", on: true }
    : { label: CT("cfm.next", "Далее"), kind: "next", on: true };
  const n = _tplEmpty(t);
  if (n) return { label: CT("tpl.need", "Добавьте ещё {n} фото").replace("{n}", n), kind: "off", on: false };
  if (!tplReady(t)) return { label: CT("tpl.empty", "Не может быть пустым"), kind: "off", on: false };
  if (_tpl.pair && !tplReady(_tpl.tees[1 - _tpl.cur])) {
    return { label: _tpl.cur ? CT("cfm.next", "Далее") : CT("tpl.next2", "Далее: 2-я футболка"), kind: "next", on: true };
  }
  return { label: CT("tpl.to3d", "Смотреть в 3D"), kind: "next", on: true };
}
/** Step 2's button: the other tee of a pair (the offer, J01), or 3D. */
function tplNext() {
  if (!tplReady()) return;
  if (_tpl.pair) {
    const o = 1 - _tpl.cur, other = _tpl.tees[o];
    if (!tplReady(other)) {
      if (o === 1 && TPLS[_tpl.id].slots.length && other.photos.every((p) => !p)) return tplOfferOpen();
      return tplSwitch(o);
    }
  }
  cfmGo(2);
}
/** A tap on the template layer's Almashtirish: back to the editor. */
function tplEdit() {
  if (!_tpl || !_tpl.id) return;
  if (cfmOn()) { _tpl.view = "print"; if (_cfm.step !== 1) cfmGo(1); cfmSync(); return; }
  tplDlgOpen();
}

// The desktop link (W105 "Yoki tayyor shablondan boshlang"): over the stage on a
// tee; another garment follows the link to the tee with ?tpl.
document.addEventListener("click", (e) => {
  const a = e.target.closest && e.target.closest("#atd-tpl");
  if (!a || !_tplIsTee()) return;
  e.preventDefault();
  if (_tpl && _tpl.id) tplDlgOpen(); else tplPickOpen(false);
});

/** ?tpl (the hub, the desktop link, a shared link): the picker, or the template named. */
function tplFromUrl() {
  const q = new URLSearchParams(location.search);
  if (!q.has("tpl") || q.has("item")) return;
  const id = q.get("tpl"), pair = q.get("pair") === "1";
  if (productUnavailable) return; // the tee is off sale: the page says so
  if (TPLS[id] && _tplIsTee()) tplStart(id, pair);
  else tplPickOpen(pair);
}

// ── PRD-218: Atelye on desktop (LOOM_FLAGS.cfgAtelyeDesktop) ──
// From 901px with the flag on, html.cfg-atelye-d (assets/cfg-atelye.css)
// replaces today's panel with an order list on the left: Kiyim, Rang,
// O'lcham, Dizayn, Jami and the two buy buttons (today's, moved in by
// atlPlace). The list never changes shape: the tools of a print are a small
// bar under it on the stage, shown only while it is selected, next to the
// corner buttons (LOOM-310) and today's rotate handle. The sheets (LOOM-311)
// are centred dialogs, the strip (LOOM-312) only carries messages. Every
// control runs the function the phone shell runs. Built on the first switch
// to this layout, so a phone never carries the markup.
const _ATD_D = {
  chev: "M9 6l6 6-6 6",
  plus: "M12 5v14M5 12h14",
  zoom: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM21 21l-4.35-4.35M11 8v6M8 11h6",
  reset: "M3 12a9 9 0 1 0 3-6.7M3 4v6h6",
  more: "M5.5 12h.01M12 12h.01M18.5 12h.01",
  up: "M12 16V4M7 9l5-5 5 5M5 20h14",
  x: "M6 6l12 12M18 6L6 18",
};
let _atdSig = null; // the Dizayn list last drawn
let _atdBarT = 0;   // the bar's closing timer
let _atdDrag = 0;   // dragenter depth while a file is over the stage
let _atdNew = [];   // cart line ids the last "Savatga qo'shish" added

function atdBuild() {
  const studio = document.querySelector(".studio");
  if (!studio || document.getElementById("atd-panel")) return;
  const span = (k, fb) => `<span data-i18n="${k}">${CT(k, fb)}</span>`;
  const lab = (k, fb) => `data-i18n-attr="aria-label:${k}" aria-label="${_esc(CT(k, fb))}"`;
  const tip = (k, fb) => `data-i18n-attr="aria-label:${k};title:${k}" aria-label="${_esc(CT(k, fb))}" title="${_esc(CT(k, fb))}"`;
  const row = (id, k, fb, right, body) =>
    `<section class="atd-row" data-row="${id}"><div class="atd-row-h"><h2 data-i18n="${k}">${CT(k, fb)}</h2>${right}</div>${body}</section>`;
  studio.insertAdjacentHTML("beforeend",
    `<aside class="atd-panel" id="atd-panel" ${lab("cfg.settingsPanel", "Панель настройки")}>` +
      `<h1 class="atd-vh" data-i18n="cfg.panelProduct">${CT("cfg.panelProduct", "Создайте свой дизайн")}</h1>` +
      '<div class="atd-rows">' +
        row("garment", "cfg.stepGarment", "Одежда",
          `<button type="button" class="atd-link" id="atd-garment" aria-haspopup="dialog" aria-expanded="false"><b id="atd-gname"></b>${_ATL_SVG(_ATD_D.chev, 16)}</button>`, "") +
        row("color", "cfg.shirtColor", "Цвет", '<span class="atd-val" id="atd-cname"></span>',
          `<div class="atd-colors" id="atd-colors" role="group" ${lab("cfg.colorChoice", "Выбор цвета")}></div>`) +
        row("size", "cfg.size", "Размер",
          `<button type="button" class="atd-link atd-u" id="atd-table" aria-haspopup="dialog" aria-expanded="false">${span("cfg.sizeTable", "Таблица размеров")}</button>`,
          `<div class="atd-sizes" id="atd-sizes" role="group" ${lab("cfg.sizeChoice", "Выбор размера")}></div>` +
          `<p class="atd-err" id="atd-size-err" role="alert" hidden>${_ATL_SVG(_ATL_ALERT, 16)}<span></span></p>`) +
        row("design", "cfg.stepDesign", "Дизайн", '<span class="atd-val" id="atd-count"></span>',
          '<div class="atd-layers" id="atd-layers"></div>' +
          '<p class="atd-note" id="atd-note"></p>' +
          `<p class="atd-err" id="atd-up-err" role="alert" hidden>${_ATL_SVG(_ATL_ALERT, 16)}<span></span></p>` +
          '<div class="atd-add" id="atd-add">' +
            `<button type="button" class="atd-btn" id="atd-add-image">${_ATL_SVG(_ATD_D.plus, 16)}${span("cfg.railImage", "Картинка")}</button>` +
            `<button type="button" class="atd-btn" id="atd-add-text">${_ATL_SVG(_ATD_D.plus, 16)}${span("cfg.addText", "Текст")}</button>` +
          "</div>" +
          // LOOM-401 (canvas W105 / W106): the templates open over the stage (tplPickOpen).
          `<a class="atd-tpl" id="atd-tpl" href="configurator.html?slug=tshirt-regular&tpl" data-i18n="cfg.fromTemplate">${CT("cfg.fromTemplate", "Или начните с готового шаблона")}</a>`) +
      "</div>" +
      '<div class="atd-foot" id="atd-foot">' +
        `<p class="atd-total">${span("cfg.total", "Итого")}<b id="atd-price"></b></p>` +
      "</div>" +
    "</aside>" +
    `<div class="atd-side" id="atd-side" role="group" ${lab("cfg.viewMode", "Вид")}>` +
      [["front", "cfg.viewFront", "Перед"], ["back", "cfg.viewBack", "Зад"]].map(([v, k, fb]) =>
        `<button type="button" data-view="${v}" aria-pressed="false">${span(k, fb)}<i aria-hidden="true"></i></button>`).join("") +
    "</div>" +
    '<div class="atd-view" id="atd-view">' +
      `<button type="button" class="atd-ib" id="atd-zoom" aria-pressed="false" ${tip("cfg.zoomPrint", "Приблизить область печати")}>${_ATL_SVG(_ATD_D.zoom, 18)}</button>` +
      `<button type="button" class="atd-ib" id="atd-reset" ${tip("cfg.resetView", "Сброс вида")}>${_ATL_SVG(_ATD_D.reset, 18)}</button>` +
      `<button type="button" class="atd-ib" id="atd-more" aria-haspopup="dialog" aria-expanded="false" ${tip("cfg.more", "Ещё")}>${_ATL_SVG(_ATD_D.more, 18)}</button>` +
    "</div>" +
    '<p class="atd-hint" id="atd-hint" hidden></p>' +
    `<div class="atd-drop" id="atd-drop" aria-hidden="true">${_ATL_SVG(_ATD_D.up, 22)}${span("cfg.dropHere", "Перетащите файл сюда")}</div>` +
    `<div class="atd-bar" id="atd-bar" role="toolbar" data-origin="top-center" ${lab("cfg.tools", "Инструменты")}>` +
      `<div class="atd-low" id="atd-low" role="status" hidden>${_ATL_SVG(_ATL_ALERT, 18)}${span("cfg.lowDpiShort", "Низкое качество: при таком размере печать может быть размытой.")}` +
        `<button type="button" class="atd-tb" data-act="small">${span("cfg.presetS", "Малый 10 см")}</button></div>` +
      '<div class="atd-g" data-g="image">' +
        `<button type="button" class="atd-tb atd-sq" data-act="minus" ${lab("cfg.narrower", "Уменьшить")}>−</button>` +
        `<output class="atd-cm" id="atd-cm" ${lab("cfg.width", "Ширина")}></output>` +
        `<button type="button" class="atd-tb atd-sq" data-act="plus" ${lab("cfg.wider", "Увеличить")}>+</button>` +
        '<i class="atd-sep"></i>' +
        `<button type="button" class="atd-tb" data-act="center">${span("cfg.center", "По центру")}</button>` +
        `<button type="button" class="atd-tb" data-act="replace">${span("cfg.replace", "Заменить")}</button>` +
      "</div>" +
      '<div class="atd-g" data-g="text">' +
        '<input type="text" id="atd-tin" name="print-text" class="atd-tin" autocomplete="off" spellcheck="false"' +
          ` data-i18n-attr="aria-label:cfg.layerText;placeholder:cfg.textPlaceholder" aria-label="${_esc(CT("cfg.layerText", "Текст"))}" placeholder="${_esc(CT("cfg.textPlaceholder", "Введите текст…"))}" />` +
        `<button type="button" id="atd-font" class="atd-tb atl-fbtn" aria-haspopup="dialog" aria-expanded="false"><span>Arial</span>${_ATL_SVG("M6 9l6 6 6-6", 15)}</button>` +
        '<i class="atd-sep"></i>' +
        `<button type="button" class="atd-tb atd-sq atd-b" data-act="bold" aria-pressed="false" ${lab("cfg.bold", "Жирный")}>B</button>` +
        `<button type="button" class="atd-tb atd-sq atd-i" data-act="italic" aria-pressed="false" ${lab("cfg.italic", "Курсив")}>I</button>` +
        '<i class="atd-sep"></i>' +
        `<input type="color" id="atd-tcolor" class="atl-dot" value="#000000" ${lab("cfg.textColor", "Цвет текста")} />` +
      "</div>" +
    "</div>");
  const $ = (id) => document.getElementById(id);
  // The dialog's close button: a sheet has its grabber, a dialog has this.
  const head = document.querySelector("#atl-sh .atl-sh-head");
  if (head) head.insertAdjacentHTML("beforeend", `<button type="button" class="atd-x" id="atd-x" ${lab("cfg.close", "Закрыть")}>${_ATL_SVG(_ATD_D.x, 20)}</button>`);

  $("atd-panel").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled || b.closest("#atd-foot")) return;
    if (b.id === "atd-garment") return atlSheetOpen("garment", b);
    if (b.id === "atd-table") return atlSheetOpen("size", b);
    // As Rasm / Matn on the phone rail.
    if (b.id === "atd-add-image" || b.id === "atd-add-text") return $(b.id === "atd-add-image" ? "atl-image" : "atl-text").click();
    if (b.dataset.hex) return selectShirtColor(b.dataset.hex, null);
    if (b.dataset.size) return atlPickSize(b.dataset.size);
    if (b.dataset.layer) {
      if (!flatMode) setFlatMode(true);
      if (designState.activeView !== b.dataset.view) setActiveView(b.dataset.view);
      selectElement(b.dataset.layer);
    }
  });
  $("atd-side").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    // In 3D it turns the model, as on the phone; the side already shown comes back to the front of the stage.
    if (designState.activeView !== b.dataset.view) setActiveView(b.dataset.view);
    else if (!flatMode) setCameraView(b.dataset.view);
    atdSync();
  });
  $("atd-zoom").addEventListener("click", () => { p3RunItem("zoom"); atdSync(); });
  $("atd-reset").addEventListener("click", () => {
    if (!flatMode) return p3Camera("reset");
    _flatZoomOn = false;
    renderFlatEditor();
    atdSync();
  });
  $("atd-more").addEventListener("click", (e) => atlSheetOpen("more", e.currentTarget));

  // The bar under the selected print: each control runs today's function.
  const bar = $("atd-bar"), tin = $("atd-tin");
  bar.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) e.preventDefault(); }); // the text field keeps the focus
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    const el = selectedElement();
    if (!b || b.disabled || !el) return;
    const act = b.dataset.act;
    if (act === "minus" || act === "plus") return p3SetWidthCm(el, Math.max(1, Math.round(p3WidthCm(el)) + (act === "plus" ? 1 : -1)));
    if (act === "small") return p3SetWidthCm(el, 10);
    if (act === "center") return centerSelected();
    if (act === "replace") return p3Replace(el);
    const o = $(act === "bold" ? "btn-bold" : "btn-italic");
    if (o) o.click();
    renderFlatEditor();
  });
  const feed = (id, origId, type) => $(id).addEventListener(type, (e) => {
    const o = $(origId);
    if (!o) return;
    o.value = e.target.value;
    o.dispatchEvent(new Event(type));
  });
  feed("atd-tin", "text-content-input", "input");
  feed("atd-tcolor", "text-color-picker", "input");
  tin.addEventListener("input", () => { if (tin.value.trim()) atdTextErr(false); });
  // Enter or Esc end the typing; the layer stays selected.
  tin.addEventListener("keydown", (e) => {
    if (e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
    e.preventDefault();
    e.stopPropagation();
    const hand = $("atl-hand");
    if (hand && !hand.hidden) hand.focus({ preventScroll: true }); else tin.blur();
  });

  // A file dragged from the desktop lands anywhere on the stage. Capture, so
  // the 3D stage's own drop (bindImageControls) does not add it twice.
  const files = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
  studio.addEventListener("dragenter", (e) => {
    if (!_atlD() || !files(e)) return;
    if (!_atdDrag++ && !_blankOnly) atdDrop(true);
  }, true);
  studio.addEventListener("dragover", (e) => {
    if (!_atlD() || !files(e)) return;
    e.preventDefault(); // also keeps the browser from opening the file
    e.stopPropagation();
    e.dataTransfer.dropEffect = _blankOnly ? "none" : "copy";
  }, true);
  studio.addEventListener("dragleave", () => { if (_atdDrag && !--_atdDrag) atdDrop(false); }, true);
  studio.addEventListener("drop", (e) => {
    if (!_atlD() || !files(e)) return;
    e.preventDefault();
    e.stopPropagation();
    _atdDrag = 0;
    atdDrop(false);
    const f = e.dataTransfer.files[0];
    if (!f || _blankOnly) return;
    if (!flatMode) setFlatMode(true);
    _pendingLogoIsNew = true; // always a new layer, as "Rasm"
    handleImageFile(f);
  }, true);

  window.addEventListener("loom:langchange", () => { _atdSig = null; atdSync(); });
  window.addEventListener("loom:cart", atdMarkNew); // after cart.js repaints its drawer
  window.addEventListener("resize", () => { if (_atlD()) atlSyncSel(); });
  atdBuildColors();
  atlSyncColors();
}

/** The Rang row: every colour of the product (the phone stack shows five). */
function atdBuildColors() {
  const box = document.getElementById("atd-colors");
  if (!box) return;
  box.innerHTML = SHIRT_COLORS.map((def) =>
    `<button type="button" class="atl-sw" data-hex="${_esc(def.hex)}" aria-label="${_esc(colorLabel(def))}" title="${_esc(colorLabel(def))}"${def.available === false ? " disabled" : ""}>` +
    `<i style="background-color:${_esc(def.hex)}"></i></button>`).join("");
}

/** The order list and the stage controls follow the state (called by atlSyncStrip). */
function atdSync() {
  const panel = document.getElementById("atd-panel");
  if (!panel || !_atlD()) return;
  const $ = (id) => document.getElementById(id);
  const set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  const change = CT("cfg.changeGarment", "Сменить товар");
  const gname = currentProduct ? productName(currentProduct) : change;
  set($("atd-gname"), gname);
  $("atd-garment").setAttribute("aria-label", currentProduct ? change + ": " + gname : change);
  set($("atd-cname"), getColorName(designState.shirtColor) || "");

  // O'lcham: a refused cart / buy tap outlines the free sizes and says why.
  atlSyncSizes($("atd-sizes"));
  const need = !!_atlNeed && !selectedSize;
  panel.classList.toggle("need", need);
  const serr = $("atd-size-err");
  set(serr.lastElementChild, need ? CT("cfg.needSizeCart", "Выберите размер — и мы добавим в корзину") : "");
  serr.hidden = !need;

  // Dizayn: every print of both faces, the topmost first.
  const up = !!_atlMsg && _atlMsg.kind === "load";
  const drawable = (e) => (e.type === "text" ? !!e.content : !!e.img);
  const rows = _blankOnly ? [] : ["front", "back"].flatMap((v) =>
    elementsOf(v).filter(drawable).reverse().map((el) => [v, el]));
  const isSel = (v, el) => flatMode && v === designState.activeView && el.id === designState[v].selId;
  const sig = [up, _blankOnly].concat(rows.map(([v, el]) =>
    [v, el.id, el.type === "text" ? el.content : el.name, isSel(v, el)].join("\u0001"))).join("\u0002");
  if (sig !== _atdSig) {
    _atdSig = sig;
    const list = $("atd-layers");
    const keep = list.contains(document.activeElement) ? document.activeElement.dataset.layer : null;
    const side = { front: ["cfg.viewFront", "Перед"], back: ["cfg.viewBack", "Зад"] };
    list.innerHTML =
      (up ? '<div class="atd-lrow atd-up" role="status"><span class="atd-th"><i class="atl-spin"></i></span>' +
        `<span><b data-i18n="cfg.uploading">${CT("cfg.uploading", "Загружаем картинку…")}</b><span class="atd-prog"><i></i></span></span></div>` : "") +
      rows.map(([v, el]) => {
        const text = el.type === "text";
        const k = text ? null : ["cfg.railImage", "Картинка"];
        const name = text ? _esc(el.content) : el.name ? _esc(el.name) : `<span data-i18n="${k[0]}">${CT(k[0], k[1])}</span>`;
        return `<button type="button" class="atd-lrow" data-layer="${_esc(el.id)}" data-view="${v}"${isSel(v, el) ? ' aria-current="true"' : ""}>` +
          `<span class="atd-th">${text ? "<b>Aa</b>" : '<img alt="" width="36" height="36" decoding="async" />'}</span>` +
          `<span><b>${name}</b><i data-i18n="${side[v][0]}">${CT(side[v][0], side[v][1])}</i></span></button>`;
      }).join("");
    rows.forEach(([, el]) => {
      if (el.type !== "image") return;
      const img = list.querySelector(`[data-layer="${el.id}"] img`);
      if (img) img.src = el.img.src;
    });
    const again = keep && list.querySelector(`[data-layer="${keep}"]`);
    if (again) again.focus({ preventScroll: true });
  }
  set($("atd-count"), _blankOnly ? CT("lab.soon", "Скоро") : rows.length ? String(rows.length) : "");
  set($("atd-note"), _blankOnly ? unsoldText("print_unavailable")
    : rows.length || up ? "" : CT("cfg.step1Lead", "Загрузите картинку или напишите текст — вы сразу увидите её на одежде."));
  $("atd-note").hidden = !$("atd-note").textContent;
  const uerr = $("atd-up-err");
  const utext = _atlMsg && _atlMsg.kind === "err" && /^cfg\.uploadErr/.test(_atlMsg.key) ? CT(_atlMsg.key, _atlMsg.fb) : "";
  set(uerr.lastElementChild, utext);
  uerr.hidden = !utext;
  $("atd-add").hidden = _blankOnly;
  $("atd-tpl").hidden = _blankOnly;

  // Stage: Old / Orqa with their layer counts, the zoom, the hint.
  $("atd-side").hidden = _blankOnly;
  $("atd-side").querySelectorAll("button").forEach((b) => {
    const n = elementsOf(b.dataset.view).filter(drawable).length;
    b.setAttribute("aria-pressed", String(b.dataset.view === designState.activeView));
    set(b.lastElementChild, n ? String(n) : "");
    b.setAttribute("aria-label", b.firstElementChild.textContent + (n ? ", " + CT("cfg.layers", "Слои") + ": " + n : ""));
  });
  $("atd-zoom").hidden = $("atd-more").hidden = _blankOnly; // nothing to zoom to, save or reset
  $("atd-zoom").setAttribute("aria-pressed", String(flatMode && _flatZoomOn));
  $("atd-reset").hidden = flatMode ? !_flatZoomOn : !_preview3DReady;
  const hk = _atlMsg || _blankOnly ? null
    : !flatMode ? (_preview3DReady ? ["cfg.hint3d", "Тяните мышью, чтобы повернуть. Редактирование — в 2D."] : null)
    : _viewHasContent(designState.activeView) && !selectedElement() ? ["cfg.flatHint", "Тяните дизайн — двигать · углы — размер · кружок — поворот"] : null;
  set($("atd-hint"), hk ? CT(hk[0], hk[1]) : "");
  $("atd-hint").hidden = !hk;
}

/** A refused cart / buy tap moves the focus to the size row. */
function atdFocusSizes() {
  if (!_atlD()) return;
  const b = document.querySelector("#atd-sizes button:not(:disabled)");
  if (b) b.focus();
}

/** Show or hide the bar under the print (open 250 ms, close 150 ms; CSS .is-open / .is-closing). */
function atdBarShow(on) {
  const bar = document.getElementById("atd-bar");
  if (on === bar.classList.contains("is-open")) return;
  clearTimeout(_atdBarT);
  bar.classList.toggle("is-open", on);
  bar.classList.toggle("is-closing", !on);
  if (on) return;
  if (bar.contains(document.activeElement)) document.activeElement.blur();
  _atdBarT = setTimeout(() => bar.classList.remove("is-closing"), 150);
}

/**
 * Place the bar under the selected print (over it when there is no room
 * below) and show the print in its controls. No box: hidden, unless the
 * selected text is empty for a moment while it is being retyped.
 */
function atdBarPlace(el, b, c, cr, safe) {
  const bar = document.getElementById("atd-bar");
  if (!bar) return;
  let cx, lo, hi; // the print's centre, and its top and bottom edge with the buttons on them
  if (b) {
    const ys = c.map((p) => cr.top + p.y);
    cx = cr.left + b.cx;
    lo = Math.min(...ys) - FLAT_ROTATE_OFFSET - FLAT_HANDLE_R;
    hi = Math.max(...ys) + 22;
  } else {
    el = _atlD() && flatMode && !_atlSh && _flatCv && _flatRect ? selectedElement() : null;
    if (!el || el.type !== "text") return atdBarShow(false);
    cr = _flatCv.getBoundingClientRect();
    safe = _atlSelSafe();
    cx = cr.left + _flatRect.x + _flatRect.w / 2;
    lo = hi = cr.top + _flatRect.y + _flatRect.h * 0.4;
  }
  const text = el.type === "text";
  bar.dataset.g = text ? "text" : "image";
  document.getElementById("atd-low").hidden = text || !el._lowDpi;
  if (text) {
    const tin = document.getElementById("atd-tin");
    const v = el.placeholder ? "" : el.content;
    if (document.activeElement !== tin && tin.value !== v) tin.value = v;
    fontBtnsSync(el.font);
    document.getElementById("atd-tcolor").value = el.color;
    bar.querySelector(".atd-b").setAttribute("aria-pressed", String(!!el.bold));
    bar.querySelector(".atd-i").setAttribute("aria-pressed", String(!!el.italic));
  } else {
    const cm = _flatCmSize(b, _flatRect)[0];
    const out = document.getElementById("atd-cm");
    const t = cm + " " + CT("cfg.cm", "см");
    if (out.textContent !== t) out.textContent = t;
    bar.querySelector('[data-act="plus"]').disabled = cm >= PLATEN_CM.w;
    bar.querySelector('[data-act="minus"]').disabled = cm <= 1;
  }
  const w = bar.offsetWidth, h = bar.offsetHeight;
  let top = hi + 10, origin = "top-center";
  if (top + h > safe.b) { top = Math.max(safe.t, lo - 10 - h); origin = "bottom-center"; }
  bar.dataset.origin = origin;
  bar.style.left = Math.round(Math.max(safe.l, Math.min(safe.r - w, cx - w / 2))) + "px";
  bar.style.top = Math.round(top) + "px";
  atdBarShow(true);
}

/** Typing starts in the bar's field. err: the empty-text look (cart refused). */
function atdTextFocus(err) {
  if (_atlSh) atlSheetClose(false);
  if (!flatMode) setFlatMode(true);
  renderFlatEditor(); // the bar lands on the layer
  const tin = document.getElementById("atd-tin");
  if (!tin) return false;
  atdTextErr(!!err);
  if (err) showToast(CT("cfg.untouchedTextCart", "Введите текст или удалите этот текстовый слой, чтобы добавить товар в корзину."), "error");
  tin.focus({ preventScroll: true });
  return true;
}

function atdTextErr(on) {
  const tin = document.getElementById("atd-tin");
  tin.classList.toggle("is-err", on);
  if (on) tin.setAttribute("aria-invalid", "true"); else tin.removeAttribute("aria-invalid");
}

/** Nusxa olish: the same print again, a step down and right, selected. */
function atdDuplicate(el) {
  const st = designState[designState.activeView];
  markUndo("duplicate");
  const copy = Object.assign({}, el, { id: _uid(), nx: Math.min(1, el.nx + 0.06), ny: Math.min(1, el.ny + 0.06) });
  st.elements.push(copy);
  st.selId = copy.id;
  if (uploadedFileData[el.id]) uploadedFileData[copy.id] = uploadedFileData[el.id];
  syncPanelFromState();
  redrawActive();
  updateViewToggleMarkers();
  refreshPriceLabels();
}

/** The print area lights up while a file is over the stage. */
function atdDrop(on) {
  document.documentElement.classList.toggle("atd-drag", on);
  const d = document.getElementById("atd-drop");
  if (!on || !d) return;
  const r = flatMode && _flatCv && _flatRect;
  const cr = r ? _flatCv.getBoundingClientRect() : document.getElementById("three-container").getBoundingClientRect();
  // In 3D there is no print rectangle on screen: the middle of the stage.
  const box = r ? { x: cr.left + _flatRect.x, y: cr.top + _flatRect.y, w: _flatRect.w, h: _flatRect.h }
    : { x: cr.left + cr.width * 0.33, y: cr.top + cr.height * 0.27, w: cr.width * 0.34, h: cr.height * 0.46 };
  d.style.left = Math.round(box.x) + "px";
  d.style.top = Math.round(box.y) + "px";
  d.style.width = Math.round(box.w) + "px";
  d.style.height = Math.round(box.h) + "px";
}

/** Mahsulotni o'zgartirish: every active product, a picture, its price. */
function atdGarmentDialog(body) {
  p3EnsureGarments(); // fetches the list once; p3RenderGarments re-renders this
  const list = _p3Products.length ? _p3Products : currentProduct ? [currentProduct] : [];
  const slug = currentProduct && currentProduct.slug;
  const cur = CT("cfg.currency", "сум");
  body.innerHTML = '<div class="atd-gt">' + list.map((p) =>
    `<button type="button" class="atd-gtile" data-slug="${_esc(p.slug)}" aria-pressed="${p.slug === slug}">` +
      '<span class="atd-gimg"><img alt="" width="112" height="112" decoding="async" /></span>' +
      `<span class="atd-gtx"><b>${_esc(productName(p))}</b><span>${_esc(new Intl.NumberFormat("ru-RU").format(p.price))} ${_esc(cur)}</span></span>` +
      (p.product_type === "blank" ? `<i data-i18n="cfg.blankNote">${CT("cfg.blankNote", "Этот товар продаётся без принта")}</i>` : "") +
    "</button>").join("") + "</div>" +
    `<p class="atl-sh-note" data-i18n="cfg.garmentMove">${CT("cfg.garmentMove", "Ваш дизайн перейдёт на новую одежду. Кепка и брюки пока без принта.")}</p>`;
  // The photo when there is one, else the product's flat art (as the phone cards).
  body.querySelectorAll(".atd-gtile").forEach((b, i) => {
    const p = list[i], img = b.querySelector("img");
    const fa = p.config && p.config.flat_art && p.config.flat_art.front;
    let fb = (fa && (fa.src_small || fa.src)) || (_p3Base && _p3Base.art.front.srcSmall);
    img.addEventListener("error", () => { if (fb) { img.src = fb; fb = null; } else img.remove(); });
    img.src = p.thumbnail_url || fb || "";
  });
}

/**
 * Savatga qo'shish on desktop: the header's cart drawer (cart.js, LOOM-333)
 * with the new line marked. False = no drawer here (inside Telegram, or an
 * older cart.js): the caller opens the cart as today.
 */
function atdHandoff(had, from) {
  const C = window.LOOM_CART;
  if (!had || !_atlD() || !C.openDrawer || document.documentElement.classList.contains("tma")) return false;
  _atdNew = ((C.state || {}).items || []).map((i) => String(i.id)).filter((id) => had.indexOf(id) < 0);
  C.openDrawer(from);
  atdMarkNew();
  return true;
}

function atdMarkNew() {
  const p = _atdNew.length && document.querySelector(".atl-drw");
  if (!p) { _atdNew = []; return; }
  p.querySelectorAll("[data-id]").forEach((r) => {
    if (_atdNew.indexOf(r.getAttribute("data-id")) < 0 || r.classList.contains("atd-new")) return;
    r.classList.add("atd-new");
    const tx = r.querySelector(".atl-drw-top"); // its own line under the name and the price
    if (tx) tx.insertAdjacentHTML("afterend", `<span class="atd-newtag" data-i18n="cfg.justAdded">${CT("cfg.justAdded", "только что добавлено")}</span>`);
  });
}

// ── LOOM-298: desktop accordion stepper (LOOM_FLAGS.cfgDesktop) ──
// One header per step over today's panel bodies (step 1 #tab-color, step 2
// the design dock, step 3 #tab-summary); CSS under html.cfg-desk3 orders
// them header, body, header, body and pins .panel-foot. A completed step is
// its header with a summary line and "O'zgartirish", which reopens it.
let _d3Step = null; // the step the panel last scrolled to the top for

function bindDesktopFlow() {
  if (!desktopFlowEnabled()) return;
  const sheet = document.getElementById("studio-sheet");
  if (!sheet || sheet.querySelector(".d3-st")) return;
  sheet.insertAdjacentHTML("beforeend", P3_STEPS.map((s, i) =>
    `<button type="button" class="d3-st" data-step="${s}">` +
      `<span class="step-num"><span>${i + 1}</span></span>` +
      `<span class="d3-t"><b data-i18n="${P3_NAME[s][0]}">${CT(P3_NAME[s][0], P3_NAME[s][1])}</b><small></small></span>` +
      `<span class="d3-e" data-i18n="cfg.change">${CT("cfg.change", "Изменить")}</span>` +
    `</button>`).join(""));
  sheet.addEventListener("click", (e) => {
    const b = e.target.closest(".d3-st");
    if (b && _d3() && b.dataset.st === "done") setStep(b.dataset.step);
  });
  window.addEventListener("loom:langchange", d3Sync); // the colour and garment names
  window.addEventListener("keydown", _d3TrapTab);
  const cv = document.getElementById("flat-canvas");
  if (cv) cv.addEventListener("wheel", _d3Wheel, { passive: false });
  // The class follows the breakpoint, so a resize across 900px swaps layouts.
  const mq = window.matchMedia("(min-width: 901px)");
  const apply = () => {
    document.documentElement.classList.toggle("cfg-desk3", mq.matches);
    _d3Step = null;
    updateStepNext();
    updateCartCta();
    p3SyncPlace();
  };
  mq.addEventListener("change", () => {
    apply();
    // Widening a phone-layout page with cfgPhone off can leave the old flow
    // on Dizayn with no size: step 1 must not then show as done.
    if (_d3() && !sizeChosen() && currentStep !== "color") setStep("color");
  });
  apply();
}

/** LOOM-299: Enter on the page (not on a control, no dialog open) runs the foot's primary CTA. */
function _d3Enter(e, ae) {
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  // A focused control keeps its own Enter: a button clicks itself.
  if (ae && ae !== document.body && ae.closest('button, a[href], summary, [contenteditable="true"], [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="option"], [role="menuitem"], [role="switch"]')) return false;
  if (document.querySelector(".flat-add-sheet.open") || _atlSh) return false;
  const cta = ["btn-step-next", "btn-add-to-cart"].map((id) => document.getElementById(id))
    .find((b) => b && !b.disabled && b.getClientRects().length);
  if (!cta) return false;
  e.preventDefault();
  cta.click();
  return true;
}

/** LOOM-299: in 3D the arrows turn the camera round the garment; designState stays as it is. */
function _d3Orbit(e) {
  const k = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
  if (!k || !camera || !controls) return;
  e.preventDefault();
  stopCamMotion();
  const s = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  s.theta += k[0] * Math.PI / 12;
  s.phi = Math.max(controls.minPolarAngle, Math.min(controls.maxPolarAngle, s.phi + k[1] * Math.PI / 24));
  camera.position.setFromSpherical(s).add(controls.target);
  controls.update();
  if (renderer && scene) { updateStudioRig(); renderer.render(scene, camera); }
}

/** LOOM-299: the wheel over the selected element or its corner resizes it (2D, desktop flow). */
function _d3Wheel(e) {
  if (!_d3() || !flatMode || !e.deltaY) return;
  const el = _flatActiveEl();
  const b = el && _flatBoxes[el.id];
  if (!b) return;
  // Step 3 draws no handles (_flatUI is null there), so the element's own box counts too.
  const p = _flatLocal(e);
  const hit = _flatHitTest(p.x, p.y);
  if (!(hit && hit.type !== "rotate") && !_flatPointInQuad(p.x, p.y, _flatCorners(b))) return;
  e.preventDefault();
  const f = e.deltaY < 0 ? 1.05 : 1 / 1.05;
  _flatApplyScale(el, (el.type === "text" ? el.size : el.scalePct) * f);
  redrawActive();
  p3SyncPlace();
}

/** LOOM-299: Tab stays inside an open dialog's card on the desktop flow. */
function _d3TrapTab(e) {
  if (e.key !== "Tab" || !_d3()) return;
  const card = document.querySelector(".flat-add-sheet.open .flat-add-card");
  if (!card) return;
  const f = [...card.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((x) => !x.disabled && x.getClientRects().length);
  if (!f.length) return;
  const i = f.indexOf(document.activeElement);
  e.preventDefault();
  f[e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i + 1) % f.length].focus();
}

/** Header states and the done steps' summary lines follow currentStep. */
function d3Sync() {
  if (!_d3()) return;
  const i = P3_STEPS.indexOf(currentStep);
  document.querySelectorAll(".d3-st").forEach((b) => {
    const j = P3_STEPS.indexOf(b.dataset.step);
    const st = j < i ? "done" : j === i ? "now" : "todo";
    b.dataset.st = st;
    b.setAttribute("aria-expanded", String(st === "now"));
    b.setAttribute("aria-disabled", String(st !== "done"));
    if (st === "now") b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current");
    b.querySelector("small").textContent = st === "done" ? d3Summary(b.dataset.step) : "";
  });
  // A new step starts at the panel's top: the done steps are one line each.
  if (_d3Step !== currentStep) {
    _d3Step = currentStep;
    const sheet = document.getElementById("studio-sheet");
    if (sheet) sheet.scrollTop = 0;
  }
}

/** "Futbolka · Qora · M" for step 1; the layers' text and file names for step 2. */
function d3Summary(step) {
  if (step === "color") {
    return [currentProduct && productName(currentProduct), getColorName(designState.shirtColor), selectedSize]
      .filter(Boolean).join(" · ");
  }
  return ["front", "back"].flatMap((v) => designState[v].elements)
    .map((e) => (e.type === "text" ? e.content : e.img && e.name))
    .filter(Boolean).join(" · ");
}

/** LOOM-294: outline the step 2 tiles (the need-size look); replays on every refused tap. */
function p3NeedDesign(on) {
  ["btn-add-logo", "btn-add-text"].forEach((id) => {
    const t = document.getElementById(id);
    if (!t) return;
    t.classList.remove("need-design");
    if (!on) return;
    void t.offsetWidth;
    t.classList.add("need-design");
  });
}

function bindPhoneFlow() {
  // LOOM-298: the desktop accordion runs on the same steps, garment cards
  // and step 3 overlays, so either flag builds them.
  if (!phoneFlowEnabled() && !desktopFlowEnabled()) return;
  if (phoneFlowEnabled()) document.documentElement.classList.add("cfg-phone3");
  _p3SnapshotBase(); // before any product's config lands on the built-in garment
  window.addEventListener("loom:langchange", p3RenderGarments); // names are per language
  // Completed segments go back; the current and later ones do nothing.
  document.querySelectorAll(".p3-seg").forEach((b) => {
    b.addEventListener("click", () => {
      if (!_p3()) return;
      if (P3_STEPS.indexOf(b.dataset.step) < P3_STEPS.indexOf(currentStep)) setStep(b.dataset.step);
    });
  });
  // The phone CTA carries the server price shown on the page
  // (refreshPriceLabels); the desktop foot has its own price row.
  if (phoneFlowEnabled()) {
    ["btn-step-next", "btn-add-to-cart"].forEach((id) => {
      const btn = document.getElementById(id);
      if (!btn || btn.querySelector(".cta-price")) return;
      const span = document.createElement("span");
      span.className = "cta-price";
      btn.appendChild(span);
    });
    refreshPriceLabels();
    window.addEventListener("loom:langchange", refreshPriceLabels); // the currency word
  }
  p3BuildPlace();
  bindDesktopFlow();
  if (_flow3()) setStep("color");
  if (phoneFlowEnabled()) bindTmaButtons();
}

// ── LOOM-297: the phone shell inside Telegram ──────────────────
// LOOM-314: the Atelye shell (cfgAtelye) uses the same binding. There
// html.tma-atl hides the action bar and Orqaga: MainButton is always
// "Savatga qo'shish · <price>" in #D93529, SecondaryButton (7.10+) is
// Hozir sotib olish (older clients keep it in the page, html.tma-atl-buy),
// and BackButton closes the text bar, else the sheet, else the selection,
// else goes back a page, else home (LOOM-366: an ad link lands here with
// no page behind).
// Telegram's MainButton mirrors the bar's primary CTA, SecondaryButton
// (Bot API 7.10+) is Buy now, BackButton goes back a step; html.tma-cfg hides
// the site header and the bar. Bound only inside Telegram with cfgPhone on,
// and only while the phone shell applies (<= 900px), so nothing changes
// anywhere else. html.tma comes from assets/tma.js, which also loads the SDK.
let _tma = null;      // Telegram.WebApp once bound
let _tmaOn = false;   // the mode is applied now
let _tmaBusy = false; // add to cart / buy now running from a Telegram button

function bindTmaButtons() {
  if (!document.documentElement.classList.contains("tma")) return;
  const start = () => {
    const W = window.Telegram && window.Telegram.WebApp;
    if (_tma || !W || !W.MainButton) return;
    _tma = W;
    const buyStep = () => currentStep === "order" || _blankOnly;
    // Atelye: a press with no size asks on the strip; the size tap replays it.
    const atlCart = () => { if (!_tmaBusy) tmaRun(W.MainButton, () => { trackStep("cfg_cart"); return addToCart(); }); };
    const atlBuy = () => { if (!_tmaBusy) tmaRun(W.SecondaryButton, buyNow); };
    W.MainButton.onClick(() => {
      if (!_tmaOn || _tmaBusy) return;
      if (cfmOn()) { // the canvas flow: MainButton is its one button
        if (_cfm.step === 2) tmaRun(W.MainButton, cfmCta); else cfmCta();
        return;
      }
      if (_atl()) { if (!atlAskSize(atlCart)) atlCart(); return; }
      if (!buyStep()) { document.getElementById("btn-step-next")?.click(); return; }
      tmaRun(W.MainButton, () => { trackStep("cfg_cart"); return addToCart(); });
    });
    if (W.SecondaryButton) W.SecondaryButton.onClick(() => {
      if (!_tmaOn || _tmaBusy) return;
      if (_atl()) { if (!atlAskSize(atlBuy)) atlBuy(); return; }
      tmaRun(W.SecondaryButton, buyNow);
    });
    W.BackButton.onClick(() => {
      if (_tmaOn && !_tmaBusy && _atl()) return atlTmaBack();
      const i = P3_STEPS.indexOf(currentStep);
      if (_tmaOn && !_tmaBusy && i > 0) setStep(P3_STEPS[i - 1]);
    });
    W.onEvent("safeAreaChanged", tmaSync);
    W.onEvent("contentSafeAreaChanged", tmaSync);
    window.addEventListener("resize", tmaSync);
    // Telegram keeps its buttons across page loads: clear them when leaving
    // (checkout, cart), restore them if the page comes back from bfcache.
    window.addEventListener("pagehide", () => {
      if (!_tmaOn) return;
      W.MainButton.hide();
      W.BackButton.hide();
      if (W.SecondaryButton) W.SecondaryButton.hide();
      _tmaOn = false;
      _tmaBack = null;
    });
    window.addEventListener("pageshow", (e) => { if (e.persisted) tmaSync(); });
    tmaSync();
  };
  if (window.Telegram && window.Telegram.WebApp) start();
  else window.addEventListener("loom:tma-ready", start, { once: true });
}

/** Progress on the tapped button until fn settles; other taps wait. */
async function tmaRun(btn, fn) {
  _tmaBusy = true;
  btn.showProgress(false);
  btn.disable();
  try { await fn(); } finally {
    _tmaBusy = false;
    btn.hideProgress();
    btn.enable();
    tmaSync();
  }
}

/** Apply or clear the mode and copy the bar's current state to Telegram. */
function tmaSync() {
  const W = _tma;
  if (!W || _tmaBusy) return;
  const root = document.documentElement;
  const atl = _atl(); // LOOM-314
  const on = _p3() || atl;
  const hasSec = !!W.SecondaryButton && W.isVersionAtLeast("7.10");
  if (!on) {
    if (!_tmaOn) return;
    root.classList.remove("tma-cfg", "tma-buy", "tma-atl", "tma-atl-buy");
    root.style.removeProperty("--tma-top");
    root.style.removeProperty("--tma-bottom");
    W.MainButton.hide();
    W.BackButton.hide();
    if (hasSec) W.SecondaryButton.hide();
    _tmaOn = false;
    _tmaBack = null;
    return;
  }
  // Inset API is 8.0+; without it the CSS falls back to env(safe-area-inset-*).
  const s = W.safeAreaInset || {}, c = W.contentSafeAreaInset || {};
  if (W.isVersionAtLeast("8.0")) {
    root.style.setProperty("--tma-top", ((s.top || 0) + (c.top || 0)) + "px");
    root.style.setProperty("--tma-bottom", ((s.bottom || 0) + (c.bottom || 0)) + "px");
  }
  _tmaOn = true;
  if (atl && cfmOn()) {
    root.classList.add("tma-atl");
    root.classList.remove("tma-atl-buy"); // no Hozir sotib olish on the phone
    W.MainButton.setParams(cfmTmaParams());
    if (hasSec) W.SecondaryButton.hide();
    _tmaBack = null;
    tmaBackSync();
    return;
  }
  if (atl) {
    root.classList.add("tma-atl");
    const price = document.getElementById("atl-price");
    W.MainButton.setParams({
      text: [CT("cfg.addToBag", "Добавить в корзину"), price && price.textContent].filter(Boolean).join(" · "),
      color: "#D93529", text_color: "#ffffff", is_active: true, is_visible: true,
    });
    if (hasSec) W.SecondaryButton.setParams({ text: CT("cfg.buyNow", "Купить сейчас"), position: "left", is_active: true, is_visible: true });
    root.classList.toggle("tma-atl-buy", !hasSec); // old client: Hozir sotib olish stays in the page
    _tmaBack = null;
    tmaBackSync();
    return;
  }
  root.classList.add("tma-cfg");
  const buy = currentStep === "order" || _blankOnly;
  const src = document.getElementById(buy ? "btn-add-to-cart" : "btn-step-next");
  const label = src && src.querySelector("span[data-i18n]");
  const price = src && src.querySelector(".cta-price");
  W.MainButton.setParams({
    text: [label && label.textContent, price && price.textContent].filter(Boolean).join(" · "),
    color: "#fc5044", text_color: "#ffffff", is_active: true, is_visible: true,
  });
  if (P3_STEPS.indexOf(currentStep) > 0) W.BackButton.show(); else W.BackButton.hide();
  if (hasSec) {
    const t = document.querySelector("#btn-place-order span[data-i18n]");
    W.SecondaryButton.setParams({ text: t ? t.textContent : "", position: "left", is_active: true, is_visible: buy });
  }
  root.classList.toggle("tma-buy", buy && !hasSec); // old client: Buy now stays in the page
}

let _tmaBack = null; // LOOM-314: BackButton shown (true) / hidden (false); null = unknown

/** Atelye: show BackButton while something can close or a page lies behind. */
function tmaBackSync() {
  if (!_tma || !_tmaOn || _tmaBusy || !_atl()) return;
  // Always: with nothing to close and no page behind (an ad opened the Mini
  // App right here), it goes to the home page (LOOM-366).
  const on = true;
  if (on === _tmaBack) return;
  _tmaBack = on;
  if (on) _tma.BackButton.show(); else _tma.BackButton.hide();
}

/** Atelye BackButton: text bar, then sheet, then selection, then the previous page (LOOM-306:A-8). */
function atlTmaBack() {
  if (_atlKb) atlTextClose();
  else if (_atlSh) atlSheetClose();
  else if (_cfm && _cfm.wheel) cfmWheelClose();
  else if (flatMode && selectedElement()) { selectElement(null); renderFlatEditor(); }
  else if (cfmOn() && _cfm.step > 0) cfmGo(_cfm.step - 1);
  else if (_atlHasPrev()) history.back();
  else location.href = "/";
  tmaBackSync();
}

// ── LOOM-295: step 3 Joylash ───────────────────────────────────
// Over the preview: 2D|3D and Old|Orqa top-left (today's toggles, moved by
// the phone stylesheet), "Ko'proq" top-right (LOOM-296's sheet) and, in 3D,
// one camera row on the bottom edge. Under it: three print-width presets and
// the element's actions. 3D stays look-only (EDIT_ON_3D): the panel hides.
// Built only while the flag is on, so the flag-off page has none of it.
const P3_PRESETS = [
  [10, "cfg.presetS", "Малый 10 см"],
  [20, "cfg.presetM", "Средний 20 см"],
  [28, "cfg.presetL", "Крупный 28 см"],
];
const _P3_ICON = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const _P3_RESET_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><polyline points="3 4 3 10 9 10"/></svg>';

function p3BuildPlace() {
  const studio = document.querySelector(".studio");
  const tab = document.getElementById("tab-summary");
  if (!studio || !tab || document.getElementById("p3-place")) return;
  // Text in the current language now; data-i18n keeps it right on a switch.
  const span = (k, fb) => `<span data-i18n="${k}">${CT(k, fb)}</span>`;
  const reset = CT("cfg.resetView", "Сброс вида");
  studio.insertAdjacentHTML("beforeend",
    `<button type="button" id="p3-more" class="stage-chip p3-more" aria-haspopup="dialog" aria-expanded="false">` +
      _P3_ICON("M5.5 12h.01M12 12h.01M18.5 12h.01") + span("cfg.more", "Ещё") + `</button>` +
    `<div class="p3-cam" id="p3-cam" role="group" data-i18n-attr="aria-label:cfg.preview" aria-label="${CT("cfg.preview", "Предпросмотр")}" hidden>` +
      `<button type="button" class="view-btn" data-cam="front">${span("cfg.viewFront", "Перед")}</button>` +
      `<button type="button" class="view-btn" data-cam="side">${span("cfg.camSide", "Сбоку")}</button>` +
      `<button type="button" class="view-btn" data-cam="back">${span("cfg.viewBack", "Зад")}</button>` +
      `<button type="button" class="view-btn" data-cam="reset" data-i18n-attr="aria-label:cfg.resetView;title:cfg.resetView" aria-label="${reset}" title="${reset}">${_P3_RESET_ICON}</button>` +
    `</div>`);
  tab.insertAdjacentHTML("afterbegin",
    `<div class="p3-place" id="p3-place">` +
      `<div class="p3-pre" role="group" data-i18n-attr="aria-label:cfg.sizeSlider" aria-label="${CT("cfg.sizeSlider", "Размер")}">` +
        P3_PRESETS.map(([cm, k, fb]) => `<button type="button" class="dock-pill" data-cm="${cm}" aria-pressed="false">${span(k, fb)}</button>`).join("") +
      `</div>` +
      `<div class="p3-acts">` +
        `<button type="button" class="p3-act" data-act="center">${_P3_ICON("M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4M12 5.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13z")}${span("cfg.center", "По центру")}</button>` +
        `<button type="button" class="p3-act" data-act="replace">${_P3_ICON("M4 8.5h14l-3.5-3.5M20 15.5H6l3.5 3.5")}${span("cfg.replace", "Заменить")}</button>` +
        `<button type="button" class="p3-act" data-act="remove">${_P3_ICON("M4.5 7h15M10 4h4M6.5 7l.9 12.5h9.2L17.5 7M10 11v5M14 11v5")}${span("cfg.remove", "Удалить")}</button>` +
      `</div>` +
    `</div>`);

  p3BuildSheet(studio, span);
  document.getElementById("p3-more").addEventListener("click", p3SheetOpen);
  document.getElementById("p3-cam").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cam]");
    if (b) p3Camera(b.dataset.cam);
  });
  const place = document.getElementById("p3-place");
  place.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    const el = selectedElement();
    if (!b || !el) return;
    if (b.dataset.cm) return p3SetWidthCm(el, +b.dataset.cm);
    // AC-2: "Markazga" centres both ways; desktop's centerSelected stays horizontal-only.
    if (b.dataset.act === "center") { el.ny = 0.5; return centerSelected(); }
    if (b.dataset.act === "remove") return deleteElement(el.id);
    if (b.dataset.act === "replace") return p3Replace(el);
  });
}

// ── LOOM-311: the Atelye bottom sheet ──────────────────────────
// One sheet, five contents: Kiyim, Ko'proq, Qatlamlar, O'lchamlar jadvali
// and "Nima qo'shamiz?". It opens at peek (160 px; the size table at half),
// the grabber cycles peek → half → full and a drag snaps to the nearest
// height. A transparent shade under it takes the tap on the garment (close)
// and keeps the page still. While it is open html.atl-sheet hides the rail,
// the strip and the corner buttons. Every tile runs today's function.
const ATL_SH_LVLS = ["peek", "half", "full"];
const ATL_SH_TITLE = {
  garment: ["cfg.stepGarment", "Одежда"],
  more: ["cfg.more", "Ещё"],
  layers: ["cfg.layers", "Слои"],
  size: ["cfg.sizeTable", "Таблица размеров"],
  add: ["cfg.addWhat", "Что добавим?"],
  font: ["cfg.font", "Шрифт"],
};
// Ko'proq: the six tools, icons from the step 3 list (P3_MORE).
const ATL_SH_MORE = [
  ["layers", "cfg.layers", "Слои"],
  ["zoom", "cfg.zoomIn", "Приблизить"],
  ["png", "cfg.savePngShort", "Сохранить PNG"],
  ["save", "cfg.saveLayout", "Сохранить макет"],
  ["load", "cfg.loadLayout", "Открыть макет"],
  ["reset", "cfg.resetLayout", "Сброс"],
];
let _atlSh = null; // { view, trigger } while open

function atlSheetHtml() {
  return '<div class="atl-shade" id="atl-shade" hidden></div>' +
    '<div class="atl-sh" id="atl-sh" data-ov role="dialog" aria-modal="true" aria-labelledby="atl-sh-title" data-lvl="peek" hidden>' +
      // The grabber spans the head row beside the aside (a 44 px band), the title drawn under it.
      '<div class="atl-sh-head">' +
        `<button type="button" class="atl-grab" id="atl-grab" data-i18n-attr="aria-label:cfg.sheetResize" aria-label="${_esc(CT("cfg.sheetResize", "Изменить высоту панели"))}"></button>` +
        '<h2 class="atl-sh-title" id="atl-sh-title"></h2><span class="atl-sh-aside" id="atl-sh-aside"></span>' +
      "</div>" +
      '<div class="atl-sh-body" id="atl-sh-body"></div>' +
    "</div>";
}

const _atlShSpan = (k, fb) => `<span data-i18n="${k}">${CT(k, fb)}</span>`;
const _atlShIc = (d, w) => `<svg viewBox="0 0 24 24" width="${w || 20}" height="${w || 20}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

function atlSheetOpen(view, trigger) {
  const sh = document.getElementById("atl-sh");
  if (!sh || !_atl()) return;
  const was = !!_atlSh;
  if (!was) {
    // One sheet at a time: today's sheets give way.
    p3SheetClose();
    _flatCloseAddSheet();
    _atlSh = { trigger: trigger || null };
  }
  _atlSh.view = view;
  // The font sheet stays half high: the garment above shows each tap live.
  sh.dataset.lvl = view === "size" || view === "font" ? "half" : "peek";
  atlSheetRender();
  if (!was) {
    sh.hidden = false;
    document.getElementById("atl-shade").hidden = false;
    void sh.offsetHeight; // start the slide from below
    sh.classList.add("open");
    document.documentElement.classList.add("atl-sheet");
    renderFlatEditor(); // the selection outline and its buttons step aside
    if (trigger && trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "true");
  }
  // PRD-218: a desktop dialog has no grabber; its close button takes the focus instead.
  const first = document.querySelector("#atl-sh-body button:not([aria-disabled='true'])") ||
    (_atlD() && document.getElementById("atd-x")) || document.getElementById("atl-grab");
  first.focus({ preventScroll: true });
}

/** Close; `restore` puts the focus back on the button that opened it. */
function atlSheetClose(restore = true) {
  if (!_atlSh) return;
  const trigger = _atlSh.trigger;
  _atlSh = null;
  const sh = document.getElementById("atl-sh");
  sh.classList.remove("open");
  sh.style.height = "";
  document.getElementById("atl-shade").hidden = true;
  // Hidden once it has slid out (phone: 500 ms Vaul curve, LOOM-374; desktop
  // dialog: 120 ms fade), unless it opened again meanwhile.
  setTimeout(() => { if (!_atlSh) sh.hidden = true; }, _atlD() ? 160 : 520);
  document.documentElement.classList.remove("atl-sheet");
  renderFlatEditor();
  if (!trigger) return;
  if (trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
  if (restore && trigger.isConnected && trigger.getClientRects().length) trigger.focus({ preventScroll: true });
}

function atlSheetRender() {
  if (!_atlSh) return;
  const view = _atlSh.view;
  // PRD-218: the desktop dialog is named after the row that opens it.
  const t = view === "garment" && _atlD() ? ["cfg.changeGarment", "Сменить товар"] : ATL_SH_TITLE[view];
  const title = document.getElementById("atl-sh-title");
  title.setAttribute("data-i18n", t[0]); // i18n.apply re-translates it
  title.textContent = CT(t[0], t[1]);
  const aside = document.getElementById("atl-sh-aside");
  const body = document.getElementById("atl-sh-body");
  const sh = document.getElementById("atl-sh");
  // A re-render (the list arrived, a language change) keeps the focus inside.
  const refocus = sh.contains(document.activeElement) && document.activeElement.id !== "atl-grab";
  aside.innerHTML = "";
  body.className = "atl-sh-body atl-sh-" + view;
  if (_atlD()) sh.dataset.view = view; // PRD-218: the dialog's width follows its content
  if (view === "garment" && _atlD()) {
    atdGarmentDialog(body); // PRD-218: tiles with a picture and a price; colour and size are in the order list
  } else if (view === "garment") {
    aside.innerHTML = `<button type="button" class="atl-sh-link" data-view="size">${_atlShSpan("cfg.sizeTable", "Таблица размеров")}</button>`;
    p3EnsureGarments(); // fetches the list once; p3RenderGarments re-renders this
    // The list from GET /api/products; the current garment alone when it failed.
    const list = _p3Products.length ? _p3Products : currentProduct ? [currentProduct] : [];
    const slug = currentProduct && currentProduct.slug;
    body.innerHTML =
      '<div class="atl-gt">' + list.map((p) =>
        `<button type="button" class="atl-gtile" data-slug="${_esc(p.slug)}" aria-pressed="${p.slug === slug}">` +
          _atlShIc(_ATL_IC.garment) +
          `<span><b>${_esc(productName(p))}</b>` +
          (p.product_type === "blank" ? `<i data-i18n="cfg.noPrint">${CT("cfg.noPrint", "без принта")}</i>` : "") +
        "</span></button>").join("") + "</div>" +
      `<div class="atl-sh-row" data-colors role="group" data-i18n-attr="aria-label:cfg.colorChoice" aria-label="${_esc(CT("cfg.colorChoice", "Выбор цвета"))}">` +
        SHIRT_COLORS.map((def) =>
          `<button type="button" class="atl-sw" data-hex="${_esc(def.hex)}" aria-label="${_esc(colorLabel(def))}"${def.available === false ? " disabled" : ""}>` +
          `<i style="background-color:${_esc(def.hex)}"></i></button>`).join("") + "</div>" +
      `<div class="atl-sh-row" data-sizes role="group" data-i18n-attr="aria-label:cfg.sizeChoice" aria-label="${_esc(CT("cfg.sizeChoice", "Выбор размера"))}"></div>`;
    atlSyncColors();
    atlSyncSizes(body.querySelector("[data-sizes]"));
  } else if (view === "more") {
    const icon = (id) => P3_MORE.find((m) => m[0] === id)[3];
    const ready = _preview3DReady;
    // PRD-218, desktop: Qatlamlar is the order list's Dizayn row and the zoom is on the stage.
    const items = _atlD() ? ATL_SH_MORE.filter((m) => m[0] !== "layers" && m[0] !== "zoom") : ATL_SH_MORE;
    body.innerHTML = '<div class="atl-gt">' + items.map(([id, k, fb]) =>
      `<button type="button" class="atl-gtile" data-item="${id}"` +
        (id === "zoom" ? ` aria-pressed="${flatMode && _flatZoomOn}"` : "") +
        (id === "png" && !ready ? ' aria-disabled="true" aria-describedby="atl-sh-hint"' : "") + ">" +
        _atlShIc(`<path d="${icon(id)}"/>`, 18) + `<span><b>${_atlShSpan(k, fb)}</b></span></button>`).join("") + "</div>" +
      (ready ? "" : `<p class="atl-sh-note" id="atl-sh-hint" data-i18n="cfg.exportPngNeeds3d">${CT("cfg.exportPngNeeds3d", "Откройте 3D-превью, чтобы сохранить PNG")}</p>`);
  } else if (view === "layers") {
    const front = designState.activeView === "front";
    const fk = front ? ["cfg.faceFront", "Перед"] : ["cfg.faceBack", "Спина"];
    aside.innerHTML = _atlShSpan(fk[0], fk[1]);
    const st = designState[designState.activeView];
    const rows = st.elements.filter((e) => (e.type === "text" ? !!e.content : !!e.img)).reverse(); // topmost first
    body.innerHTML = rows.length ? rows.map((el) => {
      const text = el.type === "text";
      const k = text ? ["cfg.layerText", "Текст"] : ["cfg.railImage", "Картинка"];
      const b = _flatBoxes[el.id];
      const sub = text ? el.content
        : b && _flatRect ? _flatCmText(b, _flatRect)
        : `${Math.round(p3WidthCm(el))} ${CT("cfg.cm", "см")}`;
      return `<button type="button" class="atl-lrow" data-id="${_esc(el.id)}"${el.id === st.selId ? ' aria-current="true"' : ""}>` +
        _atlShIc(text ? _ATL_IC.text : _ATL_IC.image) +
        `<span><b>${_atlShSpan(k[0], k[1])}</b><i>${_esc(sub)}</i></span></button>`;
    }).join("") : `<p class="atl-sh-note" data-i18n="cfg.layerEmpty">${CT("cfg.layerEmpty", "Добавьте текст или логотип на эту сторону")}</p>`;
  } else if (view === "size") {
    // Today's size guide, as it reads in the page language now.
    const src = document.getElementById("sizeGuideBody");
    body.innerHTML = src ? src.innerHTML : "";
    const sold = [...document.querySelectorAll("#size-selector .size-btn")].map((b) => b.dataset.size);
    body.querySelectorAll("tbody tr").forEach((tr) => { if (sold.indexOf(tr.cells[0].textContent.trim()) < 0) tr.remove(); });
  } else if (view === "font") {
    atlFontSheet(body);
  } else if (view === "add") {
    const row = (act, k, fb, sk, sfb, ic) =>
      `<button type="button" class="atl-lrow big" data-add="${act}">${_atlShIc(_ATL_IC[ic])}` +
      `<span><b>${_atlShSpan(k, fb)}</b><i data-i18n="${sk}">${CT(sk, sfb)}</i></span></button>`;
    body.innerHTML = row("image", "cfg.addImage", "Загрузить картинку", "cfg.addImageSub", "Фото, логотип или рисунок", "image") +
      row("text", "cfg.addTextOpt", "Написать текст", "cfg.addTextSub", "Имя, надпись или пожелание", "text");
  }
  if (refocus && !sh.contains(document.activeElement)) (body.querySelector("button") || document.getElementById("atl-grab")).focus({ preventScroll: true });
}

// ----------------------------------------------------------------
// Font sheet (LOOM-369): every font as a tile that shows the buyer's own
// text in that face, grouped by style. Replaces the native <select>, which on
// a phone listed every name in the system font.
// ----------------------------------------------------------------

/** The font buttons (strip, text bar, desktop toolbar) show the font in its own face. */
function fontBtnsSync(font) {
  const label = CT("cfg.font", "Шрифт") + ": " + font;
  document.querySelectorAll(".atl-fbtn").forEach((b) => {
    b.firstElementChild.textContent = font;
    b.firstElementChild.style.fontFamily = `"${font}"`;
    b.setAttribute("aria-label", label);
  });
}

// A tile gets its face only when it scrolls into view, so opening the sheet
// downloads the fonts on screen, not every one.
let _fontTileIO = null;

function atlFontSheet(body) {
  const el = selectedElement();
  loadFontCss();
  const cur = el && el.type === "text" ? el.font : "";
  const raw = el && el.type === "text" && !el.placeholder ? el.content.trim() : "";
  const sample = raw ? (raw.length > 14 ? raw.slice(0, 13) + "…" : raw) : "LOOM Лум";
  body.innerHTML = FONT_CATS.map(([cat, k, fb]) =>
    `<h3 class="atl-fcat">${_atlShSpan(k, fb)}</h3><div class="atl-ft">` +
    FONT_OPTIONS.filter((f) => f.cat === cat).map((f) =>
      `<button type="button" class="atl-ftile" data-font="${_esc(f.value)}" aria-pressed="${f.value === cur}">` +
        `<b data-ff="${_esc(f.value)}">${_esc(sample)}</b><i>${_esc(f.label)}</i></button>`).join("") +
    "</div>").join("");
  if (_fontTileIO) _fontTileIO.disconnect();
  const face = (b) => { b.style.fontFamily = `"${b.dataset.ff}"`; };
  if (!("IntersectionObserver" in window)) { body.querySelectorAll("[data-ff]").forEach(face); return; }
  _fontTileIO = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    face(e.target);
    _fontTileIO.unobserve(e.target);
  }), { rootMargin: "120px 0px" });
  body.querySelectorAll("[data-ff]").forEach((b) => _fontTileIO.observe(b));
}

function atlPickFont(font) {
  const sel = document.getElementById("font-family-select");
  if (!sel) return;
  sel.value = font;
  sel.dispatchEvent(new Event("change")); // today's handler sets the font and redraws
  fontBtnsSync(font);
  document.querySelectorAll("#atl-sh .atl-ftile").forEach((t) => t.setAttribute("aria-pressed", String(t.dataset.font === font)));
}

function bindFontButtons() {
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest(".atl-fbtn");
    if (!b) return;
    if (_atlKb) atlTextClose(false); // the text bar sits where the sheet slides in
    atlSheetOpen("font", b);
  });
}

/** The height the grabber steps to, or the nearest after a drag. */
function _atlShLvlPx(lvl) {
  const h = window.innerHeight;
  return lvl === "peek" ? 160 : lvl === "half" ? h * 0.5 : h * 0.92;
}

function bindAtelyeSheet() {
  const sh = document.getElementById("atl-sh");
  const grab = document.getElementById("atl-grab");
  document.getElementById("atl-shade").addEventListener("click", () => atlSheetClose());
  sh.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b === grab || b.disabled || b.getAttribute("aria-disabled") === "true") return;
    if (b.id === "atd-x") return atlSheetClose(); // PRD-218: the desktop dialog's close button
    if (b.dataset.view) return atlSheetOpen(b.dataset.view);
    if (b.dataset.slug) {
      const p = _p3Products.find((x) => x.slug === b.dataset.slug);
      atlSheetClose();
      if (p) p3PickGarment(p); // the design keeps its normalised place (PRD-214 A-2)
      return;
    }
    if (b.dataset.hex) return selectShirtColor(b.dataset.hex, null);
    if (b.dataset.font) return atlPickFont(b.dataset.font); // stays open to try the next one
    if (b.dataset.size) return atlPickSize(b.dataset.size);
    if (b.dataset.item) {
      if (b.dataset.item === "layers") return atlSheetOpen("layers");
      atlSheetClose();
      return p3RunItem(b.dataset.item);
    }
    if (b.dataset.id) {
      atlSheetClose();
      return selectElement(b.dataset.id);
    }
    if (b.dataset.add) {
      atlSheetClose(false);
      document.getElementById("atl-" + b.dataset.add).click(); // as Rasm / Matn on the rail
    }
  });
  // Esc closes; Tab stays inside the sheet.
  window.addEventListener("keydown", (e) => {
    if (!_atlSh) return;
    if (e.key === "Escape") { e.preventDefault(); atlSheetClose(); return; }
    if (e.key !== "Tab") return;
    const f = [...sh.querySelectorAll("button")].filter((x) => !x.disabled && x.getClientRects().length);
    const i = f.indexOf(document.activeElement);
    e.preventDefault();
    f[e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i + 1) % f.length].focus();
  });
  // LOOM-374: drag anywhere on the phone sheet (Vaul-style, assets/sheet-drag.js):
  // the height follows the finger and snaps to peek / half / full. It never
  // dismisses — a flick down from peek stays at peek. A tap on the grabber steps.
  if (window.LOOM_SHEET) window.LOOM_SHEET.attach(sh, {
    enabled: () => !!_atlSh && _atlLayout() === "p",
    scroller: document.getElementById("atl-sh-body"),
    snap: {
      levels: () => ATL_SH_LVLS.map((name) => ({ name, px: _atlShLvlPx(name) })),
      current: () => sh.dataset.lvl,
      set: (name) => { sh.dataset.lvl = name; },
    },
  });
  grab.addEventListener("click", () => {
    const i = ATL_SH_LVLS.indexOf(sh.dataset.lvl);
    sh.dataset.lvl = ATL_SH_LVLS[(i + 1) % ATL_SH_LVLS.length];
  });
  window.addEventListener("loom:langchange", () => { if (_atlSh) atlSheetRender(); });
}

// ── LOOM-296: the "Ko'proq" sheet ──────────────────────────────
// Step 3's rare tools, one row each, each running today's function. The
// camera presets and Reset view are the camera row's (LOOM-295), not here.
// The card is the lab sheet's (.flat-add-sheet), so it is a bottom sheet on
// phones and follows the theme.
const P3_MORE = [
  ["layers", "cfg.layers", "Слои", "M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5"],
  ["zoom", "cfg.zoomPrint", "Приблизить область печати", "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM21 21l-4.35-4.35M11 8v6M8 11h6"],
  ["png", "cfg.savePng", "Сохранить дизайн как PNG", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"],
  ["save", "cfg.saveLayout", "Сохранить макет", "M5 3h11l3 3v15H5zM8 3v5h7V3M8 21v-7h8v7"],
  ["load", "cfg.loadLayout", "Открыть макет", "M3 6.5h6l2 2.5h10v10.5H3z"],
  ["reset", "cfg.resetDesign", "Сбросить дизайн", "M3 12a9 9 0 1 0 3-6.7M3 4v6h6"],
  ["fs", "cfg.fullscreenEnter", "Во весь экран", "M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6"],
];
let _p3Layers = []; // the layers view's rows, topmost first

function p3BuildSheet(studio, span) {
  const more = CT("cfg.more", "Ещё");
  studio.insertAdjacentHTML("beforeend",
    `<div id="p3-sheet" class="flat-add-sheet p3-sheet" role="dialog" aria-modal="true" aria-labelledby="p3-sheet-title">` +
      `<div class="flat-add-backdrop" data-close></div>` +
      `<div class="flat-add-card">` +
        `<div class="p3-sheet-head">` +
          `<button type="button" class="dock-pill p3-sheet-back" data-back data-i18n-attr="aria-label:cfg.more" aria-label="${more}" hidden>${_P3_ICON("M15 5l-7 7 7 7")}</button>` +
          `<p class="flat-add-title" id="p3-sheet-title" data-i18n="cfg.more">${more}</p>` +
        `</div>` +
        `<div class="p3-sheet-list">` +
          P3_MORE.map(([id, k, fb, d]) =>
            `<button type="button" class="flat-add-opt" data-item="${id}"${id === "zoom" || id === "fs" ? ' aria-pressed="false"' : ""}>` +
              _P3_ICON(d) + `<span class="p3-opt-txt">${span(k, fb)}` +
              (id === "png" ? `<small data-i18n="cfg.exportPngNeeds3d">${CT("cfg.exportPngNeeds3d", "Откройте 3D-превью, чтобы сохранить PNG")}</small>` : "") +
            `</span></button>`).join("") +
        `</div>` +
        `<ul class="layer-list" id="p3-layers" hidden></ul>` +
        `<button type="button" class="dock-pill lab-card__close" data-close data-i18n="cfg.close">${CT("cfg.close", "Закрыть")}</button>` +
      `</div>` +
    `</div>`);

  const sheet = document.getElementById("p3-sheet");
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") p3SheetClose(); });
  sheet.addEventListener("click", (e) => {
    const t = e.target.closest("[data-close], [data-back], [data-item], .layer-row");
    if (!t) return;
    if (t.hasAttribute("data-close")) return p3SheetClose();
    if (t.hasAttribute("data-back")) return p3SheetView(false);
    if (t.classList.contains("layer-row")) {
      const el = _p3Layers[+t.dataset.i];
      p3SheetClose();
      if (el) selectElement(el.id);
      return;
    }
    const id = t.dataset.item;
    if (id === "layers") return p3SheetView(true);
    if (t.getAttribute("aria-disabled") === "true") return; // its hint is on the row
    p3SheetClose();
    p3RunItem(id);
  });
}

/** One Ko'proq tool: today's function. Shared with the Atelye sheet (LOOM-311). */
function p3RunItem(id) {
  if (id === "zoom") {
    // The print area is a 2D view: from the 3D, go to the 2D zoomed in.
    if (!flatMode) { _flatZoomOn = false; setFlatMode(true); }
    document.getElementById("btn-flat-zoom").click();
  } else if (id === "png") document.getElementById("btn-save-design").click();
  else if (id === "save") saveLayout();
  else if (id === "load") loadLayout();
  else if (id === "reset") resetDesign();
  else if (id === "fs") document.getElementById("btn-fullscreen").click();
}

function p3SheetOpen(trigger) {
  if (_atl()) return atlSheetOpen("more", trigger || _p3MoreBtn()); // LOOM-311
  const sheet = document.getElementById("p3-sheet");
  if (!sheet) return;
  // The 3D, the zoom and full screen change between opens: read them now.
  const row = (id) => sheet.querySelector(`[data-item="${id}"]`);
  const png = row("png");
  png.setAttribute("aria-disabled", String(!_preview3DReady));
  png.querySelector("small").hidden = _preview3DReady;
  row("zoom").setAttribute("aria-pressed", String(flatMode && _flatZoomOn));
  // LOOM-298: desktop opens it on every step; step 1 shows the whole garment.
  row("zoom").hidden = currentStep === "color" && !_atl(); // LOOM-308: no steps in Atelye
  // Not in Telegram; and, as for the desktop chip, not where the Fullscreen
  // API is off (bindFullscreen has removed the chip there).
  const fs = document.getElementById("btn-fullscreen");
  row("fs").hidden = !fs || document.documentElement.classList.contains("tma");
  row("fs").setAttribute("aria-pressed", fs ? fs.getAttribute("aria-pressed") : "false");
  p3SheetView(false);
  sheet.classList.add("open");
  document.documentElement.classList.add("atl-sheet"); // LOOM-308: rail and stack step aside
  if (_atl()) renderFlatEditor(); // LOOM-310: the selection outline and its buttons hide
  const more = _p3MoreBtn();
  if (more) more.setAttribute("aria-expanded", "true");
  row("layers").focus();
}

function p3SheetClose() {
  const sheet = document.getElementById("p3-sheet");
  if (!sheet || !sheet.classList.contains("open")) return;
  sheet.classList.remove("open");
  document.documentElement.classList.remove("atl-sheet");
  if (_atl()) renderFlatEditor();
  const more = _p3MoreBtn();
  if (!more) return;
  more.setAttribute("aria-expanded", "false");
  more.focus();
}

/** The button that opened the sheet: the Atelye rail's Ko'proq, or step 3's chip. */
function _p3MoreBtn() { return document.getElementById(_atl() ? "atl-more" : "p3-more"); }

/** The tool list, or the layers of the face on screen (topmost first). */
function p3SheetView(layers) {
  const sheet = document.getElementById("p3-sheet");
  const title = document.getElementById("p3-sheet-title");
  const k = layers ? ["cfg.layers", "Слои"] : ["cfg.more", "Ещё"];
  title.setAttribute("data-i18n", k[0]); // i18n.apply re-translates it
  title.textContent = CT(k[0], k[1]);
  sheet.querySelector(".p3-sheet-list").hidden = layers;
  sheet.querySelector(".p3-sheet-back").hidden = !layers;
  const list = document.getElementById("p3-layers");
  list.hidden = !layers;
  if (!layers) return;
  const st = designState[designState.activeView];
  _p3Layers = st.elements.filter((e) => (e.type === "text" ? !!e.content : !!e.img)).reverse();
  list.innerHTML = _p3Layers.length ? _p3Layers.map((el, i) => {
    const text = el.type === "text";
    const sel = el.id === st.selId;
    const name = text ? el.content : el.name;
    const k2 = text ? ["cfg.layerText", "Текст"] : ["cfg.layerLogo", "Логотип"];
    return `<li><button type="button" class="layer-row${sel ? " selected" : ""}" data-i="${i}"${sel ? ' aria-current="true"' : ""}>` +
      `<span class="layer-row-icon" aria-hidden="true">${text ? _ICON_TEXT : _ICON_IMG}</span>` +
      (name ? `<span class="layer-row-name">${_esc(name)}</span>` : `<span class="layer-row-name" data-i18n="${k2[0]}">${CT(k2[0], k2[1])}</span>`) +
      `</button></li>`;
  }).join("") : `<li class="layer-empty" data-i18n="cfg.layerEmpty">${CT("cfg.layerEmpty", "Добавьте текст или логотип на эту сторону")}</li>`;
  (list.querySelector("button") || sheet.querySelector(".p3-sheet-back")).focus();
}

/** Printed width in cm: the drawn width's share of the print rect, times the platen. */
let _p3MeasureCtx = null; // a 1x1 canvas: drawElementIn returns the box it drew
function p3WidthCm(el) {
  if (!_p3MeasureCtx) {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    _p3MeasureCtx = c.getContext("2d");
  }
  const r = printRect();
  const b = drawElementIn(_p3MeasureCtx, el, r, false);
  return b && r.w ? (b.w / r.w) * PLATEN_CM.w : 0;
}

/** A preset: that printed width, aspect kept, never wider than the print area. */
function p3SetWidthCm(el, cm) {
  const want = Math.min(cm, PLATEN_CM.w);
  // The scale clamps and the text's fit-to-rect make this not quite linear,
  // so a few proportional steps land it within a millimetre or two.
  for (let i = 0; i < 4; i++) {
    const now = p3WidthCm(el);
    if (!now || Math.abs(now - want) < 0.1) break;
    _flatApplyScale(el, (el.type === "text" ? el.size : el.scalePct) * (want / now));
  }
  redrawActive();
  p3SyncPlace();
}

/** "Almashtirish": an image swaps its art in place (today's replace), text goes to its field. */
function p3Replace(el) {
  if (el.type === "image") {
    _pendingLogoIsNew = false;
    const fi = document.getElementById("logo-file-input");
    if (fi) { fi.value = ""; fi.click(); }
    return;
  }
  // The text field lives on step 2's panel, as the cart's untouched-text path does it.
  setStep("design");
  const input = document.getElementById("text-content-input");
  if (input) requestAnimationFrame(() => {
    input.scrollIntoView({ block: "nearest" });
    if (input.getClientRects().length) input.focus({ preventScroll: true });
  });
}

/** The 3D camera row. Old/Yon/Orqa move the camera only, never designState.activeView. */
function p3Camera(which) {
  if (!camera || !controls) return;
  if (which === "reset") {
    document.getElementById("btn-reset-view").click();
    // Today's glide is a straight line: from more than 90° round it runs into
    // the garment and stalls at the orbit's minimum distance. Snap instead.
    const from = camera.position.clone().sub(controls.target);
    if (INITIAL_VIEW.position && from.angleTo(INITIAL_VIEW.position.clone().sub(INITIAL_VIEW.target)) > Math.PI / 2) {
      camAnim.active = false;
      camera.position.copy(INITIAL_VIEW.position);
      controls.target.copy(INITIAL_VIEW.target);
      controls.update();
      if (renderer && scene) { updateStudioRig(); renderer.render(scene, camera); }
    }
    return;
  }
  stopCamMotion();
  setCameraView(which === "back" ? "back" : "front");
  if (which !== "side") return;
  // Yon: the front pose turned +90° in azimuth, to the customer's right.
  const s = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  s.theta += Math.PI / 2;
  camera.position.setFromSpherical(s).add(controls.target);
  controls.update();
  if (renderer && scene) { updateStudioRig(); renderer.render(scene, camera); }
}

/** html.p3-3d, the camera row and the presets follow the surface, the step and the selection. */
function p3SyncPlace() {
  atlSyncStrip(); // LOOM-309: selection, surface, 3D ready and width changes land here
  if (!phoneFlowEnabled() && !desktopFlowEnabled()) return;
  d3Sync(); // LOOM-298: a removed layer leaves step 2's summary line
  document.documentElement.classList.toggle("p3-3d", !flatMode);
  const cam = document.getElementById("p3-cam");
  // Hidden while the model loads or failed: the LOOM-192 state shows instead.
  if (cam) cam.hidden = !(_flow3() && currentStep === "order" && !flatMode && _preview3DReady);
  const place = document.getElementById("p3-place");
  if (!place) return;
  const el = selectedElement();
  const cm = el ? p3WidthCm(el) : 0;
  place.querySelectorAll("button").forEach((b) => {
    b.disabled = !el;
    if (b.dataset.cm) b.setAttribute("aria-pressed", String(!!el && Math.abs(cm - Math.min(+b.dataset.cm, PLATEN_CM.w)) < 0.5));
  });
}

// ── LOOM-293: step 1 picks the garment on the page ─────────────
// Every active product is a card above the colours and sizes. A tap swaps
// the product in place, without the trip to the catalogue: the page goes
// back to the built-in garment and lays the new product's config on it, as
// a fresh load of ?slug= would, while designState keeps every layer at its
// normalised position. Colour and size start over on the new product's lists.
let _p3Garments = null; // the card row, built on the first phone step
let _p3Products = [];
let _p3Swapping = false;
let _p3Base = null;     // the built-in garment, before any product config

function _p3SnapshotBase() {
  _p3Base = {
    colors: SHIRT_COLORS.map((c) => ({ ...c })),
    sizes: [...document.querySelectorAll("#size-selector .size-btn")].map((b) => b.dataset.size),
    platen: { ...PLATEN_CM }, wf: PLATEN_W_FRAC, tf: PLATEN_TOP_FRAC,
    art: JSON.parse(JSON.stringify(FLAT_ART)),
  };
}

function p3EnsureGarments() {
  if (_p3Garments) return;
  const tab = document.getElementById("tab-color");
  if (!tab) return;
  _p3Garments = document.createElement("div");
  _p3Garments.id = "p3-gcards";
  _p3Garments.className = "p3-gcards";
  _p3Garments.setAttribute("role", "radiogroup");
  _p3Garments.setAttribute("data-i18n-attr", "aria-label:cfg.stepGarment");
  _p3Garments.setAttribute("aria-label", CT("cfg.stepGarment", "Одежда"));
  tab.prepend(_p3Garments);
  // No cards when the list fails: the page keeps the product it opened with.
  fetch(getApiBase() + "/api/products")
    .then((r) => (r.ok ? r.json() : null))
    .then((list) => {
      const items = Array.isArray(list) ? list : (list && list.products) || [];
      // Ready-made designs are bought as they are, never configured.
      _p3Products = items.filter((p) => (p.product_type || "custom") !== "ready");
      p3RenderGarments();
    })
    .catch(() => {});
}

function p3RenderGarments() {
  if (!_p3Garments) return;
  _p3Garments.textContent = "";
  const cur = CT("cfg.currency", "сум");
  _p3Products.forEach((p) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "p3-gc";
    b.dataset.slug = p.slug;
    const img = document.createElement("img");
    img.alt = "";
    // The photo when there is one, else the product's flat art.
    const fa = p.config && p.config.flat_art && p.config.flat_art.front;
    let fb = (fa && (fa.src_small || fa.src)) || _p3Base.art.front.srcSmall;
    img.addEventListener("error", () => { if (fb) { img.src = fb; fb = null; } });
    img.src = p.thumbnail_url || fb;
    const txt = document.createElement("span");
    const name = document.createElement("b");
    name.textContent = productName(p);
    const price = document.createElement("small"); // the currency word is on the CTA
    price.textContent = new Intl.NumberFormat("ru-RU").format(p.price);
    b.setAttribute("aria-label", productName(p) + ", " + price.textContent + " " + cur);
    txt.append(name, price);
    b.append(img, txt);
    b.addEventListener("click", () => p3PickGarment(p));
    _p3Garments.appendChild(b);
  });
  p3SyncGarments();
  if (_atlSh && _atlSh.view === "garment") atlSheetRender(); // LOOM-311: the list arrived
}

function p3SyncGarments() {
  if (!_p3Garments) return;
  const slug = currentProduct && currentProduct.slug;
  _syncRadios("p3-gcards", ".p3-gc", "active", (b) => b.dataset.slug === slug);
  // Bring the active card into the row's view (row scroll only, never the page).
  const a = _p3Garments.querySelector(".p3-gc.active");
  if (!a) return;
  const r = _p3Garments.getBoundingClientRect(), c = a.getBoundingClientRect();
  if (c.left < r.left || c.right > r.right) _p3Garments.scrollLeft += c.left - r.left - (r.width - c.width) / 2;
}

/** Take the 3D garment off the stage; the next 3D open loads _pendingGlbUrl. */
function p3DropModel() {
  if (!_preview3DReady) return;
  finishEntrance();
  if (scene) scene.remove(_pivot || shirtObject);
  _pivot = null;
  shirtObject = null;
  _preview3D = null;
  _preview3DReady = false;
  p3SyncPlace();
}

async function p3PickGarment(p) {
  if (_p3Swapping || !p || !_p3Base || (currentProduct && currentProduct.slug === p.slug)) return;
  _p3Swapping = true;
  try {
    // A model still loading lands first, so it cannot appear over the new one.
    if (_preview3D) await _preview3D.catch(() => {});
    const url = new URL(location.href);
    url.searchParams.set("slug", p.slug);
    history.replaceState(null, "", url.toString());

    // The built-in garment, then the product's config on top of it.
    SHIRT_COLORS.splice(0, SHIRT_COLORS.length, ..._p3Base.colors.map((c) => ({ ...c })));
    DEFAULT_SHIRT_COLOR = SHIRT_COLORS[0].hex;
    PLATEN_CM.w = _p3Base.platen.w;
    PLATEN_CM.h = _p3Base.platen.h;
    PLATEN_W_FRAC = _p3Base.wf;
    PLATEN_TOP_FRAC = _p3Base.tf;
    ["front", "back"].forEach((v) => {
      PRINT_RECTS[v] = { ...DEFAULT_PRINT_RECTS[v] };
      FLAT_ART[v] = JSON.parse(JSON.stringify(_p3Base.art[v]));
      _centrelines[v] = null; // measured off the old mesh
    });
    _meshTris = { front: null, back: null };
    _flatTint.key = null;
    selectedSize = null; // LOOM-179: never carried over to another garment
    buildColorSwatches();
    buildSizeButtons(_p3Base.sizes);
    currentProduct = p;
    productUnavailable = false;
    applyProductConfig(p);
    paintShirtColor(DEFAULT_SHIRT_COLOR); // the product's first colour
    setFabricPreset(fabricForProduct(p));
    applyProductToHeader(p);
    _pendingGlbUrl = p.glb_url || null;
    _prefetched = false;
    p3DropModel();

    // Today's blank rules (LOOM-226): colour and size only, no design tools.
    const wasBlank = _blankOnly;
    _blankOnly = p.product_type === "blank";
    document.body.classList.toggle("blank-only", _blankOnly);
    if (_blankOnly) {
      for (const view of ["front", "back"]) { designState[view].elements = []; designState[view].selId = null; }
      for (const id in uploadedFileData) delete uploadedFileData[id];
    }
    redrawActive();
    updateViewToggleMarkers();
    // A blank shows its 3D, as on load; back from one, the 2D editor; else
    // the surface stays and a 3D on screen loads the new model.
    setFlatMode(_blankOnly ? false : wasBlank ? true : flatMode);
    setStep("color");
  } finally {
    _p3Swapping = false;
  }
}

/** A new step starts with the sheet compact. */
function snapSheetToStep() {
  setSheetOpen(false);
}

/**
 * Tick only what the user has genuinely done. Colour always holds a valid
 * value, so ticking it would claim credit for work nobody did — which
 * is exactly the kind of small lie that makes a wizard feel untrustworthy.
 * Design is the only step that can be meaningfully incomplete.
 */
function markStepsDone() {
  const hasDesign = _viewHasContent("front") || _viewHasContent("back");
  document.querySelectorAll(".step-btn").forEach((b) => {
    b.classList.toggle(
      "done",
      b.dataset.step === "design" && hasDesign && currentStep !== "design",
    );
  });
}

function setSheetOpen(open) {
  _sheetOpen = !!open;
  const sheet = document.getElementById("studio-sheet");
  if (!sheet) return;
  sheet.style.setProperty("--sheet-h", "calc(" + (_sheetOpen ? SHEET_FULL : SHEET_PEEK) + " * var(--dvh))"); // LOOM-304: --dvh is 1vh without dvh
}

function bindSheet() {
  document.querySelectorAll(".step-btn").forEach((b) => {
    b.addEventListener("click", () => setStep(b.dataset.step));
  });

  const sheet = document.getElementById("studio-sheet");
  const handle = document.getElementById("sheet-handle");
  if (!sheet || !handle) return;
  sheet.dataset.step = currentStep;
  snapSheetToStep();

  // Drag the handle to resize; release snaps to whichever height is nearer.
  let drag = null;
  handle.addEventListener("pointerdown", (e) => {
    if (!_isSheetLayout()) return;
    drag = { y: e.clientY, h: sheet.getBoundingClientRect().height, moved: false };
    sheet.classList.add("dragging");
    try { handle.setPointerCapture(e.pointerId); } catch (_) {}
  });
  handle.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (Math.abs(dy) > 3) drag.moved = true;
    const vh = window.innerHeight;
    const min = (SHEET_PEEK / 100) * vh * 0.72;
    const max = (SHEET_FULL / 100) * vh;
    const h = Math.max(min, Math.min(max, drag.h + dy));
    sheet.style.setProperty("--sheet-h", h + "px");
    e.preventDefault();
  });
  const end = (e) => {
    if (!drag) return;
    const h = sheet.getBoundingClientRect().height;
    const mid = ((SHEET_PEEK + SHEET_FULL) / 2 / 100) * window.innerHeight;
    sheet.classList.remove("dragging");
    // A tap (no movement) toggles — dragging a sheet is not obvious to everyone.
    setSheetOpen(drag.moved ? h > mid : !_sheetOpen);
    drag = null;
    try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

// ── On-screen keyboard ──────────────────────────────────────────
// Chrome 108+ and iOS Safari shrink only the VISUAL viewport for the keyboard,
// so the fixed sheet would sit behind it — with the field being typed in.
// While a field in the sheet has focus and the visual viewport is well short
// of the tallest one seen at this width, body.kb-open pins the studio to the
// visual viewport (--vvt/--vvh, phone stylesheet): garment on top, the layer's
// controls under it, everything else away until the keyboard closes. A hardware
// keyboard shrinks nothing, and a fine pointer (desktop) never qualifies.
function bindKeyboardLayout() {
  const vv = window.visualViewport;
  const sheet = document.getElementById("studio-sheet");
  const dock = document.getElementById("design-dock");
  if (!vv || !sheet || !dock) return;
  const body = document.body;
  const tallest = {}; // per layout width, i.e. per orientation
  let dockScroll = 0;
  const update = () => {
    const w = document.documentElement.clientWidth;
    const h = vv.height * vv.scale; // pinch-zoom is not a keyboard
    // innerHeight keeps the full height while only the visual viewport
    // shrinks, so a rotation with the keyboard already up still has a baseline;
    // where the layout viewport shrinks too, the height seen before counts.
    tallest[w] = Math.max(tallest[w] || 0, h, window.innerHeight);
    const f = document.activeElement;
    const open = _isSheetLayout() && matchMedia("(pointer: coarse)").matches &&
      !!f && sheet.contains(f) && f.matches("input, textarea") && h < tallest[w] * 0.75;
    const was = body.classList.contains("kb-open");
    if (open) {
      body.style.setProperty("--vvt", vv.offsetTop + "px");
      body.style.setProperty("--vvh", vv.height + "px");
    }
    // The dock sheds its other rows while open, which resets its scroll; put
    // it back where the field was when the keyboard closes.
    if (open && !was) dockScroll = dock.scrollTop;
    body.classList.toggle("kb-open", open);
    if (open) f.scrollIntoView({ block: "nearest" });
    else if (was) dock.scrollTop = dockScroll;
  };
  // Only the viewport drives this, never focus on its own: a tap on B or ×
  // moves focus at mousedown, and re-laying out the sheet then would send the
  // tap's click to whatever moved under the finger. The keyboard hiding after
  // that blur is a resize, and that resize is what restores the layout.
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  update();
}

// ── Cart CTA state ──────────────────────────────────────────────
// A blank shirt is a real product, so the button is never disabled — but it
// should say what it will actually do, which doubles as a nudge that nothing
// has been designed yet.
function updateCartCta() {
  const btn = document.getElementById("btn-add-to-cart");
  if (!btn) return;
  const label = btn.querySelector("span[data-i18n]");
  if (!label) return;
  // A blank product (LOOM-226) is sold without a print by design, so on the
  // phone's step 1 (LOOM-293) its button simply adds it to the bag.
  // LOOM-307: the Atelye bar always says "Savatga qo'shish".
  const empty = !_viewHasContent("front") && !_viewHasContent("back");
  if (_atlD() && empty && !_blankOnly && !(_tpl && _tpl.pair)) { // a garment with no print is sold, but the button says so
    label.setAttribute("data-i18n", "cfg.orderBlank");
    label.textContent = CT("cfg.orderBlank", "Заказать без принта");
    return;
  }
  if (_atl() || (_blankOnly && _flow3())) {
    label.setAttribute("data-i18n", "cfg.addToBag");
    label.textContent = CT("cfg.addToBag", "Добавить в корзину");
    btn.classList.remove("is-blank");
    tmaSync();
    return;
  }
  // LOOM-295: the phone's step 3 says "Savatga qo'shish" next to Buy now.
  const key = empty ? "cfg.orderBlank" : _flow3() ? "cfg.addToBag" : "cfg.addToCart";
  label.setAttribute("data-i18n", key);
  label.textContent = CT(key, empty ? "Заказать без принта" : _flow3() ? "Добавить в корзину" : "В корзину");
  btn.classList.toggle("is-blank", empty);
  tmaSync();
}

// ── "⋯" overflow menu ───────────────────────────────────────────
// Only #btn-more opens it; the phone's step 3 "Ko'proq" chip opens its own
// sheet instead (LOOM-296, p3SheetOpen).
let _moreToggle = null; // (trigger, event) → open or close the menu at trigger
function bindMoreMenu() {
  const wrap = document.querySelector(".dock-more");
  const btn = document.getElementById("btn-more");
  if (!wrap || !btn) return;
  const menu = document.getElementById("dock-more-menu");
  // Out of the dock entirely — see the CSS note on backdrop-filter.
  if (menu && menu.parentElement !== document.body) document.body.appendChild(menu);
  let anchor = btn;
  const close = () => {
    if (menu) menu.classList.remove("open");
    anchor.setAttribute("aria-expanded", "false");
  };

  /** Anchor the fixed menu to the button, flipping up if it would overflow. */
  const place = () => {
    if (!menu) return;
    const r = anchor.getBoundingClientRect();
    menu.style.visibility = "hidden";
    menu.style.left = "0px"; menu.style.top = "0px";
    const mh = menu.offsetHeight, mw = menu.offsetWidth;
    const below = window.innerHeight - r.bottom;
    menu.style.top = (below < mh + 12 ? r.top - mh - 6 : r.bottom + 6) + "px";
    menu.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw)) + "px";
    menu.style.visibility = "";
  };

  _moreToggle = (trigger, e) => {
    e.stopPropagation();
    if (!menu) return;
    if (trigger !== anchor) { close(); anchor = trigger; }
    const open = !menu.classList.contains("open");
    menu.classList.toggle("open", open);
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      // In full screen only the stage is drawn, so the menu goes inside it.
      (document.fullscreenElement || document.body).appendChild(menu);
      place();
    }
  };
  btn.addEventListener("click", (e) => _moreToggle(btn, e));
  window.addEventListener("resize", () => { if (menu && menu.classList.contains("open")) place(); });
  window.addEventListener("scroll", close, true);
  if (menu) menu.querySelectorAll(".dock-more-item").forEach((i) => i.addEventListener("click", close));
  document.addEventListener("click", (e) => {
    if (!wrap.contains(e.target) && !(menu && menu.contains(e.target))) close();
  });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
}

/**
 * Desktop full-screen chip. The stage (.studio) goes full screen; the label
 * stays constant and aria-pressed carries the state. Where the Fullscreen API
 * is off (old Safari, an iframe without allowfullscreen) the chip is removed;
 * at 900px and below CSS never shows it.
 */
function bindFullscreen() {
  const slot = document.querySelector(".chip-fs-slot");
  const btn = document.getElementById("btn-fullscreen");
  const studio = document.querySelector(".studio");
  if (!slot || !btn || !studio) return;
  if (!document.fullscreenEnabled) { slot.remove(); return; }
  btn.addEventListener("click", () => {
    (document.fullscreenElement ? document.exitFullscreen() : studio.requestFullscreen()).catch(() => {});
  });
  // Esc, the chip and addToCart() all end up here.
  document.addEventListener("fullscreenchange", () => {
    btn.setAttribute("aria-pressed", String(document.fullscreenElement === studio));
  });
}

// ── Flat ⇄ 3D ───────────────────────────────────────────────────
// The chip that used to toggle handles now swaps the working surface, because
// the 3D shirt is a preview: you look at it, you do not edit on it.

let flatMode = true;

/**
 * The stage shows exactly one surface. Showing the flat editor and the 3D at
 * once read as two different products competing for the screen, and gave each
 * of them half the space — so they take turns instead.
 */
function setFlatMode(on) {
  flatMode = !!on;
  const flat = document.getElementById("flat-editor");
  const three = document.getElementById("three-container");
  if (flat) flat.style.display = flatMode ? "block" : "none";
  if (three) three.style.display = flatMode ? "none" : "block";
  _flatSyncZoomBtn();

  document.querySelectorAll(".surface-btn").forEach((b) => {
    const on2 = (b.dataset.surface === "flat") === flatMode;
    b.classList.toggle("active", on2);
    b.setAttribute("aria-selected", String(on2));
  });
  atlSyncSurface();
  p3SyncPlace(); // LOOM-295: step 3 in 3D is look-only

  if (flatMode) {
    stopCamMotion();
    // The loader belongs to the 3D surface; a load still running continues
    // behind the 2D editor and ensurePreview3D() shows it again on return.
    const overlay = document.getElementById("loading-overlay");
    if (overlay) overlay.style.display = "none";
    renderFlatEditor();
    return;
  }

  flushBake(); // the 3D must not show the texture from before the last 2D gesture

  // Every route into the 3D — the toggle, the tab buttons — lands here, so
  // this is the single gate that boots it. Fire and forget:
  // ensurePreview3D() owns the loading and error states, and a rejection is
  // already surfaced there.
  ensurePreview3D().then(() => {
    if (!flatMode && typeof onWindowResize === "function") onWindowResize();
  }).catch(() => {});
  if (renderer && typeof onWindowResize === "function") onWindowResize();
}

function toggleFlatMode() {
  if (flatMode) trackStep("cfg_preview_3d"); // about to show the 3D
  setFlatMode(!flatMode);
}

function bindSurfaceToggle() {
  document.querySelectorAll(".surface-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const wantFlat = b.dataset.surface === "flat";
      if (wantFlat === flatMode) return;
      if (!wantFlat) trackStep("cfg_preview_3d");
      setFlatMode(wantFlat);
    });
  });
}

// LOOM-357: adding a design never changes the surface. The first upload used
// to flip to the 3D and back to 2D after 2.2 s; now the 3D opens only from its
// own controls, and only a failed 3D load returns to 2D (showPreviewError).

// ── Undo (single level) ─────────────────────────────────────────
// Covers the realistic beginner mistake: something was deleted or everything
// was reset, by accident. Not a history stack — one step back, offered in a
// toast at the moment it is useful.

let _undoSnap = null;

function _snapDesign() {
  const clone = (list) => list.map((e) => Object.assign({}, e));
  return {
    front: { elements: clone(designState.front.elements), selId: designState.front.selId },
    back: { elements: clone(designState.back.elements), selId: designState.back.selId },
    activeView: designState.activeView,
    shirtColor: designState.shirtColor,
    size: selectedSize,
    files: Object.assign({}, uploadedFileData),
  };
}

/** Remember the current design before a destructive action. */
function markUndo(label) {
  _undoSnap = { label: label || "", state: _snapDesign() };
}

function performUndo() {
  if (!_undoSnap) return;
  const s = _undoSnap.state;
  _undoSnap = null;
  designState.front.elements = s.front.elements;
  designState.front.selId = s.front.selId;
  designState.back.elements = s.back.elements;
  designState.back.selId = s.back.selId;
  selectedSize = s.size;
  Object.keys(uploadedFileData).forEach((k) => delete uploadedFileData[k]);
  Object.assign(uploadedFileData, s.files);
  paintShirtColor(s.shirtColor); // both faces and the pickers, not only the active face
  if (designState.activeView !== s.activeView) setActiveView(s.activeView);
  syncPanelFromState();
  redrawActive();
  updateViewToggleMarkers();
  refreshPriceLabels();
}

/** Toast with an action. The plain showToast() is pointer-events:none. */
function showUndoToast(message) {
  if (_atl()) return atlToast(message, "info", true); // LOOM-312
  const old = document.getElementById("loom-undo-toast");
  if (old) old.remove();

  const t = document.createElement("div");
  t.id = "loom-undo-toast";
  t.className = "undo-toast";
  const label = document.createElement("span");
  label.textContent = message;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "undo-toast-btn";
  btn.textContent = CT("cfg.undo", "Отменить");
  t.appendChild(label);
  t.appendChild(btn);
  (document.fullscreenElement || document.body).appendChild(t);

  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    t.classList.remove("show");
    setTimeout(() => t.remove(), 300);
  };
  btn.addEventListener("click", () => { performUndo(); close(); });
  requestAnimationFrame(() => t.classList.add("show"));
  setTimeout(close, 6000);
}

/**
 * Push the selected element's values into the design panel.
 *
 * Every control is write-only against designState, so anything that changes the
 * selection — flipping Перед/Зад, clicking another element on the shirt, adding
 * or deleting a layer — must call this or the form goes stale and silently edits
 * the wrong element.
 */
function syncPanelFromState() {
  const el = selectedElement();
  const isText = !!el && el.type === "text";
  const isImg = !!el && el.type === "image";

  const show = (id, on, mode) => {
    const n = document.getElementById(id);
    if (n) n.style.display = on ? (mode || "flex") : "none";
  };
  show("dock-sel", !!el);
  show("dock-textrow", isText);

  const icon = document.getElementById("dock-sel-icon");
  if (icon) icon.innerHTML = el ? (isText ? _ICON_TEXT : _ICON_IMG) : "";

  const name = document.getElementById("dock-sel-name");
  if (name) name.textContent = el ? (isText ? "" : (el.name || "")) : "";

  const swatch = document.getElementById("text-color-picker");
  if (swatch) {
    // Only a text layer has a colour; keep the control in place for a logo so the
    // strip doesn't reflow, but disable it.
    swatch.style.visibility = isText ? "visible" : "hidden";
    if (isText) swatch.value = el.color;
  }

  // One numeric field drives font size for text and scale % for a logo.
  const num = document.getElementById("dock-sel-num");
  if (num && el) {
    if (isText) { num.min = 24; num.max = 240; num.value = el.size; num.title = "Размер шрифта, px"; }
    else { num.min = 10; num.max = 200; num.value = el.scalePct; num.title = "Масштаб, %"; }
  }

  const ti = document.getElementById("text-content-input");
  if (ti) ti.value = isText && !el.placeholder ? el.content : "";

  if (isText) {
    const fs = document.getElementById("font-family-select");
    if (fs) fs.value = el.font;
    [["btn-bold", "bold"], ["btn-italic", "italic"]].forEach(([id, prop]) => {
      const b = document.getElementById(id);
      if (!b) return;
      b.classList.toggle("active", !!el[prop]);
      b.setAttribute("aria-pressed", String(!!el[prop]));
    });
  }

  // The drag/resize/rotate hint is advice about a thing that is not there
  // yet until something has been added, so it only appears once it applies.
  const hint = document.querySelector(".dock-hint");
  if (hint) {
    hint.style.display =
      (_viewHasContent("front") || _viewHasContent("back")) ? "" : "none";
  }

  updateViewToggleMarkers();
  renderPositionGuide();
  p3SyncPlace();
}

// ================================================================
// SECTION 10b — CART (Phase 2: account-bound cart + multi-item checkout)
// ================================================================
// Cart state/UI live in the shared module (assets/cart.js → window.LOOM_CART).
// This file only BUILDS payloads (design json, proofs) and hands them over.

function _esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function _authHeaders(json) {
  const h = json ? { "Content-Type": "application/json" } : {};
  const token = window.LOOM_AUTH && window.LOOM_AUTH.getToken && window.LOOM_AUTH.getToken();
  if (token) h["Authorization"] = "Bearer " + token;
  return h;
}
// Serialise one element. Positions stay NORMALISED; the view's printRect ships
// alongside so the admin can convert to cm without re-deriving the geometry.
function _serializeElement(el) {
  const base = {
    id: el.id, type: el.type,
    nx: +el.nx.toFixed(5), ny: +el.ny.toFixed(5),
    rotation: el.rotation || 0,
  };
  if (el.type === "text") {
    return Object.assign(base, {
      content: el.content, font: el.font, size: el.size,
      color: el.color, bold: !!el.bold, italic: !!el.italic,
    });
  }
  const img = Object.assign(base, { name: el.name, scalePct: el.scalePct, key: el.key || null });
  if (el.artworkId) {
    img.artworkId = el.artworkId;
    img.artworkPrice = el.artworkPrice || 0;
    img.artworkAuthor = el.artworkAuthor || null;
    img.artworkKey = el.artworkKey || null;
  }
  return img;
}

function _serializeView(view) {
  const r = printRect(view);
  return {
    printRect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) },
    // Placeholder copy is preview-only and must never be stored as artwork.
    elements: elementsOf(view).filter((e) => e.type === "text"
      ? !!e.content && !e.placeholder
      : !!e.img).map(_serializeElement),
  };
}

// v2 = normalised, multi-element. Readers must branch on `v`: anything without it
// is the legacy single text + single image in raw texture px (see
// admin/assets/order-detail.js), and must keep rendering against LEGACY_PRINT_AREA.
function _buildDesignJson() {
  return JSON.stringify({
    v: 2,
    shirtColor: designState.shirtColor,
    size: selectedSize,
    texSize: TEX_SIZE,
    refRect: { w: REF_RECT.w, h: REF_RECT.h },
    platenCm: { w: PLATEN_CM.w, h: PLATEN_CM.h },
    front: _serializeView("front"),
    back: _serializeView("back"),
  });
}
// Generic R2 upload from any data URL (logo, flat print PNG, 3D mockup JPEG).
// Returns the R2 key, or null on any failure (non-fatal — proofs are best-effort).
async function _uploadDataUrl(dataUrl, filename) {
  if (!dataUrl) return null;
  try {
    const [header, b64] = dataUrl.split(",");
    const mime = header.match(/:(.*?);/)?.[1] || "image/png";
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const fd = new FormData();
    fd.append("file", new File([new Blob([bytes], { type: mime })], filename || "asset.png", { type: mime }));
    // Uploads are tied to the signed-in user, so send the session along.
    const up = await fetch(getApiBase() + "/api/uploads", {
      method: "POST", body: fd, headers: _authHeaders(false), credentials: "include",
    });
    if (up.ok) return (await up.json()).key || null;
  } catch (e) { /* non-fatal */ }
  return null;
}

// The image elements on a view that still carry pixels, in draw order.
function _imageElements(view) {
  return elementsOf(view).filter((e) => e.type === "image" && e.img && uploadedFileData[e.id]);
}

/**
 * Upload every logo on a view and stamp each element's R2 key onto it (so
 * _buildDesignJson can reference them). Resolves to the FIRST key, which is what
 * goes in the order's logo_key / back_logo_key column — those hold one logo per
 * side, and the print master PNG already bakes all of them, so extra logos ride
 * along inside design_json rather than needing a schema change.
 */
async function _uploadLogoFor(view) {
  const els = _imageElements(view);
  if (!els.length) return null;
  const keys = await Promise.all(els.map((el) => {
    const f = uploadedFileData[el.id];
    return _uploadDataUrl(f.base64, f.name || view + "-logo.png");
  }));
  els.forEach((el, i) => { el.key = keys[i] || null; });
  return keys[0] || null;
}

/** Did any logo on this view fail to upload? */
function _logoUploadIncomplete(view) {
  return _imageElements(view).some((el) => !el.key);
}

// ── Plain-text summaries (order modal, Telegram payload) ─────────
// A view can now carry several texts/logos, so these join them instead of
// reaching for a single hard-coded slot.
function _viewTexts(view) {
  return elementsOf(view).filter((e) => e.type === "text" && e.content && !e.placeholder);
}
function _textSummary(view) {
  return _viewTexts(view).map((e) => e.content).join(" · ");
}
function _fontSummary(view) {
  return [...new Set(_viewTexts(view).map((e) => e.font))].join(", ");
}
function _logoSummary(view) {
  return elementsOf(view).filter((e) => e.type === "image" && e.img)
    .map((e) => e.name || "logo").join(" · ");
}
/** Average logo scale on a view — the modal shows one number. */
function _scaleSummary(view) {
  const imgs = elementsOf(view).filter((e) => e.type === "image" && e.img);
  if (!imgs.length) return 100;
  return Math.round(imgs.reduce((a, e) => a + e.scalePct, 0) / imgs.length);
}

// Render the PRINT master for a view: ONLY the artwork (logo + text), cropped to
// the print area, on a TRANSPARENT background, shadow-free, at PRINT_DPI over the
// product's physical platen (PLATEN_CM). This is the file a print shop reproduces.
// Uses the exact same geometry as drawTexture() so the placement matches the
// preview pixel-for-pixel; only the resolution differs.
// Returns a PNG data URL, or null if the view is empty.
const PRINT_DPI = 235;     // 30×40 cm → 2776×3701 px, whatever the model's UV rect spans
const PRINT_MAX_PX = 12e6; // iOS Safari refuses canvases over ~16.7M px; keep a margin
/** Texture px → print px. The rect always spans PLATEN_CM.w, so the dpi is fixed. */
function _printScale(r) {
  let s = (PLATEN_CM.w / 2.54) * PRINT_DPI / r.w;
  const px = r.w * r.h * s * s;
  if (px > PRINT_MAX_PX) {
    s *= Math.sqrt(PRINT_MAX_PX / px);
    const dpi = Math.round(r.w * s / (PLATEN_CM.w / 2.54));
    console.warn(`[LOOM] print file capped to ${PRINT_MAX_PX} px: ${dpi} dpi on ${PLATEN_CM.w}×${PLATEN_CM.h} cm` +
      (dpi < MIN_PRINT_DPI ? ` (below MIN_PRINT_DPI ${MIN_PRINT_DPI})` : ""));
  }
  return s;
}
// POST /api/uploads refuses files over 15 MiB (backend/src/routes/public.ts).
const PRINT_MAX_BYTES = 14.5 * 1024 * 1024;
/** Print PNG that fits the upload cap: a dense photo near full size re-renders at a lower dpi, never under MIN_PRINT_DPI. */
function _renderPrintCanvas(view) {
  if (!_viewHasPrint(view)) return null;
  const r = printRect(view);
  const minS = (PLATEN_CM.w / 2.54) * MIN_PRINT_DPI / r.w;
  let s = _printScale(r);
  for (;;) {
    const url = _paintPrint(view, r, s);
    const bytes = (url.length - url.indexOf(",") - 1) * 0.75;
    if (bytes <= PRINT_MAX_BYTES || s <= minS) return url;
    // PNG bytes track pixel count; 5% margin.
    s = Math.max(minS, s * Math.sqrt(PRINT_MAX_BYTES / bytes) * 0.95);
    console.warn(`[LOOM] print PNG ${(bytes / 1048576).toFixed(1)} MB is over the upload cap: ` +
      `re-rendering at ${Math.round(r.w * s / (PLATEN_CM.w / 2.54))} dpi`);
  }
}
function _paintPrint(view, r, s) {
  const c = document.createElement("canvas");
  c.width = Math.round(r.w * s);
  c.height = Math.round(r.h * s);
  const ctx = c.getContext("2d");
  ctx.scale(s, s);
  ctx.translate(-r.x, -r.y); // texture coords → print-area-local

  // Same painter as the on-garment preview, minus the screen-only drop shadow —
  // but with the FLAT mapping, not the warped one: the centreline warp corrects
  // the posed 3D scan, and a real shirt isn't posed. nx 0.5 must land on the
  // physical platen centre in the file a print shop receives.
  elementsOf(view).forEach((el) => {
    if (el.type === "text" && el.placeholder) return;
    drawElementIn(ctx, el, r, false);
  });
  const url = c.toDataURL("image/png");
  c.width = c.height = 0; // iOS frees canvas memory only when it shrinks
  return url;
}

// Capture production proofs for the current design: shadow-free flat print PNGs +
// 3D garment mockups (JPEG). Uploads them and returns R2 keys + the mockup data
// URLs (so the Telegram worker payload can reuse them without re-rendering).
async function captureProofs() {
  const active = { front: _viewHasPrint("front"), back: _viewHasPrint("back") };

  // Flat print masters (artwork-only, transparent, hi-res) for non-empty views.
  const printData = {
    front: active.front ? _renderPrintCanvas("front") : null,
    back: active.back ? _renderPrintCanvas("back") : null,
  };

  // 3D mockups — one still frame per side; the customer's camera comes back.
  const mockData = { front: null, back: null };
  if (renderer && camera && controls && scene && shirtObject) {
    applyActiveTexture();
    ["front", "back"].forEach((v) => {
      mockData[v] = _snapshotURL("image/jpeg", 0.85, v);
    });
  }

  // No 3D preview opened: the flat editor's garment stands in, so every order
  // still carries a front and a back mockup.
  if (!mockData.front) mockData.front = await _renderFlatMockup("front");
  if (!mockData.back) mockData.back = await _renderFlatMockup("back");

  // Interactive 3D review model — the exact textured garment, baked, for the admin.
  // Snapshotted now with the mockups, but NOT uploaded here: it is ~6 MB. Only
  // its key is reserved; addToCart hands the bytes to LOOM_CART.uploadModel,
  // which uploads them in the background, across pages (G5 budget).
  const has3D = !!shirtObject && typeof THREE.GLTFExporter !== "undefined";
  const glb = has3D ? captureGLB() : null;

  // Upload everything in parallel. Both mockups always (a blank side still shows
  // the garment); prints only for sides with a design, gated above.
  const [frontPrintKey, backPrintKey, frontMockupKey, backMockupKey, modelKey] = await Promise.all([
    printData.front ? _uploadDataUrl(printData.front, "front-print.png") : null,
    printData.back ? _uploadDataUrl(printData.back, "back-print.png") : null,
    mockData.front ? _uploadDataUrl(mockData.front, "front-mockup.jpg") : null,
    mockData.back ? _uploadDataUrl(mockData.back, "back-mockup.jpg") : null,
    has3D ? _reserveModelKey() : null,
  ]);

  return {
    frontPrintKey, backPrintKey, frontMockupKey, backMockupKey, modelKey, glb,
    frontMockupData: mockData.front, backMockupData: mockData.back,
  };
}

// The key the 3D model will be stored under (POST /api/uploads/model); the
// bytes follow with PUT. Best-effort, like every proof.
async function _reserveModelKey() {
  try {
    const r = await fetch(getApiBase() + "/api/uploads/model", {
      method: "POST", headers: _authHeaders(false), credentials: "include",
    });
    if (r.ok) return (await r.json()).key || null;
  } catch (e) { /* non-fatal */ }
  return null;
}
/** LOOM-313: a text still on its sample: the bar opens on that layer, the field in its error look. True = asked. */
function atlAskText() {
  const view = ["front", "back"].find((v) => elementsOf(v).some((el) => el.type === "text" && el.placeholder));
  if (!view) return false;
  if (cfmOn()) cfmGo(1); // the field belongs to the Dizayn step
  if (designState.activeView !== view) setActiveView(view);
  designState[view].selId = elementsOf(view).find((el) => el.type === "text" && el.placeholder).id;
  syncPanelFromState();
  redrawActive();
  atlTextOpen(true);
  return true;
}

async function addToCart(opts) {
  opts = opts || {}; // { openDrawer=true } — buyNow() passes false and navigates itself
  // LOOM-401: a pair adds its two tees; a template's print is on the garment before the proofs.
  if (_tpl && _tpl.id && !opts._tplOne) {
    if (_tpl.pair) return tplAddPair(opts);
    const on = !!_tplEl()[1];
    if (!on && _atlD()) tplForget(); // the customer deleted its layer
    else if (!tplReady()) return tplAskFill();
    else if (!on) await tplPlace();
  }
  if (!sizeChosen()) return false;
  const unsold = unsoldReason();
  if (unsold) { showToast(unsold, "error"); return false; }
  // The login modal and the cart drawer live outside the stage and would be
  // invisible in full screen, so leave it first.
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  // Require real copy or removal before login, uploads, and the cart request.
  if (_atl() && atlAskText()) return false;
  for (const view of ["front", "back"]) {
    const pending = elementsOf(view).find((el) => el.type === "text" && el.placeholder);
    if (!pending) continue;
    setStep("design");
    if (_isSheetLayout()) setSheetOpen(true);
    if (designState.activeView !== view) setActiveView(view);
    designState[view].selId = pending.id;
    syncPanelFromState();
    redrawActive();
    showToast(CT("cfg.untouchedTextCart", "Введите текст или удалите этот текстовый слой, чтобы добавить товар в корзину."), "error");
    const input = document.getElementById("text-content-input");
    if (input) {
      requestAnimationFrame(() => {
        // Every layout: on desktop the field can sit under the panel footer.
        input.scrollIntoView({ block: "nearest" });
        if (input.getClientRects().length) input.focus({ preventScroll: true });
      });
    }
    return false;
  }
  // Account-bound cart. LOOM-363: no account = a guest account, no sign-in
  // here; the number is confirmed after the order. The modal is the fallback
  // for an API without the guest route.
  let user = window.LOOM_AUTH && window.LOOM_AUTH.ensureSession ? await window.LOOM_AUTH.ensureSession() : null;
  if (!user) try {
    user = window.LOOM_LOGIN_MODAL
      ? await window.LOOM_LOGIN_MODAL.requireAuth({
          intent: opts.openDrawer === false ? "buy" : "cart",
          onLeave: () => saveLayout(true), // the page may be gone when the buyer is back from Telegram
        })
      : (window.LOOM_AUTH ? await window.LOOM_AUTH.getCurrentUser() : null);
  } catch { return; } // login modal cancelled
  if (!user) { showToast(CT("cfg.toastLoginCart", "Войдите, чтобы добавить в корзину"), "error"); return; }

  const btn = document.getElementById("btn-add-to-cart");
  const orderBtn = document.getElementById("btn-place-order");
  // proofs + uploads take seconds on mobile — the button must say so
  const btnLabel = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.innerHTML =
      '<svg class="spinner" width="17" height="17" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" fill="none" opacity=".25"/><path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" fill="none" stroke-linecap="round"/></svg>' +
      '<span>' + _esc(CT("cfg.preparing", "Готовим макеты…")) + '</span>';
  }
  if (orderBtn) orderBtn.disabled = true;
  const t0 = performance.now();
  try {
    // Capture proofs NOW — the design is only live here; it's gone by checkout.
    // A blank product is the plain garment, as the catalogue adds it: no files.
    const [logoKey, backLogoKey] = _blankOnly
      ? [null, null]
      : await Promise.all([_uploadLogoFor("front"), _uploadLogoFor("back")]);
    await _printFontsReady();
    const proofs = _blankOnly ? {} : await captureProofs();
    // A side with artwork but no print master would reach the print shop empty.
    if ((_viewHasPrint("front") && !proofs.frontPrintKey) || (_viewHasPrint("back") && !proofs.backPrintKey)) {
      showToast(CT("cfg.toastAddError", "Ошибка добавления"), "error");
      return false;
    }
    const designJson = _blankOnly
      ? JSON.stringify({ plain: true, shirtColor: designState.shirtColor, size: selectedSize })
      : _buildDesignJson();
    const had = _atlD() ? ((window.LOOM_CART.state || {}).items || []).map((i) => String(i.id)) : null; // PRD-218
    try {
      await window.LOOM_CART.add({
        productId: currentProduct ? currentProduct.id : null,
        designJson,
        logoKey,
        backLogoKey,
        frontPrintKey: proofs.frontPrintKey,
        backPrintKey: proofs.backPrintKey,
        frontMockupKey: proofs.frontMockupKey,
        backMockupKey: proofs.backMockupKey,
        modelKey: proofs.modelKey,
        unitPrice: currentUnitPrice(),
        quantity: opts.quantity || 1, // the phone flow's Miqdor wheel
      });
    } catch (err) {
      if (err && err.status === 401) showToast(CT("cfg.toastLoginCart", "Войдите, чтобы добавить в корзину"), "error");
      else {
        if (err && err.code === "product_unavailable") showProductUnavailable();
        showToast(unsoldText(err && err.code) || err.message || CT("cfg.toastAddError", "Ошибка добавления"), "error");
      }
      return false;
    }
    _draftInBag = _draftSig();
    if (!window.__loomEditingCartItem) _draftDrop();
    // The item already carries the model's key; the bytes upload in the
    // background and resume on the next page if this one is left (cart.js).
    // `saved` settles once the .glb is built and kept on the device.
    const saved = proofs.modelKey ? window.LOOM_CART.uploadModel(proofs.modelKey, proofs.glb) : null;
    let added = CT("cfg.toastAddedCart", "Добавлено в корзину");
    // Editing a bag item? The new row replaced it — drop the old one.
    if (window.__loomEditingCartItem) {
      await window.LOOM_CART.remove(window.__loomEditingCartItem);
      window.__loomEditingCartItem = null;
      try {
        const url = new URL(location.href);
        url.searchParams.delete("item");
        history.replaceState(null, "", url.toString());
      } catch (e) { /* cosmetic */ }
      added = CT("cfg.toastCartUpdated", "Корзина обновлена");
    }
    if (opts.onAdded) opts.onAdded(); // the phone flow flashes, then opens the cart itself
    else if (opts.openDrawer !== false) {
      // The drawer marks the new line itself; a toast would cover its payment note.
      if (!atdHandoff(had, btn)) { showToast(added); window.LOOM_CART.open(); }
    }
    // buyNow leaves the page next: wait until the .glb is kept on the device
    // (not uploaded), for at most what is left of 8 s (G5 is 10 s on a
    // mid-range phone; 2 s stay for the checkout load).
    else if (saved) {
      await Promise.race([saved, new Promise((r) => setTimeout(r, Math.max(0, 8000 - (performance.now() - t0))))]);
    }
    return true;
  } catch (e) {
    showToast("Ошибка сети", "error");
    return false;
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = btnLabel; }
    if (orderBtn) orderBtn.disabled = false;
  }
}

// "Купить сейчас" — Amazon-style buy-now: add the live design to the bag,
// then jump straight to checkout (skipping the drawer).
async function buyNow() {
  if (atlAskSize(buyNow)) return; // LOOM-309: runs again on the size tap
  trackStep("cfg_checkout_submit");
  const ok = await addToCart({ openDrawer: false });
  if (ok) location.href = "checkout.html";
}
function bindCart() {
  // drawer, badge, checkout handoff → assets/cart.js; we only own "add"
  document.getElementById("btn-add-to-cart")?.addEventListener("click", function cart() {
    if (atlAskSize(cart)) return; // LOOM-309: runs again on the size tap
    trackStep("cfg_cart");
    addToCart();
  });
}

// ----------------------------------------------------------------
// Build color swatch buttons from SHIRT_COLORS array
// ----------------------------------------------------------------
function buildColorSwatches() {
  const container = document.getElementById("color-swatches");
  if (!container) return;
  container.textContent = ""; // rebuilt for the product's config and on a language switch

  SHIRT_COLORS.forEach((def) => {
    const { hex, light } = def;
    const btn = document.createElement("button");
    btn.className = "swatch-btn";
    btn.title = colorLabel(def);
    btn.setAttribute("aria-label", btn.title);
    btn.dataset.hex = hex;
    btn.style.background = hex;
    if (light) btn.style.border = "2px solid #D1D5DB";

    if (def.available === false) {
      // Switched off in admin: shown struck through, refused with a reason.
      btn.classList.add("is-unavailable");
      btn.setAttribute("aria-disabled", "true");
      btn.title += " — " + CT("cfg.unavailable", "Недоступно");
      btn.addEventListener("click", () => showToast(unsoldText("color_unavailable"), "error"));
    } else {
      btn.addEventListener("click", () => selectShirtColor(hex, btn));
    }
    container.appendChild(btn);
  });
  atlBuildColors(); // LOOM-308: the Atelye colour stack, same colours
  syncPickers();
}

// ----------------------------------------------------------------
// Picker radio state and keys (colour swatches, sizes)
// ----------------------------------------------------------------
/**
 * The one place the pickers' checked state is written: the visual class,
 * role and aria-checked, and a roving tabindex so Tab enters each group at the
 * checked item (the first one while nothing is checked). Clicks, arrow keys,
 * undo, Reset, saved layouts and cart edits all go through here.
 */
function syncPickers() {
  const hex = String(designState.shirtColor || "").toUpperCase();
  _syncRadios("color-swatches", ".swatch-btn", "selected", (b) => String(b.dataset.hex).toUpperCase() === hex);
  _syncRadios("size-selector", ".size-btn", "active", (b) => b.dataset.size === selectedSize);
  atlSyncCaption();
  atlSyncColors();
  atlSyncStrip(); // LOOM-309: the strip's size buttons and tag
}

function _syncRadios(id, sel, cls, isOn) {
  const items = document.querySelectorAll("#" + id + " " + sel);
  let tab = items[0];
  items.forEach((b) => {
    const on = isOn(b);
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(on));
    b.classList.toggle(cls, on);
    b.tabIndex = -1;
    if (on) tab = b;
  });
  if (tab) tab.tabIndex = 0;
}

/** Arrow keys move the choice, skipping switched-off items, like native radios. */
function bindPickerKeys() {
  [["color-swatches", ".swatch-btn"], ["size-selector", ".size-btn"], ["cam-tiles", ".cam-tile"]].forEach(([id, sel]) => {
    const group = document.getElementById(id);
    if (!group) return;
    group.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
      const items = [...group.querySelectorAll(sel)];
      let i = items.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault(); // also tells _onEdKeyDown the key is taken
      for (let n = 1; n < items.length; n++) {
        i = (i + step + items.length) % items.length;
        if (items[i].getAttribute("aria-disabled") !== "true") { items[i].focus(); items[i].click(); return; }
      }
    });
  });
}

// ----------------------------------------------------------------
// Size selector
// ----------------------------------------------------------------
function bindSizeSelector() {
  // Delegated: buildSizeButtons() replaces the buttons with the product's sizes.
  const row = document.getElementById("size-selector");
  if (!row) return;
  row.addEventListener("click", (e) => {
    const btn = e.target.closest(".size-btn");
    if (!btn) return;
    trackStep("cfg_style");
    selectedSize = btn.dataset.size;
    syncPickers();
    row.classList.remove("need-size");
    row.removeAttribute("aria-invalid");
  });
}

/**
 * True when a size is picked. Otherwise it stays on (or returns to) step 2,
 * highlights the size row and says why, so step 3 never opens without one.
 */
function sizeChosen() {
  if (selectedSize) return true;
  if (_atl()) { // LOOM-309: the strip asks for the size; no step, no toast
    if (!_atlNeed) _atlNeed = { run: null };
    atlSyncStrip();
    atdFocusSizes(); // PRD-218
    return false;
  }
  if (currentStep !== "color") setStep("color");
  const row = document.getElementById("size-selector");
  if (row) {
    // Restart the pulse on every refused tap.
    row.classList.remove("need-size");
    void row.offsetWidth;
    row.classList.add("need-size");
    row.setAttribute("aria-invalid", "true");
    row.scrollIntoView({ block: "nearest" });
  }
  showToast(CT("cfg.sizeRequired", "Сначала выберите размер"), "error");
  return false;
}

// ----------------------------------------------------------------
// Center buttons for text and logo
// ----------------------------------------------------------------
// "По центру" — nx 0.5 is the garment's measured centreline on BOTH faces, so
// this now actually centres the artwork instead of landing ~150px (front) /
// ~250px (back) to one side, as a fixed TEX_SIZE/2 did.
// The phone's step 3 "Markazga" (LOOM-295) runs the same.
function centerSelected() {
  const el = selectedElement();
  if (!el) return;
  el.nx = 0.5;
  redrawActive();
}

function bindCenterButtons() {
  const b = document.getElementById("btn-center-text");
  if (b) b.addEventListener("click", centerSelected);
}

// ----------------------------------------------------------------
// Populate font <select> options
// ----------------------------------------------------------------
function buildFontOptions() {
  const sel = document.getElementById("font-family-select");
  if (!sel) return;
  FONT_OPTIONS.forEach(({ value, label }) => {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    opt.style.fontFamily = value;
    sel.appendChild(opt);
  });
}

// ----------------------------------------------------------------
// Tab navigation (Color / Text / Image / Summary)
// ----------------------------------------------------------------
function bindTabNav() {
  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabContents = document.querySelectorAll(".tab-content");

  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;

      tabBtns.forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === target);
        b.setAttribute(
          "aria-selected",
          b.dataset.tab === target ? "true" : "false",
        );
      });

      tabContents.forEach((tc) => {
        const active = tc.id === "tab-" + target;
        tc.classList.toggle("active", active);
        if (active) tc.style.display = "flex";
        else tc.style.display = "none";
      });

      // Update summary when that tab opens
      if (target === "summary") updateSummaryTab();
    });
  });
}

// ----------------------------------------------------------------
// Front / Back view toggle
// ----------------------------------------------------------------
function bindViewToggle() {
  [["btn-view-front", "front"], ["btn-view-back", "back"]].forEach(([id, v]) => {
    const btn = document.getElementById(id);
    if (btn) btn.addEventListener("click", () => setActiveView(v));
  });
}

/** Single entry point for changing face — used by the toggle AND the guide. */
function setActiveView(view, keepCamera) {
  stopCamMotion(); // Front/Back (even the side already shown) ends Turntable
  if (designState.activeView === view) return;
  flushBake(); // a deferred bake belongs to the face being left, not the new one
  designState.activeView = view;

  [["btn-view-front", "front"], ["btn-view-back", "back"]].forEach(([id, v]) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.classList.toggle("active", v === view);
    btn.setAttribute("aria-pressed", String(v === view));
  });

  // Animate camera to selected view (Reset view glides there itself)
  if (!keepCamera) setCameraView(view);

  // Swap texture so the material shows the correct design face
  applyActiveTexture();

  // Re-point the panel at THIS side's layers. Without this the form keeps showing
  // the other side's text, which reads as "the back won't take a design".
  syncPanelFromState();

  // Refresh the design preview
  refreshDesignCanvas();

  // Re-pin the live overlay to the new face.
  if (editMode) drawEditor();
  atlSyncTools(); // LOOM-308: Orqa / Old
}

/** Dot on the Перед/Зад buttons marking a side that already carries artwork. */
function updateViewToggleMarkers() {
  [["btn-view-front", "front"], ["btn-view-back", "back"]].forEach(([id, v]) => {
    const btn = document.getElementById(id);
    if (btn) btn.classList.toggle("has-design", _viewHasContent(v));
  });
  // Everything that changes "is there a design?" funnels through here, so the
  // CTA wording and the step ticks ride along rather than needing their own
  // call sites scattered through the add/delete/undo paths.
  if (typeof updateCartCta === "function") updateCartCta();
  if (_viewHasContent("front") || _viewHasContent("back")) draftHide(); // a new design has begun
  if (typeof markStepsDone === "function") markStepsDone();
  atlSyncTools(); // LOOM-308: the colour stack shows only on an empty design
}

// ================================================================
// SECTION 11 — COLOR TAB CONTROLS
// ================================================================

function bindColorControls() {
  const picker = document.getElementById("custom-color-picker");
  const hexIn = document.getElementById("custom-color-hex");
  if (!picker || !hexIn) return;

  picker.addEventListener("input", () => {
    hexIn.value = picker.value.toUpperCase();
    selectShirtColor(picker.value, null);
  });

  hexIn.addEventListener("input", () => {
    const v = hexIn.value.trim();
    if (/^#[0-9A-Fa-f]{6}$/.test(v)) {
      picker.value = v;
      selectShirtColor(v, null);
    }
  });
}

function selectShirtColor(hex, clickedBtn) {
  trackStep("cfg_style");
  paintShirtColor(hex);
}

/** Apply a garment colour everywhere it shows, without counting a funnel step. */
function paintShirtColor(hex) {
  designState.shirtColor = hex;

  syncPickers();

  // Keep the custom picker in sync
  const picker = document.getElementById("custom-color-picker");
  const hexIn = document.getElementById("custom-color-hex");
  if (picker) picker.value = hex;
  if (hexIn) hexIn.value = hex.toUpperCase();

  // Redraw both sides so color change shows immediately
  drawTexture("front");
  drawTexture("back");
  applyActiveTexture();
  // The flat editor is the surface the user is actually looking at while they
  // pick a colour, so it has to repaint too — the 3D alone is not enough.
  renderFlatEditor();
  if (renderer && camera && scene && !flatMode) { updateStudioRig(); renderer.render(scene, camera); }
  if (_tpl && !_tplPlacing) tplOnColor(); // LOOM-401: the template's ink follows the garment
}

// ================================================================
// SECTION 12 — TEXT TAB CONTROLS
// ================================================================

function bindTextControls() {
  const textIn = document.getElementById("text-content-input");
  const fontSel = document.getElementById("font-family-select");
  const colorPkr = document.getElementById("text-color-picker");
  const btnBold = document.getElementById("btn-bold");
  const btnItal = document.getElementById("btn-italic");

  if (!textIn) return;

  // The selected TEXT element, or null when a logo (or nothing) is selected.
  const getTxt = () => {
    const el = selectedElement();
    return el && el.type === "text" ? el : null;
  };

  textIn.addEventListener("input", () => {
    const t = getTxt();
    if (!t) return;
    const enteredText = textIn.value;
    t.placeholder = enteredText.trim().length === 0;
    t.content = t.placeholder
      ? CT("cfg.newTextDefault", "Ваш текст")
      : enteredText;
    updateViewToggleMarkers();
    scheduleRedraw(); // coalesce — fast typing must not re-upload per keystroke
  });

  if (fontSel) fontSel.addEventListener("change", () => {
    const t = getTxt();
    if (!t) return;
    t.font = fontSel.value;
    // Pre-load the font in the browser before redrawing
    document.fonts.load(`24px "${fontSel.value}"`, "AaЯя").then(() => redrawActive());
  });

  if (colorPkr) colorPkr.addEventListener("input", () => {
    const t = getTxt();
    if (!t) return;
    t.color = colorPkr.value;
    scheduleRedraw();
  });

  [[btnBold, "bold"], [btnItal, "italic"]].forEach(([btn, prop]) => {
    if (!btn) return;
    btn.addEventListener("click", () => {
      const t = getTxt();
      if (!t) return;
      t[prop] = !t[prop];
      btn.classList.toggle("active", t[prop]);
      btn.setAttribute("aria-pressed", String(t[prop]));
      redrawActive();
    });
  });
}

// ================================================================
// SECTION 13 — IMAGE TAB CONTROLS
// ================================================================

function bindImageControls() {
  const fileInput = document.getElementById("logo-file-input");
  const stage = document.getElementById("three-container");
  if (!fileInput) return;

  fileInput.addEventListener("change", function () {
    if (this.files && this.files[0]) handleImageFile(this.files[0]);
  });

  // Drop an image anywhere on the 3D stage to add it as a new logo layer —
  // the dedicated upload well went away with the dock redesign.
  if (stage) {
    stage.addEventListener("dragover", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
      e.preventDefault();
      stage.classList.add("drag-over");
    });
    stage.addEventListener("dragleave", () => stage.classList.remove("drag-over"));
    stage.addEventListener("drop", (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files[0]) return;
      e.preventDefault();
      stage.classList.remove("drag-over");
      _pendingLogoIsNew = true;
      handleImageFile(e.dataTransfer.files[0]);
    });
  }
}

// Pinned, verbatim upstream (assets/vendor/README.md). Loaded only when the
// browser cannot decode a HEIC photo itself (everything except Safari).
const HEIC_DECODER = "assets/vendor/heic-to.js?v=1";

// Print resolution of a raster logo: the pixels it keeps over its placed size.
// A 100% logo's long edge is 0.30 × TEX_SIZE against REF_RECT's width, and the
// print rect is PLATEN_CM.w wide, so the placed size is the same on any view.
const MIN_PRINT_DPI = 150;
function printDpi(longEdgePx, scalePct) {
  const longCm = (scalePct / 100) * (TEX_SIZE * 0.30 / REF_RECT.w) * PLATEN_CM.w;
  return longEdgePx / (longCm / 2.54);
}

/** Warn once each time a raster logo drops below MIN_PRINT_DPI. SVG is vector. */
function checkPrintDpi(el) {
  if (!el || el.type !== "image" || !el.img) return;
  if (el.tpl) { el._lowDpi = false; return; } // LOOM-401: each template photo is judged in its slot
  // LOOM-400: marketplace prints are curated and printed from the designer's
  // full-resolution original (artworkKey), so never warn about them.
  if (el.artworkId) { el._lowDpi = false; if (_atlMsg && _atlMsg.kind === "low" && _atlMsg.el === el) atlMsg(null); return; }
  const f = uploadedFileData[el.id];
  if (f && f.type === "image/svg+xml") return;
  const px = Math.max(el.img.naturalWidth || 0, el.img.naturalHeight || 0);
  const low = px > 0 && printDpi(px, el.scalePct) < MIN_PRINT_DPI;
  if (low && !el._lowDpi && _atl() && !_atlD()) { // desktop says it in the bar under the print
    atlMsg("low", "cfg.lowDpiShort", "Низкое качество: при таком размере печать может быть размытой.",
      ["cfg.presetS", "Малый 10 см"], () => p3SetWidthCm(el, 10), el);
  } else if (low && !el._lowDpi && !_atl()) {
    showToast(CT("cfg.uploadLowDpi", "Низкое разрешение: при таком размере печать может быть размытой. Уменьшите изображение или загрузите файл побольше."), "warning");
  }
  if (!low && _atlMsg && _atlMsg.kind === "low" && _atlMsg.el === el) atlMsg(null); // fixed
  el._lowDpi = low;
}

/**
 * LOOM-357: the scalePct that makes a face's first image as wide as the large
 * preset (28 cm of the 30 cm platen), or as tall as that share of the print
 * area when its height is what runs out. The aspect is the image's own.
 */
const FIRST_IMAGE_FILL = 28 / 30;
function firstImageScale(img) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const r = printRect();
  if (!w || !h || !r.w || !r.h) return 100;
  const long = Math.max(w, h);
  // The long edge as a share of the print rect's width (scalePct 100 = 0.30 × TEX_SIZE on REF_RECT's).
  const share = FIRST_IMAGE_FILL * Math.min(long / w, (r.h / r.w) * (long / h));
  return Math.round(Math.max(10, Math.min(200, 100 * share / (TEX_SIZE * 0.30 / REF_RECT.w))));
}

// tok: the HEIC re-run passes its upload's token (LOOM-312); a fresh pick has none.
function handleImageFile(file, meta, tok) {
  if (_blankOnly) return;
  // LOOM-312: in Atelye the strip shows the read, a refusal and Bekor qilish;
  // a read that is cancelled or replaced by a newer pick is ignored.
  const atl = _atl();
  const first = tok == null;
  if (first) tok = ++_atlUpSeq;
  const live = () => !atl || tok === _atlUpSeq;
  const refuse = (key, fb) => {
    if (!live()) return;
    if (!atl) return showToast(CT(key, fb), "error");
    atlUpEnd();
    atlMsg("err", key, fb, ["cfg.retry", "Повторить"], atlRepick);
  };
  // Phones often hand over HEIC with an empty or generic type, so the
  // extension counts too.
  const heic = /^image\/hei[cf]$/.test(file.type) || /\.hei[cf]$/i.test(file.name || "");
  if (!file.type.startsWith("image/") && !heic) {
    refuse("cfg.uploadErrType", "Пожалуйста, загрузите файл изображения (PNG, JPG, WebP, HEIC, SVG)");
    return;
  }

  if (file.size > 15 * 1024 * 1024) {
    refuse("cfg.uploadErrSize", "Файл слишком большой (макс. 15 МБ)");
    return;
  }
  if (atl && first) atlUpStart();

  const reader = new FileReader();
  if (atl) reader.onerror = () => refuse("cfg.uploadErrRead", "Не удалось открыть изображение. Попробуйте файл JPG или PNG.");
  reader.onload = (e) => {
    if (!live()) return;
    const img = new Image();
    img.onerror = () => {
      const failed = () => refuse("cfg.uploadErrRead", "Не удалось открыть изображение. Попробуйте файл JPG или PNG.");
      if (!heic || !live()) return failed();
      // Convert to JPEG and start over; the result is no longer HEIC, so this
      // cannot loop.
      _loadChunk(HEIC_DECODER)
        .then(() => window.HeicTo({ blob: file, type: "image/jpeg", quality: 0.92 }))
        .then((blob) => live() && handleImageFile(
          new File([blob], (file.name || "photo").replace(/\.hei[cf]$/i, "") + ".jpg", { type: "image/jpeg" }),
          meta, tok,
        ))
        .catch(failed);
    };
    img.onload = () => {
      if (!live()) return;
      // Re-encode through a canvas when the image is larger than the 2048px
      // texture (phone photos: those pixels can never be seen, yet every redraw
      // and the order upload would pay for them) or is a format the upload
      // endpoint does not store (only PNG and JPEG; WebP, HEIC, GIF are not).
      let finalImg = img;
      let finalData = e.target.result;
      const maxDim = Math.max(img.naturalWidth || 0, img.naturalHeight || 0);
      const stored = file.type === "image/png" || file.type === "image/jpeg";
      if (file.type !== "image/svg+xml" && (maxDim > TEX_SIZE || !stored)) {
        const k = Math.min(1, TEX_SIZE / maxDim);
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * k);
        c.height = Math.round(img.naturalHeight * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        finalData = c.toDataURL(file.type === "image/jpeg" || heic ? "image/jpeg" : "image/png", 0.92);
        finalImg = new Image();
        finalImg.src = finalData;
      }
      const finalType = finalData.slice(5, finalData.indexOf(";"));

      const apply = () => {
      if (!live()) return; // LOOM-312: cancelled, or a newer pick
      if (atl) atlUpEnd();
      if (_blankOnly) return; // picked while the product was loading
      const st = designState[designState.activeView];
      const sel = selectedElement();
      // "+ Логотип" adds a layer; the upload area swaps the selected layer's art.
      let el = (!_pendingLogoIsNew && sel && sel.type === "image") ? sel : null;
      let scalePct = 100;
      // LOOM-294: a phone step 2 upload opens Joylash. LOOM-357: a face's
      // first image lands in the middle of the print area (nx/ny are its
      // centre, as fractions of the print rect) at the large preset's size.
      const p3Open = _flow3() && currentStep === "design";
      if (!el) {
        // A 100% logo's long edge is 0.30 × TEX_SIZE against REF_RECT's width.
        const fullH = (TEX_SIZE * 0.30) / REF_RECT.h;
        // Shrink a freshly added logo to whatever room is left under the existing
        // layers, so it doesn't land on top of them at its default size.
        const free = Math.max(0, 0.94 - _stackTopNy(designState.activeView));
        if (st.elements.length && free < fullH) {
          scalePct = Math.max(25, Math.round(100 * (free / fullH)));
        } else if (!st.elements.length) {
          scalePct = firstImageScale(finalImg);
        }
        const ownH = fullH * (scalePct / 100);
        el = newImageElement({
          ny: st.elements.length ? _stackNy(designState.activeView, ownH) : 0.5,
        });
        st.elements.push(el);
        st.selId = el.id;
      }
      _pendingLogoIsNew = false;

      el.img = finalImg;
      el.name = (meta && meta.title) || file.name;
      el.scalePct = scalePct;
      el.key = null; // re-uploaded on the next order

      // Marketplace artwork carries its designer with it: `artworkId` is what
      // the checkout reads to credit the sale (see cart.ts artworkIdsIn), and
      // the markup is added to the garment's price.
      if (meta && meta.artworkId) {
        el.artworkId = meta.artworkId;
        el.artworkPrice = meta.markup || 0;
        el.artworkAuthor = meta.author || null;
        // The canvas copy is capped at TEX_SIZE, so the re-uploaded logo is a
        // 2048px derivative. Keep the designer's original R2 key alongside it:
        // the print shop should be able to pull the full-resolution file.
        el.artworkKey = meta.imageKey || null;
      } else {
        delete el.artworkId; delete el.artworkPrice;
        delete el.artworkAuthor; delete el.artworkKey;
      }

      // Store (possibly re-encoded) file data per ELEMENT for order submission
      uploadedFileData[el.id] = {
        base64: finalData,
        name: finalType === file.type ? file.name
          : file.name.replace(/\.[^.]*$/, "") + (finalType === "image/jpeg" ? ".jpg" : ".png"),
        type: finalType,
        size: file.size,
      };

      el._lowDpi = false; // new pixels: judge them afresh
      checkPrintDpi(el);
      syncPanelFromState();
      redrawActive();
      updateViewToggleMarkers();
      refreshPriceLabels();
      trackStep("cfg_design_add");
      p3NeedDesign(false);
      if (p3Open) setStep("order");
      }; // apply()

      if (finalImg === img) apply();
      else finalImg.onload = apply;
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

// ================================================================
// SECTION 14 — SUMMARY TAB
// ================================================================

function bindSummaryTab() {
  const btnOrder = document.getElementById("btn-place-order");

  // #btn-reset-design is bound once, with the other controls. The second
  // addEventListener here was a no-op (same listener, so the DOM dropped it)
  // and only made Reset look double-bound.
  if (btnOrder) btnOrder.addEventListener("click", buyNow);
}

/**
 * The still camera: every image of the 3D (saved PNG, cart mockups, Step 3
 * snapshot) is one frame rendered from the fitted Front or Back pose, with
 * both sides' current design and no selection handles, whatever angle or zoom
 * the customer left the 3D at — and even while the 2D editor is up, when the
 * render loop is idle. The customer's camera is put back exactly; the orbit
 * controls are not touched, so a drag still in its damping carries on.
 */
function _withStillCamera(view, read) {
  finishEntrance(); // full scale, facing front. Turntable cannot move mid-call.
  const prevHandles = _showHandles;
  const pos = camera.position.clone();
  const quat = camera.quaternion.clone();
  // Stills keep the desktop ratio: the 1.5 touch cap is for interactive
  // frames, not the cart mockups and PNG an order ships with.
  const liveRatio = renderer.getPixelRatio();
  const stillRatio = Math.min(window.devicePixelRatio || 1, 2);
  // LOOM-295 AC-4 (STD-11): with the phone shell (or LOOM-298's desktop
  // accordion) on, stills are framed on the flag-off stage, so the cart
  // mockups match the flag-off page exactly. LOOM-317: the Atelye shell's
  // full-screen stage too.
  const flagOffFit = (_flow3() || _atl()) && shirtObject && !document.body.classList.contains("kb-open")
    ? _p3FlagOffFit() : null;
  const pose = CAM_VIEWS[view === "back" ? "back" : "front"];
  _showHandles = false;
  try {
    if (stillRatio !== liveRatio) renderer.setPixelRatio(stillRatio);
    drawTexture("front");
    drawTexture("back");
    camera.position.set(pose.x, pose.y, pose.z);
    camera.lookAt(INITIAL_VIEW.target || controls.target);
    updateStudioRig();
    renderer.render(scene, camera);
    return read(renderer.domElement);
  } finally {
    if (stillRatio !== liveRatio) renderer.setPixelRatio(liveRatio);
    if (flagOffFit) flagOffFit();
    _showHandles = prevHandles;
    camera.position.copy(pos);
    camera.quaternion.copy(quat);
    redrawActive();
    updateStudioRig();
    renderer.render(scene, camera);
  }
}

/**
 * LOOM-295: fit the camera as the flag-off page would. The phone shell's
 * layout is CSS under html.cfg-phone3 (the desktop accordion's under
 * html.cfg-desk3), so drop the class for one synchronous
 * layout (no paint happens in between), size the renderer to that stage and
 * re-run the normal fit. Returns a function that puts the camera, controls
 * and renderer state back.
 */
function _p3FlagOffFit() {
  const root = document.documentElement;
  const box = document.getElementById("three-container");
  const v3 = (o) => (o ? o.clone() : o);
  const saved = {
    front: { ...CAM_VIEWS.front }, back: { ...CAM_VIEWS.back },
    initPos: v3(INITIAL_VIEW.position), initTarget: v3(INITIAL_VIEW.target),
    target: controls.target.clone(), minD: controls.minDistance, maxD: controls.maxDistance,
    near: camera.near, far: camera.far, aspect: camera.aspect,
    view: camera.view && camera.view.enabled ? { ...camera.view } : null,
    anim: { ...camAnim }, refit: _refitOnShow,
    size: renderer.getSize(new THREE.Vector2()),
    scale: shirtObject.scale.clone(),
  };
  const still = document.createElement("style");
  still.textContent = "*,*::before,*::after{transition:none!important}";
  document.head.appendChild(still);
  // LOOM-298: the desktop accordion's stage is CSS under html.cfg-desk3.
  const flagClasses = ["cfg-phone3", "cfg-desk3"].filter((c) => root.classList.contains(c));
  root.classList.remove(...flagClasses);
  // LOOM-317: the Atelye shell is html.cfg-atelye plus the 2D / 3D pill moved
  // off the stage, and the fit measures that pill (chipBand), so put both home.
  // PRD-218: the desktop Atelye layout (html.cfg-atelye-d) likewise.
  const atl = root.classList.contains("cfg-atelye") || root.classList.contains("cfg-atelye-d");
  const focused = document.activeElement; // moving a focused button blurs it
  if (atl) atlPlace(false);
  const w = box.clientWidth, h = box.clientHeight; // forces the flag-off layout
  if (w && h) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // finishEntrance() set the pivot's scale but not its matrixWorld: a model
    // loaded behind 2D would be measured at entrance scale (as onWindowResize does).
    scene.updateMatrixWorld(true);
    fitCameraToObject(shirtObject);
  }
  root.classList.add(...flagClasses);
  if (atl) {
    atlPlace(true);
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
  }
  void box.clientHeight; // back to the flag-on layout before transitions return
  still.remove();
  return () => {
    shirtObject.scale.copy(saved.scale);
    shirtObject.updateMatrixWorld(true);
    Object.assign(CAM_VIEWS.front, saved.front);
    Object.assign(CAM_VIEWS.back, saved.back);
    INITIAL_VIEW.position = saved.initPos;
    INITIAL_VIEW.target = saved.initTarget;
    controls.target.copy(saved.target);
    controls.minDistance = saved.minD;
    controls.maxDistance = saved.maxD;
    Object.assign(camAnim, saved.anim);
    _refitOnShow = saved.refit;
    renderer.setSize(saved.size.x, saved.size.y, false);
    camera.near = saved.near;
    camera.far = saved.far;
    camera.aspect = saved.aspect;
    if (saved.view) {
      const o = saved.view;
      camera.setViewOffset(o.fullWidth, o.fullHeight, o.offsetX, o.offsetY, o.width, o.height);
    } else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  };
}

function _snapshotURL(type, quality, view) {
  return _withStillCamera(view || designState.activeView, (c) => {
    if (type !== "image/jpeg") return c.toDataURL(type, quality);
    // The 3D has no background, and a JPEG turns "no background" into black.
    const flat = document.createElement("canvas");
    flat.width = c.width;
    flat.height = c.height;
    const ctx = flat.getContext("2d");
    ctx.fillStyle = MOCKUP_GROUND;
    ctx.fillRect(0, 0, flat.width, flat.height);
    // The flat mockup's soft shadow: a white garment stays visible in the cart.
    ctx.shadowColor = "rgba(19, 19, 17, 0.22)";
    ctx.shadowBlur = c.height * 0.06;
    ctx.shadowOffsetX = c.height * 0.014;
    ctx.shadowOffsetY = c.height * 0.02;
    ctx.drawImage(c, 0, 0);
    return flat.toDataURL(type, quality);
  });
}

function updateSummaryTab() {
  // A picture of what they are about to buy. The 3D is the better likeness,
  // but it only exists once the preview has been opened — and most people
  // reach step 3 without ever opening it, which left a black square sitting
  // where the product should be. The flat editor is always drawn, so it is
  // the fallback.
  const snap = document.getElementById("summary-snapshot");
  const drawSnap = (src) => {
    if (!snap || !src || !src.width || !src.height) return;
    const ctx = snap.getContext("2d");
    ctx.clearRect(0, 0, snap.width, snap.height);
    const side = Math.min(src.width, src.height);
    ctx.drawImage(
      src,
      (src.width - side) / 2, (src.height - side) / 2, side, side,
      0, 0, snap.width, snap.height,
    );
  };
  // A fresh still frame, not the 3D canvas as last drawn: with the 2D editor
  // up the render loop is idle, so that canvas predates the latest edits.
  if (snap && renderer && camera && controls && scene && shirtObject) {
    _withStillCamera(designState.activeView, drawSnap);
  } else {
    drawSnap(document.getElementById("flat-canvas"));
  }

  // Update text summary
  const setEl = (id, txt) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };

  setEl("sum-color", getColorName(designState.shirtColor));
  setEl("sum-size", selectedSize);

  // Summarise BOTH sides — a back-only design used to show as an empty summary.
  const texts = [], logos = [];
  ["front", "back"].forEach((v) => {
    const label = v === "front" ? CT("cfg.viewFront", "Перед") : CT("cfg.viewBack", "Зад");
    elementsOf(v).forEach((el) => {
      if (el.type === "text" && el.content && !el.placeholder) texts.push(`${label}: ${el.content}`);
      if (el.type === "image" && el.img) logos.push(`${label}: ${el.name || "logo"}`);
    });
  });
  const fonts = [...new Set(
    ["front", "back"].flatMap((v) => elementsOf(v).filter((e) => e.type === "text" && e.content && !e.placeholder).map((e) => e.font)),
  )];
  setEl("sum-text", texts.join(" · ") || "—");
  setEl("sum-font", fonts.join(", ") || "—");
  setEl("sum-image", logos.join(" · ") || CT("cfg.notUploaded", "Не загружено"));
}

function resetDesign() {
  markUndo("reset");
  designState.shirtColor = DEFAULT_SHIRT_COLOR;
  selectedSize = null;

  ["front", "back"].forEach((v) => {
    designState[v].elements = [];
    designState[v].selId = null;
  });

  Object.keys(uploadedFileData).forEach((k) => delete uploadedFileData[k]);

  // Reset UI controls to defaults
  const ids = ["text-content-input", "custom-color-hex"];
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });

  const cp = document.getElementById("custom-color-picker");
  if (cp) cp.value = DEFAULT_SHIRT_COLOR;
  const fi = document.getElementById("logo-file-input");
  if (fi) fi.value = "";

  ["btn-bold", "btn-italic"].forEach((id) => {
    const b = document.getElementById(id);
    if (!b) return;
    b.classList.remove("active");
    b.setAttribute("aria-pressed", "false");
  });

  syncPickers(); // default colour checked, no size

  syncPanelFromState();
  drawTexture("front");
  drawTexture("back");
  applyActiveTexture();
  renderFlatEditor();
  updateViewToggleMarkers();
  refreshPriceLabels();
  showUndoToast(CT("cfg.wasReset", "Дизайн сброшен"));
}

// ================================================================
// SECTION 15 — SAVE DESIGN (screenshot download)
// ================================================================

function bindSaveDesign() {
  const btn = document.getElementById("btn-save-design");
  if (!btn) return;

  btn.addEventListener("click", () => {
    // aria-disabled keeps the chip focusable, so the hint is said here too
    // (touch has no title tooltip).
    if (!_preview3DReady) {
      showToast(CT("cfg.exportPngNeeds3d", "Откройте 3D-превью, чтобы сохранить PNG"), "warning");
      return;
    }
    const url = _snapshotURL("image/png");
    const a = document.createElement("a");
    a.href = url;
    a.download = "loom-design.png";
    a.click();
    showToast(CT("cfg.savedToast", "Дизайн сохранён!"), "success");
  });
}

/** The 3D is on screen: Save becomes a plain button with its normal title. */
function enableSaveDesign() {
  const btn = document.getElementById("btn-save-design");
  if (!btn) return;
  btn.removeAttribute("aria-disabled");
  btn.setAttribute("data-i18n-attr", "aria-label:cfg.save;title:cfg.savePng");
  btn.title = CT("cfg.savePng", "Сохранить дизайн как PNG");
}

// ================================================================
// SECTION 16 — ORDER HELPERS
// ================================================================

// Map hex → display name for the order summary.
function getColorName(hex) {
  const def = shirtColorDef(hex);
  if (def) return colorLabel(def);
  return COLOR_NAMES[hex] || hex; // custom picker colours keep their stored name
}

// Export the textured garment as a binary glTF (.glb) data URL — the EXACT model
// the customer designed (baked textures), for the admin's interactive 3D review +
// download. Exports the garment's pivot (no lights/camera): the garment alone
// would lose the pivot's offset. Best-effort: resolves null on any failure so it
// never blocks an order.
async function captureGLB() {
  return new Promise((resolve) => {
    if (!shirtObject || typeof THREE.GLTFExporter === "undefined") { resolve(null); return; }
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      finishEntrance();
      drawTexture("front");
      drawTexture("back");
      const exporter = new THREE.GLTFExporter();
      // Safety net — never hang the order flow if serialization stalls.
      setTimeout(() => finish(null), 20000);
      exporter.parse(
        _float32Copy(_pivot || shirtObject),
        (glb) => finish(new Blob([glb], { type: "model/gltf-binary" })),
        { binary: true, embedImages: true },
      );
    } catch (e) { finish(null); }
  });
}

// The bundled GLTFExporter writes only Float32/Uint32/Uint16/Uint8 arrays and
// the quantized shirt is Int16/Int8, so captureGLB exports a clone whose
// geometry is plain Float32 (de-normalized). Its textures are RGB copies, which
// the exporter writes as JPEG, not PNG (about 2.4 MB less to upload; every map
// is opaque). The live meshes, geometry, materials and textures are never touched.
function _float32Copy(root) {
  const copy = root.clone();
  const made = new Map(); // live geometry/material/texture -> its copy (shared ones stay shared)
  const GET = ["getX", "getY", "getZ", "getW"];
  const rgb = (t) => {
    if (!made.has(t)) {
      const c = t.clone();
      if (!(t.image && t.image.data)) c.format = THREE.RGBFormat; // raw data stays as is
      made.set(t, c);
    }
    return made.get(t);
  };
  const jpegMaps = (mat) => {
    if (!made.has(mat)) {
      const c = mat.clone();
      for (const k in c) if (c[k] && c[k].isTexture) c[k] = rgb(c[k]);
      made.set(mat, c);
    }
    return made.get(mat);
  };
  copy.traverse((m) => {
    if (!m.isMesh || !m.geometry) return;
    if (m.material) m.material = Array.isArray(m.material) ? m.material.map(jpegMaps) : jpegMaps(m.material);
    const src = m.geometry;
    if (!made.has(src)) {
      const geo = new THREE.BufferGeometry();
      if (src.index) geo.setIndex(src.index);
      for (const name in src.attributes) {
        const a = src.attributes[name];
        const q = a.normalized ? 1 / (QUANT_NORM[a.array.constructor.name] || 1) : 1;
        const n = a.itemSize, out = new Float32Array(a.count * n);
        for (let i = 0; i < a.count; i++) {
          for (let k = 0; k < n; k++) out[i * n + k] = a[GET[k]](i) * q;
        }
        geo.setAttribute(name, new THREE.BufferAttribute(out, n));
      }
      if (geo.attributes.normal) geo.normalizeNormals();
      src.groups.forEach((g) => geo.addGroup(g.start, g.count, g.materialIndex));
      made.set(src, geo);
    }
    m.geometry = made.get(src);
  });
  return copy;
}

// ================================================================
// SECTION 17 — TOAST NOTIFICATION
// ================================================================

function showToast(message, type = "success") {
  if (window.LOOM_TOAST) return window.LOOM_TOAST(message, type); // LOOM-373: the shared stack (assets/toast.js)
  if (_atl()) return atlToast(message, type); // LOOM-312: the Atelye toast
  const existing = document.getElementById("loom-toast");
  if (existing) existing.remove();

  const toast = document.createElement("div");
  toast.id = "loom-toast";
  const bg = type === "success" ? "var(--ok)" : type === "warning" ? "var(--warn)" : "var(--danger)";
  // --warn is dark amber in light mode and yellow in dark mode: --paper-3 reads on both.
  const fg = type === "warning" ? "var(--paper-3)" : "var(--toast-ink)";

  toast.style.cssText = `
    position:fixed; bottom:calc(24px + env(safe-area-inset-bottom)); left:50%;
    transform:translateX(-50%) translateY(20px);
    width:max-content; max-width:calc(100vw - 32px); text-align:center;
    background:${bg}; color:${fg}; padding:14px 24px; border-radius:12px;
    font-family:var(--font-body); font-size:.95rem; font-weight:500;
    box-shadow:var(--menu-shadow); display:flex; align-items:center; gap:10px;
    z-index:10001; opacity:0; transition:opacity .3s ease,transform .3s ease;
    pointer-events:none;
  `;
  const text = document.createElement("span");
  text.textContent = message;
  toast.appendChild(text);
  // In full screen only the stage is drawn, so the toast goes inside it.
  (document.fullscreenElement || document.body).appendChild(toast);

  requestAnimationFrame(() => {
    toast.style.opacity = "1";
    toast.style.transform = "translateX(-50%) translateY(0)";
  });

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateX(-50%) translateY(20px)";
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// ================================================================
// SECTION 18 — MOBILE NAVIGATION
// ================================================================

function bindMobileNav() {
  if (typeof lucide !== "undefined") lucide.createIcons();

  const toggle = document.getElementById("menuToggle");
  const closeBtn = document.getElementById("menuClose");
  const menu = document.getElementById("mobileMenu");
  const backdrop = document.getElementById("mobileBackdrop");

  if (!toggle || !menu) return;

  const open = () => {
    menu.classList.add("active");
    backdrop.classList.add("active");
    document.body.classList.add("menu-open");
    toggle.setAttribute("aria-expanded", "true");
    menu.setAttribute("aria-hidden", "false");
    const first = menu.querySelector(".mobile-menu-link");
    if (first) first.focus();
  };

  const close = () => {
    menu.classList.remove("active");
    backdrop.classList.remove("active");
    document.body.classList.remove("menu-open");
    toggle.setAttribute("aria-expanded", "false");
    menu.setAttribute("aria-hidden", "true");
    toggle.focus();
  };

  toggle.addEventListener("click", open);
  if (closeBtn) closeBtn.addEventListener("click", close);
  if (backdrop) backdrop.addEventListener("click", close);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.classList.contains("active")) close();
  });

  menu
    .querySelectorAll(".mobile-menu-link")
    .forEach((l) => l.addEventListener("click", close));

  window.addEventListener("resize", () => {
    if (window.innerWidth >= 768 && menu.classList.contains("active")) close();
  });
}
