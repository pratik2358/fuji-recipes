// Approximate previews of a recipe on a photo, computed in the browser.
//
// The film looks are 33³ colour tables fitted to Fujifilm's own JPEGs (from the FilmCam
// project, tools/fit-camera-looks.py). White balance, tone curve, Color Chrome and Color use
// FilmCam's adjust.js pipeline. On top of that: B&W filters and toning, dynamic range, the
// recipe's typical exposure compensation, and grain. Sharpness and clarity aren't simulated.
// It's a preview, not the camera: the real JPEG will differ.

import { filmById, normalizeRecipe, typicalExposure, renderKey } from './fuji.js';
export { typicalExposure };

export const SAMPLES = [
  { id: 'beach', label: 'Beach' },
  { id: 'golden', label: 'Golden hour' },
  { id: 'park', label: 'Park' },
  { id: 'car', label: 'Classic car' },
  { id: 'street', label: 'Street' },
  { id: 'garden', label: 'Garden' },
  { id: 'night', label: 'Night' },
  { id: 'alley', label: 'Alley' },
  { id: 'boats', label: 'Boats' },
];

const N = 33;

// ---- colour maths (from FilmCam web/adjust.js) ------------------------------

const toLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

function blackbody(t) {
  t = Math.min(25000, Math.max(1667, t));
  const x = t <= 4000
    ? -0.2661239e9 / t ** 3 - 0.2343589e6 / t ** 2 + 0.8776956e3 / t + 0.179910
    : -3.0258469e9 / t ** 3 + 2.1070379e6 / t ** 2 + 0.2226347e3 / t + 0.240390;
  const y = t <= 2222 ? -1.1063814 * x ** 3 - 1.34811020 * x ** 2 + 2.18555832 * x - 0.20219683
    : t <= 4000 ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
    : 3.0817580 * x ** 3 - 5.87338670 * x ** 2 + 3.75112997 * x - 0.37001483;
  const X = x / y, Z = (1 - x - y) / y;
  return [3.2406 * X - 1.5372 - 0.4986 * Z, -0.9689 * X + 1.8758 + 0.0415 * Z, 0.0557 * X - 0.2040 + 1.0570 * Z];
}

// The sample photos were shot on auto white balance, so a WB mode is modelled as the
// colour temperature it assumes, against ~5500 K light. (Lower K = cooler picture.)
const WB_KELVIN = {
  'auto': 5500, 'auto-white': 5300, 'auto-ambience': 5900, 'daylight': 5300, 'shade': 7000,
  'fluorescent-1': 6200, 'fluorescent-2': 4000, 'fluorescent-3': 4500, 'incandescent': 3100, 'underwater': 7500,
};

// Fluorescent presets also correct the green of tube lights, which adds magenta to daylight.
const WB_GREEN = { 'fluorescent-1': 0.92, 'fluorescent-2': 0.92, 'fluorescent-3': 0.92 };

function wbGains(kelvin, red, blue, green = 1) {
  let g = [1, 1, 1];
  if (kelvin !== 5500) {
    const ref = blackbody(5500), w = blackbody(kelvin);
    g = [ref[0] / w[0], ref[1] / w[1], ref[2] / w[2]];
  }
  g[1] *= green;
  g[0] *= Math.exp(0.03 * red);
  g[2] *= Math.exp(0.03 * blue);
  const y = 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2];
  return [g[0] / y, g[1] / y, g[2] / y];
}

function tone(c, highlight, shadow) {
  if (!highlight && !shadow) return c;
  const y = luma(c);
  let d = 0;
  if (y > 0.5 && y < 1) d += 0.025 * highlight * Math.sin(2 * Math.PI * (y - 0.5)) ** 2;
  if (y > 0 && y < 0.5) d -= 0.025 * shadow * Math.sin(2 * Math.PI * y) ** 2;
  return [c[0] + d, c[1] + d, c[2] + d];
}

const CHROME = [0, 0.08, 0.15], CHROME_BLUE = [0, 0.10, 0.18];
function chrome(c, ch, chBlue) {
  if (!ch && !chBlue) return c;
  const [r, g, b] = c;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx <= 0) return c;
  const sat = (mx - mn) / mx;
  let k = 1;
  if (ch) k -= CHROME[ch] * smoothstep(0.25, 0.85, sat) * smoothstep(0.1, 0.6, mx);
  let boost = 0;
  if (chBlue && mx > mn) {
    const d = mx - mn;
    let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    const w = (1 - smoothstep(25, 60, Math.abs(h - 215))) * smoothstep(0.15, 0.6, sat);
    k -= CHROME_BLUE[chBlue] * w;
    boost = 0.5 * CHROME_BLUE[chBlue] * w;
  }
  let o = [r * k, g * k, b * k];
  if (boost) { const y = luma(o); o = o.map((v) => y + (v - y) * (1 + boost)); }
  return o;
}

function saturation(c, color) {
  if (!color) return c;
  const y = luma(c), k = 1 + 0.075 * color;
  return [y + (c[0] - y) * k, y + (c[1] - y) * k, y + (c[2] - y) * k];
}

// ---- film tables --------------------------------------------------------------

// Which table renders each film simulation. Monochrome, Sepia and the filter variants use the
// Acros table, fed a grey made with the filter's channel weights.
const TABLE = {
  provia: 'provia', velvia: 'velvia', astia: 'astia', 'pro-neg-hi': 'pro-neg-hi', 'pro-neg-std': 'pro-neg-std',
  'classic-chrome': 'classic-chrome', 'classic-neg': 'classic-neg', 'nostalgic-neg': 'nostalgic-neg',
  'reala-ace': 'reala-ace', eterna: 'eterna', 'eterna-bleach': 'eterna-bleach',
};
const MONO_WEIGHTS = {
  '': null, 'ye': [0.42, 0.53, 0.05], 'r': [0.72, 0.24, 0.04], 'g': [0.22, 0.68, 0.10],
};

const tables = new Map();
function loadTable(name) {
  if (!tables.has(name)) {
    tables.set(name, fetch(new URL(`../luts/${name}.bin`, import.meta.url))
      .then(r => { if (!r.ok) throw new Error(`LUT ${name}`); return r.arrayBuffer(); })
      .then(b => new Uint8Array(b)));
  }
  return tables.get(name);
}

function sample3d(data, r, g, b, out, scale = 1 / 255) {
  const n = N - 1;
  const x = clamp01(r) * n, y = clamp01(g) * n, z = clamp01(b) * n;
  const x0 = x | 0, y0 = y | 0, z0 = z | 0;
  const x1 = x0 < n ? x0 + 1 : n, y1 = y0 < n ? y0 + 1 : n, z1 = z0 < n ? z0 + 1 : n;
  const tx = x - x0, ty = y - y0, tz = z - z0;
  const i000 = ((z0 * N + y0) * N + x0) * 3, i100 = ((z0 * N + y0) * N + x1) * 3;
  const i010 = ((z0 * N + y1) * N + x0) * 3, i110 = ((z0 * N + y1) * N + x1) * 3;
  const i001 = ((z1 * N + y0) * N + x0) * 3, i101 = ((z1 * N + y0) * N + x1) * 3;
  const i011 = ((z1 * N + y1) * N + x0) * 3, i111 = ((z1 * N + y1) * N + x1) * 3;
  for (let c = 0; c < 3; c++) {
    const c00 = data[i000 + c] + (data[i100 + c] - data[i000 + c]) * tx;
    const c10 = data[i010 + c] + (data[i110 + c] - data[i010 + c]) * tx;
    const c01 = data[i001 + c] + (data[i101 + c] - data[i001 + c]) * tx;
    const c11 = data[i011 + c] + (data[i111 + c] - data[i011 + c]) * tx;
    const c0 = c00 + (c10 - c00) * ty, c1 = c01 + (c11 - c01) * ty;
    out[c] = (c0 + (c1 - c0) * tz) * scale;
  }
  return out;
}


/**
 * Bake the colour part of a recipe into one 33³ table (Float32, 0..1).
 * Order follows the camera: exposure → white balance → film → tone (with DR) → Color Chrome → Color → toning.
 */
async function bake(recipe) {
  const r = normalizeRecipe(recipe);
  const film = filmById[r.film];
  const mono = !!film.mono;
  const tableName = mono ? 'acros' : TABLE[r.film] ?? 'provia';
  const look = await loadTable(tableName);
  const weights = mono ? (MONO_WEIGHTS[(r.film.match(/-(ye|r|g)$/) || [, ''])[1]] ?? null) : null;
  const sepia = r.film === 'sepia';

  const kelvin = r.wb === 'kelvin' ? r.kelvin : WB_KELVIN[r.wb] ?? 5500;
  const gains = wbGains(kelvin, r.wbRed, r.wbBlue, WB_GREEN[r.wb] ?? 1);
  const ev = 2 ** (0.8 * typicalExposure(r.exposure));
  // DR200/400 hold highlights back; show that as extra highlight roll-off.
  const highlight = r.highlight - (r.dr === '400' ? 1 : r.dr === '200' ? 0.5 : 0);
  const ch = { off: 0, weak: 1, strong: 2 };

  const out = new Float32Array(N * N * N * 3);
  const s = 1 / (N - 1);
  const tmp = [0, 0, 0];
  let i = 0;
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let rr = 0; rr < N; rr++) {
    let c = [rr * s, g * s, b * s];
    c = c.map((v, k) => clamp01(toSrgb(clamp01(toLin(v) * gains[k] * ev))));
    if (weights) { const y = c[0] * weights[0] + c[1] * weights[1] + c[2] * weights[2]; c = [y, y, y]; }
    c = [...sample3d(look, c[0], c[1], c[2], tmp)];
    c = tone(c, highlight, r.shadow);
    if (!mono) c = saturation(chrome(c, ch[r.colorChrome], ch[r.colorChromeBlue]), r.color);
    if (mono) {
      const y = luma(c);
      const wc = sepia ? 5 : r.monoWC, mg = sepia ? 1 : r.monoMG;
      const k = 0.014 * Math.sin(Math.PI * clamp01(y)); // toning shows most in the midtones
      c = [y + k * (wc + mg), y + k * (-mg * 1.2), y + k * (-wc + mg)];
    }
    out[i++] = clamp01(c[0]); out[i++] = clamp01(c[1]); out[i++] = clamp01(c[2]);
  }
  return out;
}

const baked = new Map();
function bakeCached(recipe) {
  const key = JSON.stringify(normalizeRecipe(recipe));
  if (!baked.has(key)) {
    baked.set(key, bake(recipe));
    if (baked.size > 80) baked.delete(baked.keys().next().value);
  }
  return baked.get(key);
}

// ---- images ---------------------------------------------------------------------

const images = new Map();
export function loadImage(src) {
  if (!images.has(src)) {
    images.set(src, new Promise((ok, fail) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => ok(img);
      img.onerror = () => fail(new Error(`image ${src}`));
      img.src = src;
    }));
  }
  return images.get(src);
}

export const sampleUrl = (id, small) => new URL(`../samples/${id}${small ? '-s' : ''}.jpg`, import.meta.url).href;

// Grain: luminance noise; "large" uses 2-pixel cells. Scaled to the preview's size so it
// reads about as it would on a full-size photo viewed at the same width.
const GRAIN = { off: 0, 'weak-small': 0.035, 'strong-small': 0.06, 'weak-large': 0.045, 'strong-large': 0.075 };

function rand(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * Render `recipe` onto an image into a canvas.
 * @param source  HTMLImageElement / ImageBitmap / canvas
 * @param width   output width in pixels (height follows the aspect ratio)
 */
export async function renderToCanvas(recipe, source, width, canvas = document.createElement('canvas')) {
  const lut = await bakeCached(recipe);
  const w = Math.min(width, source.naturalWidth || source.width);
  const h = Math.round(w * (source.naturalHeight || source.height) / (source.naturalWidth || source.width));
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const out = [0, 0, 0];
  const r = normalizeRecipe(recipe);
  const amp = GRAIN[r.grain] * 255 * Math.min(1, Math.sqrt(w / 1600) + 0.25);
  const large = r.grain.endsWith('large');
  const rnd = rand(1234);
  let row = large ? new Float32Array(Math.ceil(w / 2) + 1) : null;

  for (let y = 0; y < h; y++) {
    if (large && (y & 1) === 0) for (let i = 0; i < row.length; i++) row[i] = (rnd() + rnd() - 1) * amp;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      // Float table: sample3d's scale 1 keeps it 0..1, ×255 below.
      sample3d(lut, d[p] / 255, d[p + 1] / 255, d[p + 2] / 255, out, 1);
      let n = 0;
      if (amp) {
        // Grain is strongest in the midtones, like film.
        const yv = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2];
        n = (large ? row[x >> 1] : (rnd() + rnd() - 1) * amp) * (0.35 + 2.6 * yv * (1 - yv));
      }
      d[p] = out[0] * 255 + n; d[p + 1] = out[1] * 255 + n; d[p + 2] = out[2] * 255 + n;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Render to an object URL (JPEG), cached per recipe + photo + size. */
const rendered = new Map();
export function renderUrl(recipe, src, width) {
  const key = `${JSON.stringify(normalizeRecipe(recipe))}|${src}|${width}`;
  if (!rendered.has(key)) {
    rendered.set(key, (async () => {
      const img = await loadImage(src);
      const canvas = await renderToCanvas(recipe, img, width);
      const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.86));
      return URL.createObjectURL(blob);
    })());
    if (rendered.size > 400) {
      const [k, v] = rendered.entries().next().value;
      rendered.delete(k);
      v.then(u => URL.revokeObjectURL(u)).catch(() => {});
    }
  }
  return rendered.get(key);
}

/** The photo a recipe's preview uses by default. */
export function defaultSample(recipe) {
  if (recipe.sample && SAMPLES.some(s => s.id === recipe.sample)) return recipe.sample;
  const t = recipe.tags || [];
  if (filmById[recipe.film]?.mono) return 'alley';
  if (t.includes('night')) return 'night';
  if (t.includes('portrait')) return 'garden';
  if (t.includes('vintage')) return 'street';
  if (t.includes('indoor')) return 'car';
  const day = ['golden', 'park', 'car', 'street'];
  let h = 0;
  for (const ch of String(recipe.id || recipe.name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return day[h % day.length];
}

// ---- previews rendered by a real camera -------------------------------------------
//
// samples/cam/manifest.json lists RAW files a camera rendered with each published recipe
// (made with render.html). A recipe uses them when its settings still match the render.

let cam = null;

export async function loadCameraPreviews() {
  try {
    const r = await fetch(new URL('../samples/cam/manifest.json', import.meta.url), { cache: 'no-cache' });
    if (r.ok) cam = await r.json();
  } catch { /* none: every preview is simulated */ }
  return cam;
}

export const camUrl = (scene, file, small) =>
  new URL(`../samples/cam/${scene}/${file}${small ? '-s' : ''}.jpg`, import.meta.url).href;

/**
 * The camera renders for a recipe: { file, camera, notes: {scene: [string]}, scenes: [{id, label, dr}] }, or null.
 * Matched on settings, so a copy of a recipe finds them too and an edited one doesn't.
 */
export function cameraPreview(recipe) {
  if (!cam) return null;
  const key = renderKey(recipe);
  let file = recipe.id && cam.renders[recipe.id]?.key === key ? recipe.id : null;
  file ??= Object.keys(cam.renders).find(id => cam.renders[id].key === key) ?? null;
  if (!file) return null;
  const entry = cam.renders[file];
  const scenes = entry.scenes.map(id => cam.scenes.find(s => s.id === id)).filter(Boolean);
  if (!scenes.length) return null;
  const notes = Array.isArray(entry.notes) ? {} : entry.notes || {};
  return { file, camera: cam.camera, notes, scenes };
}

// Which camera scene a recipe shows first.
export function defaultCamScene(recipe, scenes) {
  const ids = scenes.map(s => s.id);
  const t = recipe.tags || [];
  const want = filmById[recipe.film]?.mono ? ['shophouse', 'skyline']
    : t.includes('indoor') ? ['hall']
    : t.includes('night') ? ['hotel', 'hall']
    : t.includes('vintage') ? ['market'] : [];
  for (const w of want) if (ids.includes(w)) return w;
  const day = ids.filter(id => id !== 'hall' && id !== 'hotel');
  const pool = day.length ? day : ids;
  let h = 0;
  for (const ch of String(recipe.id || recipe.name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pool[h % pool.length];
}
