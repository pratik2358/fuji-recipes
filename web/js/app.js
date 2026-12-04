import {
  FILMS, GRAINS, EFFECTS, WB_MODES, DYNAMIC_RANGES, RANGES, DEFAULT_RECIPE,
  filmById, isMono, normalizeRecipe, propsToRecipe, recipeRows, recipeToText, slotName, recipeToWrites,
} from './fuji.js';
import { parseRecipeText } from './parse.js';
import { LIBRARY } from './recipes.js';
import { connectCamera, disconnectCamera, webUsbAvailable, CameraError } from './camera.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c);
  return n;
}

// ---- storage --------------------------------------------------------------

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { toast('Could not save — browser storage is full or blocked'); }
  },
};

let mine = store.get('fr.mine', []);
let backups = store.get('fr.backups', []);
const MAX_BACKUPS = 40;

function saveMine() { store.set('fr.mine', mine); }

function encodeBackup(slot) {
  const props = {};
  for (const [k, v] of slot.props) props[k] = [...v];
  return { slot: slot.slot, name: slot.name, props };
}
function decodeBackup(b) {
  return { slot: b.slot, name: b.name, props: new Map(Object.entries(b.props).map(([k, v]) => [Number(k), new Uint8Array(v)])) };
}
function addBackup(slotData, replacedBy) {
  const entry = {
    id: `b${Date.now()}`, when: new Date().toISOString(), model: camera?.model ?? '', replacedBy,
    ...encodeBackup(slotData),
  };
  backups = [entry, ...backups].slice(0, MAX_BACKUPS);
  store.set('fr.backups', backups);
  return entry;
}

// ---- state ----------------------------------------------------------------

let camera = null;
let slotInfo = [];          // index 0..6 → { name, recipe } read from the camera
let sendSlot = store.get('fr.slot', 1);
let current = null;         // recipe shown in the detail sheet
const filters = { q: '', film: '', chip: 'all' };

const allRecipes = () => [
  ...mine.map(r => ({ ...r, source: 'mine' })),
  ...LIBRARY.map(r => ({ ...r, source: 'built-in' })),
];

// ---- look of a film (for the swatch strip) ---------------------------------

const FILM_COLORS = {
  'provia': ['#2f6fb0', '#79b06a', '#e7d9b5'],
  'velvia': ['#1747a8', '#2f9c3c', '#f2b01e'],
  'astia': ['#7aa3c8', '#b8cfa0', '#f3dccb'],
  'pro-neg-hi': ['#4d6f8f', '#9fb59a', '#efd2bd'],
  'pro-neg-std': ['#5d7488', '#a7b3a0', '#e6d3c4'],
  'classic-chrome': ['#3c5a6e', '#8d8f6a', '#d8c6a1'],
  'classic-neg': ['#2c5560', '#a08c4c', '#e2b98d'],
  'nostalgic-neg': ['#6a6450', '#c49a58', '#f1d3a0'],
  'reala-ace': ['#2f6596', '#87a86b', '#ead6bd'],
  'eterna': ['#3a5664', '#6f7f6e', '#c9bfa6'],
  'eterna-bleach': ['#3d4a50', '#7c7d70', '#d6cdb8'],
  'sepia': ['#3b2a1c', '#8a6a48', '#e0c9a6'],
};
function swatchStyle(r) {
  const f = filmById[r.film];
  let c = FILM_COLORS[r.film];
  if (f?.mono) {
    const warm = (r.monoWC || 0) * 4, mg = (r.monoMG || 0) * 3;
    const tint = (l) => `hsl(${warm >= 0 ? 35 : 210} ${Math.min(40, Math.abs(warm) + Math.abs(mg))}% ${l}%)`;
    c = [tint(8), tint(45), tint(88)];
  }
  c ??= ['#333', '#777', '#ccc'];
  const grain = { off: 0, 'weak-small': .45, 'weak-large': .6, 'strong-small': .8, 'strong-large': 1 }[r.grain] ?? 0;
  return `background: linear-gradient(115deg, ${c[0]} 0%, ${c[1]} 55%, ${c[2]} 100%); --grain: ${grain}`;
}

// ---- library --------------------------------------------------------------

const CHIPS = [
  ['all', 'All'], ['color', 'Color'], ['bw', 'Black & white'], ['mine', 'My recipes'],
  ['daylight', 'Daylight'], ['indoor', 'Indoor'], ['night', 'Night'], ['portrait', 'Portrait'], ['vintage', 'Vintage'],
];

function renderChips() {
  $('#chips').replaceChildren(...CHIPS.map(([id, label]) => el('button', {
    class: 'chip', type: 'button', 'aria-pressed': String(filters.chip === id),
    onclick: () => { filters.chip = id; renderChips(); renderGrid(); },
  }, label)));
}

function matches(r) {
  const mono = isMono(r.film);
  if (filters.chip === 'mine' && r.source !== 'mine') return false;
  if (filters.chip === 'color' && mono) return false;
  if (filters.chip === 'bw' && !mono) return false;
  if (!['all', 'mine', 'color', 'bw'].includes(filters.chip) && !(r.tags || []).includes(filters.chip)) return false;
  if (filters.film && r.film !== filters.film) return false;
  if (filters.q) {
    const hay = [r.name, r.description, filmById[r.film]?.label, ...(r.tags || [])].join(' ').toLowerCase();
    if (!filters.q.toLowerCase().split(/\s+/).every(w => hay.includes(w))) return false;
  }
  return true;
}

function card(r) {
  return el('button', { class: 'card', type: 'button', onclick: () => openDetail(r) },
    el('div', { class: 'swatch', style: swatchStyle(r) }),
    el('div', { class: 'body' },
      el('h3', {}, r.name),
      el('span', { class: 'film' }, filmById[r.film]?.label ?? ''),
      r.description ? el('span', { class: 'desc' }, r.description) : null,
      el('div', { class: 'meta' },
        r.source === 'mine' ? el('span', { class: 'tag mine' }, 'Mine') : null,
        ...(r.tags || []).filter(t => t !== 'color').slice(0, 3).map(t => el('span', { class: 'tag' }, t === 'bw' ? 'B&W' : t)),
      ),
    ),
  );
}

function renderGrid() {
  const list = allRecipes().filter(matches);
  $('#grid').replaceChildren(...list.map(card));
  $('#empty').hidden = list.length > 0;
}

function setupFilters() {
  $('#film-filter').replaceChildren(el('option', { value: '' }, 'All film simulations'),
    ...FILMS.map(f => el('option', { value: f.id }, f.label)));
  $('#film-filter').addEventListener('change', (e) => { filters.film = e.target.value; renderGrid(); });
  $('#search').addEventListener('input', (e) => { filters.q = e.target.value.trim(); renderGrid(); });
  renderChips();
}

// ---- detail sheet ----------------------------------------------------------

function openDetail(r) {
  current = r;
  $('#d-swatch').style.cssText = swatchStyle(r);
  $('#d-name').textContent = r.name;
  $('#d-film').textContent = r.source === 'camera' ? `Read from C${r.slot}` :
    r.source === 'shared' ? 'Shared with you' : r.source === 'mine' ? 'My recipe' : filmById[r.film]?.label;
  $('#d-desc').textContent = r.description || '';
  $('#d-desc').hidden = !r.description;
  $('#d-rows').replaceChildren(...recipeRows(r).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));

  const editable = r.source === 'mine';
  $('#d-edit').hidden = !editable;
  $('#d-delete').hidden = !editable;
  $('#d-dup').textContent = editable ? 'Duplicate' : 'Save to my recipes';
  if (r.source === 'built-in') $('#d-dup').textContent = 'Duplicate & edit';
  $('.send-box').hidden = r.source === 'camera';
  renderSendBox();
  if (!$('#detail').open) $('#detail').showModal();
}

function renderSendBox() {
  if (!current) return;
  $('#d-slots').replaceChildren(...[1, 2, 3, 4, 5, 6, 7].map(n => el('button', {
    type: 'button', role: 'radio', 'aria-checked': String(n === sendSlot),
    title: slotInfo[n - 1] ? `C${n}: ${slotInfo[n - 1].name}` : `C${n}`,
    onclick: () => { sendSlot = n; store.set('fr.slot', n); renderSendBox(); },
  }, `C${n}`, el('small', {}, slotInfo[n - 1]?.name ?? '—'))));

  const send = $('#d-send');
  const { notes } = recipeToWrites(current);
  if (!webUsbAvailable()) {
    send.disabled = true;
    send.textContent = `Send to C${sendSlot}`;
    $('#d-send-hint').textContent = 'Needs Chrome or Edge (desktop or Android).';
  } else if (camera && !camera.supportsSlots) {
    send.disabled = true;
    send.textContent = `Send to C${sendSlot}`;
    $('#d-send-hint').textContent = `${camera.model} doesn't offer custom slots over USB.`;
  } else {
    send.disabled = busy;
    send.textContent = camera ? `Send to C${sendSlot}` : `Connect & send to C${sendSlot}`;
    const existing = slotInfo[sendSlot - 1];
    $('#d-send-hint').textContent = [
      existing ? `Replaces “${existing.name}”. The old settings are backed up first.` : 'The slot\'s old settings are backed up first.',
      ...notes,
    ].join(' ');
  }
}

function setupDetail() {
  $('#d-send').addEventListener('click', () => sendCurrent());
  $('#d-edit').addEventListener('click', () => { $('#detail').close(); openEditor(current); });
  $('#d-dup').addEventListener('click', () => {
    const r = current;
    if (r.source === 'built-in' || r.source === 'mine') {
      $('#detail').close();
      openEditor({ ...r, id: undefined, name: r.source === 'mine' ? `${r.name} copy` : r.name }, true);
    } else {
      const saved = saveRecipe({ ...r, id: undefined });
      toast(`Saved “${saved.name}” to my recipes`);
      openDetail({ ...saved, source: 'mine' });
    }
  });
  $('#d-copy').addEventListener('click', async () => {
    await copy(recipeToText(current) + (current.description ? `\n\n${current.description}` : ''));
    toast('Recipe copied as text');
  });
  $('#d-share').addEventListener('click', async () => {
    await copy(shareLink(current));
    toast('Link copied — anyone who opens it can save the recipe');
  });
  $('#d-delete').addEventListener('click', () => {
    if (!confirm(`Delete “${current.name}” from my recipes?`)) return;
    mine = mine.filter(r => r.id !== current.id);
    saveMine();
    $('#detail').close();
    renderGrid();
    toast('Deleted');
  });
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { prompt('Copy this:', text); }
}

// ---- share links ------------------------------------------------------------

const SHARE_KEYS = ['name', 'description', 'tags', ...Object.keys(DEFAULT_RECIPE)];

function shareLink(r) {
  const data = {};
  for (const k of SHARE_KEYS) if (r[k] !== undefined && r[k] !== '' && JSON.stringify(r[k]) !== JSON.stringify(DEFAULT_RECIPE[k])) data[k] = r[k];
  const json = new TextEncoder().encode(JSON.stringify(data));
  const b64 = btoa(String.fromCharCode(...json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${location.origin}${location.pathname}#r=${b64}`;
}

function readShareLink() {
  const m = location.hash.match(/^#r=([\w-]+)/);
  if (!m) return;
  try {
    const bin = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
    const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
    const r = normalizeRecipe(Object.fromEntries(SHARE_KEYS.filter(k => k in data).map(k => [k, data[k]])));
    r.name = String(data.name || 'Shared recipe').slice(0, 60);
    r.description = String(data.description || '').slice(0, 500);
    r.tags = Array.isArray(data.tags) ? data.tags.map(String).slice(0, 8) : [];
    history.replaceState(null, '', location.pathname);
    openDetail({ ...r, source: 'shared' });
  } catch {
    toast('That recipe link is damaged');
  }
}

// ---- editor -------------------------------------------------------------------

function fillSelect(sel, items) {
  sel.replaceChildren(...items.map(i => el('option', { value: i.id }, i.label)));
}

// Form controls by name. (form.name would be the form's own name attribute.)
const field = (k) => $('#e-form').elements.namedItem(k);

function setupEditor() {
  const f = $('#e-form');
  fillSelect(field('film'), FILMS);
  fillSelect(field('grain'), GRAINS);
  fillSelect(field('colorChrome'), EFFECTS);
  fillSelect(field('colorChromeBlue'), EFFECTS);
  fillSelect(field('smoothSkin'), EFFECTS);
  fillSelect(field('wb'), WB_MODES);
  fillSelect(field('dr'), DYNAMIC_RANGES);
  for (const [k, [min, max, step]] of Object.entries(RANGES)) {
    if (field(k)) Object.assign(field(k), { min, max, step });
  }
  const sync = () => {
    const mono = isMono(field('film').value);
    $$('[data-when="mono"]', f).forEach(n => { n.hidden = !mono; });
    $$('[data-when="color"]', f).forEach(n => { n.hidden = mono; });
    $$('[data-when="kelvin"]', f).forEach(n => { n.hidden = field('wb').value !== 'kelvin'; });
  };
  field('film').addEventListener('change', sync);
  field('wb').addEventListener('change', sync);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(f));
    if (!data.name.trim()) { field('name').focus(); return; }
    const r = normalizeRecipe(data);
    r.name = data.name.trim();
    r.description = data.description.trim();
    r.tags = data.tags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    if (!r.tags.includes('color') && !r.tags.includes('bw')) r.tags.unshift(isMono(r.film) ? 'bw' : 'color');
    r.id = f.dataset.id || undefined;
    const saved = saveRecipe(r);
    $('#editor').close();
    toast(`Saved “${saved.name}”`);
    openDetail({ ...saved, source: 'mine' });
  });
  $$('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
  f._sync = sync;
}

function openEditor(r, asNew = false) {
  const f = $('#e-form');
  const v = normalizeRecipe(r || DEFAULT_RECIPE);
  for (const k of Object.keys(DEFAULT_RECIPE)) if (field(k)) field(k).value = v[k];
  field('name').value = r?.name ?? '';
  field('description').value = r?.description ?? '';
  field('tags').value = (r?.tags || []).join(', ');
  f.dataset.id = (!asNew && r?.source === 'mine' && r.id) ? r.id : '';
  $('#e-title').textContent = f.dataset.id ? 'Edit recipe' : 'New recipe';
  f._sync();
  $('#editor').showModal();
  field('name').focus();
}

function saveRecipe(r) {
  const clean = { ...r };
  delete clean.source; delete clean.slot;
  if (!clean.id) clean.id = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const i = mine.findIndex(m => m.id === clean.id);
  if (i >= 0) mine[i] = clean; else mine.unshift(clean);
  saveMine();
  renderGrid();
  return clean;
}

// ---- paste ------------------------------------------------------------------------

function setupPaste() {
  $('#btn-paste').addEventListener('click', () => {
    $('#p-report').textContent = '';
    $('#paste').showModal();
    $('#p-text').focus();
  });
  $('#p-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#p-text').value;
    if (!text.trim()) return;
    const { recipe, recognized, unrecognized, filmFound } = parseRecipeText(text);
    if (!filmFound || recognized.length < 3) {
      $('#p-report').textContent = 'That doesn\'t look like a recipe yet — I need at least a film simulation and a couple of settings, one per line.';
      return;
    }
    $('#paste').close();
    $('#p-text').value = '';
    openEditor(recipe, true);
    if (unrecognized.length) toast(`Skipped ${unrecognized.length} line${unrecognized.length > 1 ? 's' : ''} I couldn't read — check the settings`);
  });
}

// ---- camera ---------------------------------------------------------------------

let busy = false;
const log = (m) => console.log('[camera]', m);

function setBusy(b) {
  busy = b;
  $('#btn-camera').classList.toggle('busy', b);
  $('#btn-read').disabled = b;
  renderSendBox();
}

function renderCamera() {
  const btn = $('#btn-camera');
  btn.classList.toggle('connected', !!camera);
  $('#camera-label').replaceChildren(...(camera
    ? [camera.model, el('span', { class: 'cam-action' }, ' · Disconnect')]
    : ['Connect']));
  btn.title = camera ? `Disconnect ${camera.model}` : 'Connect a camera over USB';
  btn.hidden = !webUsbAvailable();
  $('#camera-panel').hidden = !camera;
  if (camera) {
    $('#camera-model').textContent = camera.model;
    $('#camera-status').textContent = camera.supportsSlots ? '' : 'This camera doesn\'t offer custom slots over USB.';
    $('#btn-read').hidden = !camera.supportsSlots;
  }
  renderSlots();
  renderSendBox();
}

function renderSlots() {
  $('#slots').replaceChildren(...[1, 2, 3, 4, 5, 6, 7].map(n => {
    const s = slotInfo[n - 1];
    return el('li', {}, el('button', {
      type: 'button', disabled: !s,
      onclick: () => s && openDetail({ ...s.recipe, source: 'camera', slot: n }),
    }, el('span', { class: 'num' }, `C${n}`),
      el('span', { class: 'nm' }, s ? s.name : '…'),
      el('span', { class: 'film' }, s ? filmById[s.recipe.film]?.label : '')));
  }));
}

function explain(err) {
  if (!(err instanceof CameraError)) return String(err?.message || err);
  if (err.kind === 'busy') {
    return isMac()
      ? `macOS is still holding the camera. Press Connect, then run “${KILL_CMD}” in Terminal while this page waits.`
      : 'Another program is holding the camera. Close X RAW STUDIO, X Acquire and any photo importer, then try again.';
  }
  if (err.kind === 'lost') return 'The camera stopped answering. Check the cable and that the camera is on, then connect again.';
  return err.message;
}

const isMac = () => /Mac/.test(navigator.platform) && !/iPhone|iPad/.test(navigator.userAgent);
const KILL_CMD = 'killall -9 ptpcamerad';

// Shown while another program holds the camera. The connection keeps retrying in the
// background and goes through by itself once the camera is free.
function showWaiting(abort) {
  const copyBtn = el('button', {
    type: 'button', class: 'ghost small', onclick: async () => { await copy(KILL_CMD); copyBtn.textContent = 'Copied'; },
  }, 'Copy');
  const body = isMac()
    ? [
      el('p', {}, 'macOS has grabbed the camera for its photo importer. To free it, open Terminal and run:'),
      el('div', { class: 'cmd' }, el('code', {}, KILL_CMD), copyBtn),
      el('p', { class: 'muted' }, 'This page connects by itself the moment the camera is free. You don\'t need to press anything here. '
        + 'macOS takes the camera back about a second later, so this page must stay open and waiting while you run it.'),
    ]
    : [el('p', {}, 'Another program is using the camera. Close X RAW STUDIO, X Acquire and any photo importer.'),
      el('p', { class: 'muted' }, 'This page connects by itself as soon as the camera is free.')];
  body.push(el('p', { class: 'progress waiting' }, 'Waiting for the camera…'));
  showMessage('Camera is busy', body);
  $('#result .actions .primary').textContent = 'Stop waiting';
  $('#result').addEventListener('close', () => abort.abort(), { once: true });
}

async function connect() {
  if (busy) return false;
  setBusy(true);
  const abort = new AbortController();
  let waiting = false;
  try {
    camera = await connectCamera(log, null, {
      signal: abort.signal,
      onBusy: () => { waiting = true; showWaiting(abort); },
    });
    if (waiting && $('#result').open) { waiting = false; $('#result').close(); toast(`Connected to ${camera.model}`); }
    slotInfo = [];
    renderCamera();
    if (camera.supportsSlots) await readSlots();
    else toast(`${camera.model} connected, but it doesn't offer custom slots over USB`);
    return true;
  } catch (err) {
    camera = null;
    renderCamera();
    if (err.kind !== 'cancelled') {
      showMessage('Couldn\'t connect', [el('p', {}, explain(err)),
        el('p', { class: 'muted' }, 'Also check the camera is set to USB RAW CONV./BACKUP RESTORE (Setup → Connection Setting → PC Connection Mode).')]);
    }
    return false;
  } finally { setBusy(false); }
}

async function disconnect() {
  const c = camera;
  camera = null;
  slotInfo = [];
  renderCamera();
  await disconnectCamera(c);
}

async function lostConnection(err) {
  await disconnect();
  showMessage('Connection lost', [el('p', {}, explain(err))]);
}

async function readSlots() {
  const wasBusy = busy;
  if (!wasBusy) setBusy(true);
  $('#camera-status').textContent = 'Reading C1–C7…';
  try {
    await camera.readAllSlots((s) => {
      slotInfo[s.slot - 1] = { name: s.name || `C${s.slot}`, recipe: propsToRecipe(s.name, s.props) };
      renderSlots();
      renderSendBox();
    });
    $('#camera-status').textContent = '';
  } catch (err) {
    if (err.kind === 'lost') return lostConnection(err);
    $('#camera-status').textContent = `Couldn't read the slots: ${explain(err)}`;
  } finally { if (!wasBusy) setBusy(false); }
}

// Re-read one slot so the panel shows what the camera really holds.
async function refreshSlot(n) {
  const s = await camera.readSlot(n);
  slotInfo[n - 1] = { name: s.name || `C${n}`, recipe: propsToRecipe(s.name, s.props) };
  renderSlots();
  renderSendBox();
}

async function sendCurrent() {
  if (busy) return;
  const r = current;
  const slot = sendSlot;
  if (!camera && !(await connect())) return;
  if (!camera.supportsSlots) return;
  const existing = slotInfo[slot - 1];
  const name = slotName(r.name);
  if (existing && !confirm(`Replace C${slot} “${existing.name}” with “${name}”?\n\nThe old settings are backed up first, so you can undo.`)) return;

  const progress = el('p', { class: 'progress' }, 'Starting…');
  showMessage(`Sending to C${slot}`, [progress], null);
  setBusy(true);
  // Keep the backup the moment it's read, so a send that fails halfway can still be undone.
  let backup = null;
  try {
    const res = await camera.writeRecipe(slot, r, (m) => { progress.textContent = m; },
      (old) => { backup = addBackup(old, name); });
    await refreshSlot(slot);

    const body = [];
    if (res.problems.length === 0) {
      body.push(el('p', { class: 'result-ok' }, `“${name}” is on C${slot}. Every setting checked out.`));
    } else {
      body.push(el('p', { class: 'result-warn' }, `“${name}” is on C${slot}, but some settings didn't take:`),
        el('ul', { class: 'result-list' }, res.problems.map(p => el('li', {}, p))));
    }
    if (res.notes.length) {
      body.push(el('p', {}, 'Set by hand on the camera:'), el('ul', { class: 'result-list' }, res.notes.map(n => el('li', {}, n))));
    }
    const advice = [r.iso && `ISO: ${r.iso}`, r.exposure && `Exposure compensation: ${r.exposure}`].filter(Boolean);
    if (advice.length) body.push(el('p', { class: 'muted' }, `When shooting — ${advice.join(' · ')}`));
    showMessage(res.problems.length ? 'Sent, with problems' : 'Sent', body, backup);
  } catch (err) {
    if (err.kind === 'lost') { $('#result').close(); return lostConnection(err); }
    showMessage('Send failed', [el('p', { class: 'result-bad' }, explain(err)),
      backup ? el('p', { class: 'muted' }, 'Part of the recipe may have been written. Undo puts the slot back as it was.') : null,
    ].filter(Boolean), backup);
  } finally { setBusy(false); }
}

async function restore(backup) {
  if (busy) return;
  if (!camera && !(await connect())) return;
  const b = decodeBackup(backup);
  if (!confirm(`Put “${b.name}” back on C${b.slot}?`)) return;
  setBusy(true);
  const progress = el('p', { class: 'progress' }, 'Restoring…');
  showMessage(`Restoring C${b.slot}`, [progress], null);
  try {
    const res = await camera.restoreSlot(b, (m) => { progress.textContent = m; });
    await refreshSlot(b.slot);
    showMessage('Restored', res.problems.length
      ? [el('p', { class: 'result-warn' }, `C${b.slot} is back to “${b.name}”, except:`), el('ul', { class: 'result-list' }, res.problems.map(p => el('li', {}, p)))]
      : [el('p', { class: 'result-ok' }, `C${b.slot} is back to “${b.name}”.`)], null);
  } catch (err) {
    if (err.kind === 'lost') { $('#result').close(); return lostConnection(err); }
    showMessage('Restore failed', [el('p', { class: 'result-bad' }, explain(err))], null);
  } finally { setBusy(false); }
}

function showMessage(title, body, undoBackup = null) {
  $('#r-title').textContent = title;
  $('#r-body').replaceChildren(...body);
  $('#result .actions .primary').textContent = 'Done';
  const undo = $('#r-undo');
  undo.hidden = !undoBackup;
  if (undoBackup) {
    undo.textContent = `Undo — put “${undoBackup.name || `C${undoBackup.slot}`}” back on C${undoBackup.slot}`;
    undo.onclick = () => restore(undoBackup);
  }
  if (!$('#result').open) $('#result').showModal();
}

function renderBackups() {
  const list = $('#b-list');
  if (!backups.length) { list.replaceChildren(el('li', { class: 'muted' }, 'No backups yet.')); return; }
  list.replaceChildren(...backups.map(b => el('li', {},
    el('div', { style: 'flex:1;min-width:0' },
      el('div', {}, `C${b.slot}: ${b.name || '(no name)'}`),
      el('div', { class: 'when' }, `${new Date(b.when).toLocaleString()}${b.model ? ` · ${b.model}` : ''}${b.replacedBy ? ` · replaced by “${b.replacedBy}”` : ''}`)),
    el('button', { type: 'button', class: 'ghost small', onclick: () => { $('#backups').close(); restore(b); } }, 'Restore'),
    el('button', {
      type: 'button', class: 'ghost small', title: 'Save as a recipe', onclick: () => {
        const d = decodeBackup(b);
        $('#backups').close();
        openDetail({ ...propsToRecipe(d.name, d.props), source: 'camera', slot: d.slot });
      },
    }, 'View'),
  )));
}

function setupCamera() {
  if (!webUsbAvailable()) $('#no-usb').hidden = false;
  $('#btn-camera').addEventListener('click', () => (camera ? disconnect() : connect()));
  $('#btn-read').addEventListener('click', () => readSlots());
  $('#btn-backups').addEventListener('click', () => { renderBackups(); $('#backups').showModal(); });
  if (webUsbAvailable()) {
    navigator.usb.addEventListener('disconnect', (e) => {
      if (camera && e.device === camera.device) { disconnect(); toast('Camera unplugged'); }
    });
  }
  window.addEventListener('pagehide', () => { if (camera) disconnectCamera(camera); });
  renderCamera();
}

// ---- misc -------------------------------------------------------------------------

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

function setup() {
  setupFilters();
  setupDetail();
  setupEditor();
  setupPaste();
  setupCamera();
  $('#btn-new').addEventListener('click', () => openEditor(null));
  $('#btn-help').addEventListener('click', () => $('#help').showModal());
  // Clicking the dimmed area outside a sheet closes it.
  $$('dialog').forEach(d => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));
  renderGrid();
  readShareLink();
  window.addEventListener('hashchange', readShareLink);
}

setup();
