// Fujifilm custom-setting (C1–C7) encoding.
//
// Each custom slot is a group of PTP device properties: 0xD18C selects the slot,
// 0xD18D holds its name and 0xD18E–0xD1A5 hold its settings. Property codes and
// value encodings come from FilmKit (github.com/eggricesoy/filmkit, MIT), which
// worked them out from USB captures of Fujifilm X RAW STUDIO. See NOTICE.md.
//
// This module is pure (no browser APIs) so it can be tested under node.

export const PROP = {
  SLOT: 0xD18C,
  NAME: 0xD18D,
  IMAGE_SIZE: 0xD18E,
  IMAGE_QUALITY: 0xD18F,
  DYNAMIC_RANGE: 0xD190,
  UNKNOWN_D191: 0xD191,
  FILM: 0xD192,
  MONO_WC: 0xD193,
  MONO_MG: 0xD194,
  GRAIN: 0xD195,
  COLOR_CHROME: 0xD196,
  COLOR_CHROME_BLUE: 0xD197,
  SMOOTH_SKIN: 0xD198,
  WB: 0xD199,
  WB_RED: 0xD19A,
  WB_BLUE: 0xD19B,
  WB_KELVIN: 0xD19C,
  HIGHLIGHT: 0xD19D,
  SHADOW: 0xD19E,
  COLOR: 0xD19F,
  SHARPNESS: 0xD1A0,
  NR: 0xD1A1,
  CLARITY: 0xD1A2,
  LONG_EXP_NR: 0xD1A3,
  COLOR_SPACE: 0xD1A4,
  UNKNOWN_D1A5: 0xD1A5,
};

export const PROP_LABEL = {
  [PROP.IMAGE_SIZE]: 'Image size',
  [PROP.IMAGE_QUALITY]: 'Image quality',
  [PROP.DYNAMIC_RANGE]: 'Dynamic range',
  [PROP.UNKNOWN_D191]: 'D191',
  [PROP.FILM]: 'Film simulation',
  [PROP.MONO_WC]: 'Monochromatic color (warm/cool)',
  [PROP.MONO_MG]: 'Monochromatic color (magenta/green)',
  [PROP.GRAIN]: 'Grain effect',
  [PROP.COLOR_CHROME]: 'Color chrome effect',
  [PROP.COLOR_CHROME_BLUE]: 'Color chrome FX blue',
  [PROP.SMOOTH_SKIN]: 'Smooth skin',
  [PROP.WB]: 'White balance',
  [PROP.WB_RED]: 'WB shift red',
  [PROP.WB_BLUE]: 'WB shift blue',
  [PROP.WB_KELVIN]: 'Color temperature',
  [PROP.HIGHLIGHT]: 'Highlight',
  [PROP.SHADOW]: 'Shadow',
  [PROP.COLOR]: 'Color',
  [PROP.SHARPNESS]: 'Sharpness',
  [PROP.NR]: 'High ISO NR',
  [PROP.CLARITY]: 'Clarity',
  [PROP.LONG_EXP_NR]: 'Long exposure NR',
  [PROP.COLOR_SPACE]: 'Color space',
  [PROP.UNKNOWN_D1A5]: 'D1A5',
};

// Every setting property of a slot, in the order they are read.
export const SLOT_PROPS = [];
for (let p = 0xD18E; p <= 0xD1A5; p++) SLOT_PROPS.push(p);

// Properties the app does not edit: written back with the slot's own value so the
// write sequence matches the one proven on hardware.
const PASSTHROUGH = [PROP.IMAGE_SIZE, PROP.IMAGE_QUALITY, PROP.UNKNOWN_D191,
  PROP.LONG_EXP_NR, PROP.COLOR_SPACE, PROP.UNKNOWN_D1A5];

// Values to use for pass-through properties when the slot could not be read.
const PASSTHROUGH_DEFAULTS = {
  [PROP.IMAGE_SIZE]: 7, [PROP.IMAGE_QUALITY]: 4, [PROP.UNKNOWN_D191]: 0,
  [PROP.LONG_EXP_NR]: 1, [PROP.COLOR_SPACE]: 1, [PROP.UNKNOWN_D1A5]: 7,
};

export const FILMS = [
  { id: 'provia', code: 0x01, label: 'Provia / Standard' },
  { id: 'velvia', code: 0x02, label: 'Velvia / Vivid' },
  { id: 'astia', code: 0x03, label: 'Astia / Soft' },
  { id: 'pro-neg-hi', code: 0x04, label: 'PRO Neg. Hi' },
  { id: 'pro-neg-std', code: 0x05, label: 'PRO Neg. Std' },
  { id: 'monochrome', code: 0x06, label: 'Monochrome', mono: true },
  { id: 'monochrome-ye', code: 0x07, label: 'Monochrome + Ye', mono: true },
  { id: 'monochrome-r', code: 0x08, label: 'Monochrome + R', mono: true },
  { id: 'monochrome-g', code: 0x09, label: 'Monochrome + G', mono: true },
  { id: 'sepia', code: 0x0A, label: 'Sepia', mono: true },
  { id: 'classic-chrome', code: 0x0B, label: 'Classic Chrome' },
  { id: 'acros', code: 0x0C, label: 'Acros', mono: true },
  { id: 'acros-ye', code: 0x0D, label: 'Acros + Ye', mono: true },
  { id: 'acros-r', code: 0x0E, label: 'Acros + R', mono: true },
  { id: 'acros-g', code: 0x0F, label: 'Acros + G', mono: true },
  { id: 'eterna', code: 0x10, label: 'Eterna / Cinema' },
  { id: 'classic-neg', code: 0x11, label: 'Classic Neg.' },
  { id: 'eterna-bleach', code: 0x12, label: 'Eterna Bleach Bypass' },
  { id: 'nostalgic-neg', code: 0x13, label: 'Nostalgic Neg.' },
  { id: 'reala-ace', code: 0x14, label: 'Reala Ace' },
];
export const filmById = Object.fromEntries(FILMS.map(f => [f.id, f]));
const filmByCode = Object.fromEntries(FILMS.map(f => [f.code, f]));

export const GRAINS = [
  { id: 'off', code: 1, label: 'Off' },
  { id: 'weak-small', code: 2, label: 'Weak, Small' },
  { id: 'strong-small', code: 3, label: 'Strong, Small' },
  { id: 'weak-large', code: 4, label: 'Weak, Large' },
  { id: 'strong-large', code: 5, label: 'Strong, Large' },
];
const grainByCode = Object.fromEntries(GRAINS.map(g => [g.code, g]));

export const EFFECTS = [
  { id: 'off', code: 1, label: 'Off' },
  { id: 'weak', code: 2, label: 'Weak' },
  { id: 'strong', code: 3, label: 'Strong' },
];
const effectByCode = Object.fromEntries(EFFECTS.map(e => [e.code, e]));

// code: null = the camera code is not known, so this mode can't be written.
export const WB_MODES = [
  { id: 'auto', code: 0x0002, label: 'Auto' },
  { id: 'auto-white', code: null, label: 'Auto (White Priority)' },
  { id: 'auto-ambience', code: 0x8021, label: 'Auto (Ambience Priority)' },
  { id: 'kelvin', code: 0x8007, label: 'Color temperature (K)' },
  { id: 'daylight', code: 0x0004, label: 'Daylight' },
  { id: 'shade', code: 0x8006, label: 'Shade' },
  { id: 'fluorescent-1', code: 0x8001, label: 'Fluorescent 1' },
  { id: 'fluorescent-2', code: 0x8002, label: 'Fluorescent 2' },
  { id: 'fluorescent-3', code: 0x8003, label: 'Fluorescent 3' },
  { id: 'incandescent', code: 0x0006, label: 'Incandescent' },
  { id: 'underwater', code: 0x0008, label: 'Underwater' },
];
export const wbById = Object.fromEntries(WB_MODES.map(w => [w.id, w]));
const wbByCode = Object.fromEntries(WB_MODES.filter(w => w.code !== null).map(w => [w.code, w]));

export const DYNAMIC_RANGES = [
  { id: 'auto', code: null, label: 'DR Auto' },
  { id: '100', code: 100, label: 'DR100' },
  { id: '200', code: 200, label: 'DR200' },
  { id: '400', code: 400, label: 'DR400' },
];
const drById = Object.fromEntries(DYNAMIC_RANGES.map(d => [d.id, d]));

// High ISO NR uses a non-linear code per step.
const NR_ENCODE = { '-4': 0x8000, '-3': 0x7000, '-2': 0x4000, '-1': 0x3000,
  '0': 0x2000, '1': 0x1000, '2': 0x0000, '3': 0x6000, '4': 0x5000 };
const NR_DECODE = Object.fromEntries(Object.entries(NR_ENCODE).map(([k, v]) => [v, Number(k)]));

// Ranges for the numeric settings: [min, max, step].
export const RANGES = {
  highlight: [-2, 4, 0.5],
  shadow: [-2, 4, 0.5],
  color: [-4, 4, 1],
  sharpness: [-4, 4, 1],
  nr: [-4, 4, 1],
  clarity: [-5, 5, 1],
  wbRed: [-9, 9, 1],
  wbBlue: [-9, 9, 1],
  monoWC: [-9, 9, 1],
  monoMG: [-9, 9, 1],
  kelvin: [2500, 10000, 10],
};

export const MAX_NAME = 25;

export const DEFAULT_RECIPE = Object.freeze({
  name: 'New recipe',
  film: 'provia',
  grain: 'off',
  colorChrome: 'off',
  colorChromeBlue: 'off',
  smoothSkin: 'off',
  wb: 'auto',
  kelvin: 5500,
  wbRed: 0,
  wbBlue: 0,
  dr: '100',
  highlight: 0,
  shadow: 0,
  color: 0,
  sharpness: 0,
  nr: 0,
  clarity: 0,
  monoWC: 0,
  monoMG: 0,
  iso: '',
  exposure: '',
});

export function isMono(filmId) {
  return !!filmById[filmId]?.mono;
}

// ---- byte helpers ---------------------------------------------------------

export function u16(v) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v & 0xFFFF, true);
  return b;
}
export function i16(v) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setInt16(0, v, true);
  return b;
}
export function readU16(bytes) {
  if (!bytes || bytes.length < 2) return null;
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(0, true);
}
export function readI16(bytes) {
  if (!bytes || bytes.length < 2) return null;
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(0, true);
}

// PTP string: count of UTF-16 code units including the terminator, then UTF-16LE.
export function packString(s) {
  if (!s) return new Uint8Array([0]);
  const n = s.length + 1;
  const b = new Uint8Array(1 + n * 2);
  b[0] = n;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    b[1 + i * 2] = c & 0xFF;
    b[2 + i * 2] = c >> 8;
  }
  return b;
}
export function unpackString(bytes) {
  if (!bytes || bytes.length < 1) return '';
  const n = bytes[0];
  let s = '';
  for (let i = 0; i < n && 2 + i * 2 < bytes.length; i++) {
    const c = bytes[1 + i * 2] | (bytes[2 + i * 2] << 8);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

// The name a slot can hold: printable ASCII, at most MAX_NAME characters.
export function slotName(name) {
  return String(name || '').normalize('NFKD').replace(/[^\x20-\x7E]/g, '').trim().slice(0, MAX_NAME) || 'Recipe';
}

// ---- validation -----------------------------------------------------------

function clampStep(v, [min, max, step]) {
  let n = Number(v);
  if (!Number.isFinite(n)) n = 0;
  n = Math.round(n / step) * step;
  return Math.min(max, Math.max(min, n));
}

// Fill missing fields with defaults and pull every value into its valid range.
export function normalizeRecipe(r) {
  const out = { ...DEFAULT_RECIPE, ...r };
  if (!filmById[out.film]) out.film = DEFAULT_RECIPE.film;
  if (!GRAINS.some(g => g.id === out.grain)) out.grain = 'off';
  for (const k of ['colorChrome', 'colorChromeBlue', 'smoothSkin']) {
    if (!EFFECTS.some(e => e.id === out[k])) out[k] = 'off';
  }
  if (!wbById[out.wb]) out.wb = 'auto';
  out.dr = String(out.dr);
  if (!drById[out.dr]) out.dr = '100';
  for (const k of Object.keys(RANGES)) out[k] = clampStep(out[k], RANGES[k]);
  return out;
}

// ---- recipe → camera properties ------------------------------------------

/**
 * Build the property writes for one slot.
 * @param recipe  a recipe (normalized here)
 * @param base    Map<propCode, Uint8Array> of the slot's current values, or null
 * @returns { writes: [{prop, bytes, label}], notes: [string] }
 *   notes lists settings the camera can't take over USB and that must be set by hand.
 */
export function recipeToWrites(recipe, base = null) {
  const r = normalizeRecipe(recipe);
  const mono = isMono(r.film);
  const writes = [];
  const notes = [];
  const pass = (prop) => {
    const bytes = base?.get(prop) ?? u16(PASSTHROUGH_DEFAULTS[prop]);
    writes.push({ prop, bytes, passthrough: true });
  };
  const put = (prop, bytes) => writes.push({ prop, bytes });

  pass(PROP.IMAGE_SIZE);
  pass(PROP.IMAGE_QUALITY);

  const dr = drById[r.dr];
  if (dr.code === null) notes.push('Dynamic range: set DR Auto on the camera (it can\'t be written over USB yet).');
  else put(PROP.DYNAMIC_RANGE, u16(dr.code));

  pass(PROP.UNKNOWN_D191);
  put(PROP.FILM, u16(filmById[r.film].code));

  if (mono) {
    put(PROP.MONO_WC, i16(Math.round(r.monoWC * 10)));
    put(PROP.MONO_MG, i16(Math.round(r.monoMG * 10)));
  }

  put(PROP.GRAIN, u16(GRAINS.find(g => g.id === r.grain).code));
  put(PROP.COLOR_CHROME, u16(EFFECTS.find(e => e.id === r.colorChrome).code));
  put(PROP.COLOR_CHROME_BLUE, u16(EFFECTS.find(e => e.id === r.colorChromeBlue).code));
  put(PROP.SMOOTH_SKIN, u16(EFFECTS.find(e => e.id === r.smoothSkin).code));

  let wb = wbById[r.wb];
  if (wb.code === null) {
    notes.push(`White balance: written as Auto. Switch it to ${wb.label} on the camera.`);
    wb = wbById.auto;
  }
  put(PROP.WB, u16(wb.code));
  // The camera takes a color temperature only in K mode, and only right after the mode.
  if (wb.id === 'kelvin') put(PROP.WB_KELVIN, u16(r.kelvin));
  put(PROP.WB_RED, i16(r.wbRed));
  put(PROP.WB_BLUE, i16(r.wbBlue));

  put(PROP.HIGHLIGHT, i16(Math.round(r.highlight * 10)));
  put(PROP.SHADOW, i16(Math.round(r.shadow * 10)));
  if (!mono) put(PROP.COLOR, i16(Math.round(r.color * 10)));
  put(PROP.SHARPNESS, i16(Math.round(r.sharpness * 10)));
  put(PROP.NR, u16(NR_ENCODE[String(r.nr)]));
  put(PROP.CLARITY, i16(Math.round(r.clarity * 10)));

  pass(PROP.LONG_EXP_NR);
  pass(PROP.COLOR_SPACE);
  pass(PROP.UNKNOWN_D1A5);

  for (const w of writes) w.label = PROP_LABEL[w.prop];
  return { writes, notes };
}

// ---- camera properties → recipe ------------------------------------------

/**
 * Decode a slot read from the camera into a recipe.
 * @param name   slot name
 * @param props  Map<propCode, Uint8Array>
 */
export function propsToRecipe(name, props) {
  const r = { ...DEFAULT_RECIPE, name: name || 'Camera preset' };
  const U = (p) => readU16(props.get(p));
  const I = (p) => readI16(props.get(p));
  const tone = (p) => { const v = I(p); return v === null || v === -32768 ? 0 : v / 10; };

  const film = filmByCode[U(PROP.FILM)];
  if (film) r.film = film.id;
  const dr = U(PROP.DYNAMIC_RANGE);
  if (dr === 100 || dr === 200 || dr === 400) r.dr = String(dr);
  const grain = grainByCode[U(PROP.GRAIN)];
  if (grain) r.grain = grain.id;
  r.colorChrome = effectByCode[U(PROP.COLOR_CHROME)]?.id ?? 'off';
  r.colorChromeBlue = effectByCode[U(PROP.COLOR_CHROME_BLUE)]?.id ?? 'off';
  r.smoothSkin = effectByCode[U(PROP.SMOOTH_SKIN)]?.id ?? 'off';
  const wb = wbByCode[U(PROP.WB)];
  if (wb) r.wb = wb.id;
  const k = U(PROP.WB_KELVIN);
  if (k) r.kelvin = k;
  r.wbRed = I(PROP.WB_RED) ?? 0;
  r.wbBlue = I(PROP.WB_BLUE) ?? 0;
  r.highlight = tone(PROP.HIGHLIGHT);
  r.shadow = tone(PROP.SHADOW);
  r.color = tone(PROP.COLOR);
  r.sharpness = tone(PROP.SHARPNESS);
  r.clarity = tone(PROP.CLARITY);
  const nr = U(PROP.NR);
  if (nr !== null && nr in NR_DECODE) r.nr = NR_DECODE[nr];
  if (film?.mono) {
    r.monoWC = tone(PROP.MONO_WC);
    r.monoMG = tone(PROP.MONO_MG);
  }
  return normalizeRecipe(r);
}

// ---- display --------------------------------------------------------------

export function signed(v) {
  if (v === 0) return '0';
  return (v > 0 ? '+' : '−') + Math.abs(v);
}

export function wbText(r) {
  const mode = r.wb === 'kelvin' ? `${r.kelvin}K` : wbById[r.wb].label;
  return `${mode}, ${signed(r.wbRed)} Red & ${signed(r.wbBlue)} Blue`;
}

// The recipe as label/value rows, in the order of the camera's menu.
export function recipeRows(recipe) {
  const r = normalizeRecipe(recipe);
  const mono = isMono(r.film);
  const rows = [
    ['Film simulation', filmById[r.film].label],
  ];
  if (mono && (r.monoWC || r.monoMG)) rows.push(['Monochromatic color', `WC ${signed(r.monoWC)}, MG ${signed(r.monoMG)}`]);
  rows.push(
    ['Grain effect', GRAINS.find(g => g.id === r.grain).label],
    ['Color chrome effect', EFFECTS.find(e => e.id === r.colorChrome).label],
    ['Color chrome FX blue', EFFECTS.find(e => e.id === r.colorChromeBlue).label],
  );
  if (r.smoothSkin !== 'off') rows.push(['Smooth skin', EFFECTS.find(e => e.id === r.smoothSkin).label]);
  rows.push(
    ['White balance', wbText(r)],
    ['Dynamic range', drById[r.dr].label],
    ['Highlight', signed(r.highlight)],
    ['Shadow', signed(r.shadow)],
  );
  if (!mono) rows.push(['Color', signed(r.color)]);
  rows.push(
    ['Sharpness', signed(r.sharpness)],
    ['High ISO NR', signed(r.nr)],
    ['Clarity', signed(r.clarity)],
  );
  if (r.iso) rows.push(['ISO', r.iso]);
  if (r.exposure) rows.push(['Exposure comp.', r.exposure]);
  return rows;
}

// Plain text, in the layout recipe blogs use (and parseRecipeText reads).
export function recipeToText(recipe) {
  const r = normalizeRecipe(recipe);
  return [r.name, ...recipeRows(r).map(([k, v]) => `${k}: ${v}`)].join('\n');
}

// ---- exposure advice ------------------------------------------------------

// "+1/3 to +2/3" → the middle of the range in stops (here 0.5). Blank → 0.
export function typicalExposure(text) {
  const nums = [];
  const s = String(text || '').replace(/[−–]/g, '-');
  for (const m of s.matchAll(/([+-]?)\s*(\d+)(?:\s+(\d)\/(\d)|\/(\d))?/g)) {
    const sign = m[1] === '-' ? -1 : 1;
    let v;
    if (m[5]) v = Number(m[2]) / Number(m[5]);       // "2/3"
    else v = Number(m[2]) + (m[3] ? Number(m[3]) / Number(m[4]) : 0); // "1" or "1 1/3"
    if (v <= 3) nums.push(sign * v);
  }
  if (!nums.length) return 0;
  return (Math.min(...nums) + Math.max(...nums)) / 2;
}

// ---- RAW conversion on the camera ---------------------------------------------
//
// The camera can render a RAF with given settings (what X RAW STUDIO does). The settings go
// in property D185 as a list of int32 fields at the end of the block; the u16 at the start
// says how many. Field positions from FilmKit (confirmed on the X100VI). Fields not set here
// keep the camera's value for the loaded RAF (mostly "as shot").

const D185 = {
  exposure: 4, dr: 6, film: 8, grain: 9, colorChrome: 10, smoothSkin: 11, wb: 12, wbRed: 13, wbBlue: 14,
  kelvin: 15, highlight: 16, shadow: 17, color: 18, sharpness: 19, nr: 20, colorChromeBlue: 25, clarity: 27,
};

// The "before" photo: Provia with everything at zero.

export const NEUTRAL_RECIPE = Object.freeze({ ...DEFAULT_RECIPE, name: 'Provia, standard', film: 'provia' });

// Exposure compensation a render uses: the middle of the recipe's advice, in 1/3 stops.
export const renderThirds = (r) => Math.round(typicalExposure(r.exposure) * 3);

/**
 * The settings a camera render depends on, as a string. Two recipes with the same key
 * render the same picture.
 */
export function renderKey(recipe) {
  const r = normalizeRecipe(recipe);
  const mono = isMono(r.film);
  return [
    r.film, r.grain, r.colorChrome, r.colorChromeBlue, r.smoothSkin,
    r.wb, r.wb === 'kelvin' ? r.kelvin : '', r.wbRed, r.wbBlue, r.dr,
    r.highlight, r.shadow, mono ? '' : r.color, r.sharpness, r.nr, r.clarity,
    mono ? r.monoWC : '', mono ? r.monoMG : '', renderThirds(r),
  ].join('|');
}

/**
 * The dynamic range a RAF was shot at (100, 200 or 400), from the FUJIFILM maker note
 * (tag 0x1403, DevelopmentDynamicRange), or null if it can't be found.
 * DR200/DR400 work by underexposing at capture, so a RAF can't be developed at more DR
 * than it was shot with: the camera returns a broken (green) image.
 */
export function rafDynamicRange(raf) {
  const b = raf instanceof Uint8Array ? raf : new Uint8Array(raf);
  const end = Math.min(b.length - 16, 4 * 1024 * 1024);
  for (let i = 16; i < end; i++) {
    // "FUJIFILM" then a little-endian offset of 12 to the IFD (the RAF header also says FUJIFILM, but not this)
    if (b[i] !== 0x46 || b[i + 1] !== 0x55 || b[i + 2] !== 0x4A || b[i + 3] !== 0x49 || b[i + 4] !== 0x46 ||
        b[i + 5] !== 0x49 || b[i + 6] !== 0x4C || b[i + 7] !== 0x4D || b[i + 8] !== 12 || b[i + 9] || b[i + 10] || b[i + 11]) continue;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const n = v.getUint16(i + 12, true);
    for (let e = 0; e < n && i + 14 + e * 12 + 12 <= b.length; e++) {
      const at = i + 14 + e * 12;
      if (v.getUint16(at, true) === 0x1403) {
        const dr = v.getUint16(at + 8, true);
        return [100, 200, 400].includes(dr) ? dr : null;
      }
    }
    return null;
  }
  return null;
}

/**
 * Patch the camera's D185 block (read after loading a RAF) with a recipe.
 * maxDr: the RAF's shooting DR (see rafDynamicRange); more than that is rendered at it.
 * Returns { profile: Uint8Array, notes: [string] }; notes name settings the render can't show.
 */
export function recipeToProfile(recipe, base, { maxDr = 100 } = {}) {
  const r = normalizeRecipe(recipe);
  const mono = isMono(r.film);
  const profile = base.slice();
  const v = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  const n = v.getUint16(0, true);
  const off = profile.length - n * 4;
  if (n < 28 || off < 2) throw new Error(`Unexpected RAW-conversion profile (${profile.length} bytes, ${n} fields)`);
  const set = (field, value) => v.setInt32(off + D185[field] * 4, value, true);
  const notes = [];

  set('film', filmById[r.film].code);
  set('exposure', Math.round(renderThirds(r) * 1000 / 3));
  const dr = drById[r.dr];
  if (dr.code === null) { set('dr', 100); notes.push('DR Auto shown as DR100'); }
  else if (dr.code > maxDr) { set('dr', maxDr); notes.push(`${dr.label} shown as DR${maxDr}, the most this RAW file allows`); }
  else set('dr', dr.code);
  set('grain', GRAINS.find(g => g.id === r.grain).code);
  set('colorChrome', EFFECTS.find(e => e.id === r.colorChrome).code);
  set('colorChromeBlue', EFFECTS.find(e => e.id === r.colorChromeBlue).code);
  set('smoothSkin', EFFECTS.find(e => e.id === r.smoothSkin).code);
  let wb = wbById[r.wb];
  if (wb.code === null) { notes.push(`${wb.label} shown as Auto`); wb = wbById.auto; }
  set('wb', wb.code);
  if (wb.id === 'kelvin') set('kelvin', r.kelvin);
  set('wbRed', r.wbRed);
  set('wbBlue', r.wbBlue);
  set('highlight', Math.round(r.highlight * 10));
  set('shadow', Math.round(r.shadow * 10));
  if (!mono) set('color', Math.round(r.color * 10));
  set('sharpness', Math.round(r.sharpness * 10));
  set('nr', NR_ENCODE[String(r.nr)]);
  set('clarity', Math.round(r.clarity * 10));
  if (mono && (r.monoWC || r.monoMG)) notes.push('monochromatic toning added afterwards');
  return { profile, notes };
}
