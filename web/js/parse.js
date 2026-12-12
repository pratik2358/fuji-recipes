// Read a recipe from pasted text, in the "Label: value" layout recipe blogs use:
//
//   Classic Chrome
//   Grain Effect: Weak, Small
//   White Balance: 5500K, +2 Red & -4 Blue
//   Highlight: -1
//   ...
//
// Returns { recipe, recognized: [line], unrecognized: [line] }.

import { DEFAULT_RECIPE, FILMS, normalizeRecipe } from './fuji.js';

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const FILM_ALIASES = {
  provia: 'provia', proviastandard: 'provia', standard: 'provia',
  velvia: 'velvia', velviavivid: 'velvia', vivid: 'velvia',
  astia: 'astia', astiasoft: 'astia', soft: 'astia',
  proneghi: 'pro-neg-hi', pronegativehi: 'pro-neg-hi',
  pronegstd: 'pro-neg-std', pronegativestd: 'pro-neg-std', pronegstandard: 'pro-neg-std',
  classicchrome: 'classic-chrome',
  classicneg: 'classic-neg', classicnegative: 'classic-neg',
  nostalgicneg: 'nostalgic-neg', nostalgicnegative: 'nostalgic-neg',
  realaace: 'reala-ace', reala: 'reala-ace',
  eterna: 'eterna', eternacinema: 'eterna', cinema: 'eterna',
  eternableachbypass: 'eterna-bleach', bleachbypass: 'eterna-bleach', eternableach: 'eterna-bleach',
  sepia: 'sepia',
};
// Monochrome / Acros with optional filter. Order matters: longest match first.
function monoFilm(n) {
  const base = n.startsWith('acros') ? 'acros' : (n.startsWith('monochrome') || n.startsWith('mono')) ? 'monochrome' : null;
  if (!base) return null;
  const rest = n.replace(/^(acros|monochrome|mono)/, '').replace(/filter$/, '');
  if (/^(ye|yellow|y)$/.test(rest)) return `${base}-ye`;
  if (/^(r|red)$/.test(rest)) return `${base}-r`;
  if (/^(g|green)$/.test(rest)) return `${base}-g`;
  if (rest === '' || rest === 'std' || rest === 'standard') return base;
  return null;
}
export function lookupFilm(text) {
  const n = norm(text);
  if (FILM_ALIASES[n]) return FILM_ALIASES[n];
  const m = monoFilm(n);
  if (m) return m;
  // "Classic Chrome (with ...)" etc.: try the text before any parenthesis or comma.
  const head = norm(text.split(/[(,]/)[0]);
  if (FILM_ALIASES[head]) return FILM_ALIASES[head];
  const mh = monoFilm(head);
  if (mh) return mh;
  for (const f of FILMS) if (norm(f.label) === n) return f.id;
  return null;
}

function num(s) {
  const m = String(s).replace(/[−–]/g, '-').match(/[+-]?\d+(?:\.\d+)?(?:\s+\d\/\d)?|[+-]?\d\/\d/);
  if (!m) return null;
  const t = m[0].trim();
  if (t.includes('/')) {
    // "+1 1/2" or "-1/2"
    const sign = t.startsWith('-') ? -1 : 1;
    const parts = t.replace(/^[+-]/, '').split(/\s+/);
    let v = 0;
    for (const p of parts) {
      if (p.includes('/')) { const [a, b] = p.split('/').map(Number); v += a / b; } else v += Number(p);
    }
    return sign * v;
  }
  return Number(t);
}

function effect(s) {
  const n = norm(s);
  if (n.startsWith('strong')) return 'strong';
  if (n.startsWith('weak')) return 'weak';
  if (n.startsWith('off') || n === 'no' || n === 'none') return 'off';
  return null;
}

function grain(s) {
  const n = norm(s);
  if (n.startsWith('off') || n === 'none') return 'off';
  const strength = n.includes('strong') ? 'strong' : n.includes('weak') ? 'weak' : null;
  if (!strength) return null;
  return `${strength}-${n.includes('large') ? 'large' : 'small'}`;
}

function whiteBalance(s, r) {
  const t = s.replace(/[−–]/g, '-');
  const k = t.match(/(\d{4,5})\s*k\b/i);
  const n = norm(t.split(/[,(&]/)[0]);
  if (k) { r.wb = 'kelvin'; r.kelvin = Number(k[1]); }
  else if (/white\s*priority/i.test(t)) r.wb = 'auto-white';
  else if (/ambien/i.test(t)) r.wb = 'auto-ambience';
  else if (n.startsWith('auto')) r.wb = 'auto';
  else if (n.startsWith('daylight') || n.startsWith('fine') || n.startsWith('sunny')) r.wb = 'daylight';
  else if (n.startsWith('shade') || n.startsWith('cloudy')) r.wb = 'shade';
  else if (n.startsWith('fluorescent')) r.wb = `fluorescent-${(n.match(/^fluorescent([123])/) || [0, 1])[1]}`;
  else if (n.startsWith('incandescent') || n.startsWith('tungsten')) r.wb = 'incandescent';
  else if (n.startsWith('underwater')) r.wb = 'underwater';
  else return false;
  // "+2 Red", "+2R", or the other way round: "R +2", "Red: +2".
  const red = t.match(/([+-]?\d+)\s*(?:r\b|red)/i) || t.match(/\b(?:r|red)\s*:?\s*([+-]\d+)/i);
  const blue = t.match(/([+-]?\d+)\s*(?:b\b|blue)/i) || t.match(/\b(?:b|blue)\s*:?\s*([+-]\d+)/i);
  if (red) r.wbRed = Number(red[1]);
  if (blue) r.wbBlue = Number(blue[1]);
  return true;
}

function dynamicRange(s) {
  const n = norm(s);
  if (n.includes('auto')) return 'auto';
  const m = n.match(/(100|200|400)/);
  return m ? m[1] : null;
}

// label regex → handler(value, recipe) returning true when the value was understood
const FIELDS = [
  [/^film\s*sim(ulation)?$|^film$|^simulation$/i, (v, r) => { const f = lookupFilm(v); if (f) r.film = f; return !!f; }],
  [/^grain(\s*effect)?$/i, (v, r) => { const g = grain(v); if (g) r.grain = g; return !!g; }],
  [/^(color|colour)\s*chrome\s*(fx|effect)?\s*blue$|^cc\s*fx\s*blue$/i, (v, r) => { const e = effect(v); if (e) r.colorChromeBlue = e; return !!e; }],
  [/^(color|colour)\s*chrome(\s*effect)?$/i, (v, r) => { const e = effect(v); if (e) r.colorChrome = e; return !!e; }],
  [/^smooth\s*skin(\s*effect)?$/i, (v, r) => { const e = effect(v); if (e) r.smoothSkin = e; return !!e; }],
  [/^(white\s*balance|wb)$/i, (v, r) => whiteBalance(v, r)],
  [/^(dynamic\s*range|dr)$/i, (v, r) => { const d = dynamicRange(v); if (d) r.dr = d; return !!d; }],
  [/^tone\s*curve$/i, (v, r) => {
    const h = v.match(/([+-]?\d+(?:\.\d+)?)\s*h/i); const s = v.match(/([+-]?\d+(?:\.\d+)?)\s*s/i);
    if (h) r.highlight = Number(h[1]); if (s) r.shadow = Number(s[1]); return !!(h || s);
  }],
  [/^highlights?(\s*tone)?$/i, (v, r) => { const n = num(v); if (n !== null) r.highlight = n; return n !== null; }],
  [/^shadows?(\s*tone)?$/i, (v, r) => { const n = num(v); if (n !== null) r.shadow = n; return n !== null; }],
  [/^(color|colour|saturation)$/i, (v, r) => { const n = num(v); if (n !== null) r.color = n; return n !== null; }],
  [/^(sharpness|sharpening)$/i, (v, r) => { const n = num(v); if (n !== null) r.sharpness = n; return n !== null; }],
  [/^(high\s*iso\s*)?(nr|noise\s*reduction)$/i, (v, r) => { const n = num(v); if (n !== null) r.nr = n; return n !== null; }],
  [/^clarity$/i, (v, r) => { const n = num(v); if (n !== null) r.clarity = n; return n !== null; }],
  [/^(monochromatic\s*colou?r|mono(chrome)?\s*colou?r|toning)$/i, (v, r) => {
    const wc = v.match(/w(?:arm)?\s*\/?\s*c(?:ool)?\s*:?\s*([+\-−]?\d+)/i) || v.match(/([+\-−]?\d+)\s*(?:wc|warm)/i);
    const mg = v.match(/m(?:agenta)?\s*\/?\s*g(?:reen)?\s*:?\s*([+\-−]?\d+)/i) || v.match(/([+\-−]?\d+)\s*(?:mg|magenta)/i);
    if (wc) r.monoWC = Number(wc[1].replace('−', '-')); if (mg) r.monoMG = Number(mg[1].replace('−', '-'));
    return !!(wc || mg);
  }],
  [/^iso$/i, (v, r) => { r.iso = v.trim(); return true; }],
  [/^exposure(\s*comp(\.|ensation)?)?$|^ev$/i, (v, r) => { r.exposure = v.trim(); return true; }],
  [/^(name|title|recipe)$/i, (v, r) => { r.name = v.trim(); return true; }],
];

export function parseRecipeText(text) {
  const r = { ...DEFAULT_RECIPE, name: '' };
  const recognized = [];
  const unrecognized = [];
  let filmFound = false;

  const lines = String(text).split(/\r?\n/).map(l => l.replace(/^[\s•*·\-–]+/, '').trim()).filter(Boolean);
  for (const line of lines) {
    const m = line.match(/^([^:]{1,40}):\s*(.+)$/);
    if (m) {
      const label = m[1].trim();
      const field = FIELDS.find(([re]) => re.test(label));
      if (field && field[1](m[2], r)) {
        if (field === FIELDS[0]) filmFound = true;
        recognized.push(line);
        continue;
      }
      // An unknown label before anything else is a title with a colon ("Neg Cream: Daylight").
      if (!field && !r.name && !recognized.length && !unrecognized.length && line.length <= 60) {
        r.name = line; recognized.push(line); continue;
      }
      unrecognized.push(line);
      continue;
    }
    // A bare line: a film simulation name ("Classic Chrome"), or the recipe's title.
    const f = lookupFilm(line);
    if (f && !filmFound) { r.film = f; filmFound = true; recognized.push(line); continue; }
    if (!r.name && line.length <= 60) { r.name = line; recognized.push(line); continue; }
    unrecognized.push(line);
  }
  if (!r.name) r.name = 'Pasted recipe';
  return { recipe: normalizeRecipe(r), recognized, unrecognized, filmFound };
}
