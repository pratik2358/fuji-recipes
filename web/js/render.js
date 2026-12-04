// Render the site's before/after previews on a real camera: upload a RAF, then have the
// camera convert it with the neutral "before" settings and with every published recipe.
// Output: <folder>/<scene>/<file>.jpg (+ -s.jpg thumbnails) and <folder>/manifest.json,
// which the site reads (see cameraPreview() in preview.js).

import { connectCamera, CameraError } from './camera.js';
import { normalizeRecipe, isMono, renderKey, NEUTRAL_RECIPE } from './fuji.js';
import { POPULAR } from './popular.js';
import { LIBRARY } from './recipes.js';

const $ = (s) => document.querySelector(s);
const SIZES = [['', 1200, 0.82], ['-s', 600, 0.8]];

// Scenes picked for the site, by RAF file name. Anything else is named after its file.
const KNOWN = {
  'DSCF0367.RAF': ['shophouse', 'Shophouses'],
  'DSCF0381.RAF': ['market', 'Vegetable mart'],
  'DSCF0723.RAF': ['skyline', 'Skyline'],
  'DSCF0699.RAF': ['hall', 'Lantern hall'],
  'DSCF7118.RAF': ['hotel', 'Hotel at dusk'],  // shot at DR200
};

const RECIPES = [...POPULAR, ...LIBRARY];
// Bumped when renders made by an earlier version of this page are wrong and must be redone.
// 2: DR200/DR400 recipes were rendered past the RAW's DR and came out green.
const RENDER_VERSION = 2;
const upToDate = (entry, r) => entry?.key === renderKey(r) &&
  ((entry.v ?? 1) >= RENDER_VERSION || !['200', '400'].includes(normalizeRecipe(r).dr));
let camera = null;
let folder = null;
let manifest = null;
let scenes = [];     // { file, id, label }
let stopping = false;

function log(msg, cls = '') {
  const line = document.createElement('div');
  if (cls) line.className = cls;
  line.textContent = msg;
  $('#r-log').prepend(line);
}

function ready() {
  $('#r-start').disabled = !(camera && folder && scenes.length);
}

// ---- camera ----

$('#r-connect').addEventListener('click', async () => {
  $('#r-connect').disabled = true;
  try {
    camera = await connectCamera((m) => log(m), null, { onBusy: () => { $('#r-busy').hidden = false; } });
    $('#r-busy').hidden = true;
    if (!camera.supportsRawConversion) throw new CameraError(`${camera.model} doesn't offer RAW conversion over USB`);
    $('#r-camera').textContent = `${camera.model} connected`;
    $('#r-connect').textContent = 'Connected';
  } catch (e) {
    camera = null;
    $('#r-connect').disabled = false;
    $('#r-busy').hidden = true;
    $('#r-camera').textContent = e.message;
    log(e.message, 'err');
  }
  ready();
});

// ---- RAW files ----

const slug = (s) => s.toLowerCase().replace(/\.raf$/i, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

$('#r-files').addEventListener('change', (e) => {
  scenes = [...e.target.files].map((file) => {
    const [id, label] = KNOWN[file.name.toUpperCase()] ?? [slug(file.name), file.name.replace(/\.raf$/i, '')];
    return { file, id, label };
  });
  $('#r-scenes').replaceChildren(...scenes.map((s) => {
    const row = document.createElement('div');
    row.className = 'scene';
    const name = document.createElement('span');
    name.className = 'file';
    name.textContent = `${s.file.name} · ${(s.file.size / 1048576).toFixed(0)} MB`;
    const id = Object.assign(document.createElement('input'), { value: s.id, title: 'Folder name' });
    id.addEventListener('input', () => { s.id = slug(id.value) || s.id; });
    const label = Object.assign(document.createElement('input'), { value: s.label, title: 'Label on the site' });
    label.addEventListener('input', () => { s.label = label.value.trim() || s.label; });
    row.append(name, id, label);
    return row;
  }));
  ready();
});

// ---- output folder ----

$('#r-folder').addEventListener('click', async () => {
  try {
    folder = await window.showDirectoryPicker({ id: 'film-recipes-cam', mode: 'readwrite' });
  } catch { return; }
  $('#r-folder-name').textContent = folder.name;
  manifest = await readManifest();
  const n = Object.keys(manifest.renders).length;
  if (n) log(`Found ${n} recipes already rendered in ${folder.name}`);
  ready();
});

async function readManifest() {
  try {
    const f = await (await folder.getFileHandle('manifest.json')).getFile();
    const m = JSON.parse(await f.text());
    return { scenes: [], renders: {}, ...m };
  } catch {
    return { scenes: [], renders: {} };
  }
}

async function writeFile(dir, name, blob) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(blob);
  await w.close();
}

async function exists(dir, name) {
  try { await dir.getFileHandle(name); return true; } catch { return false; }
}

const saveManifest = () => writeFile(folder, 'manifest.json',
  new Blob([JSON.stringify(manifest, null, 1)], { type: 'application/json' }));

// ---- images ----

// Monochromatic toning: the camera's converter doesn't take it over USB, so it's added
// here the way the camera does it, mostly in the midtones.
function tone(img, wc, mg) {
  const d = img.data;
  for (let p = 0; p < d.length; p += 4) {
    const y = (0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]) / 255;
    const k = 0.014 * Math.sin(Math.PI * y) * 255;
    d[p] += k * (wc + mg); d[p + 1] += k * (-mg * 1.2); d[p + 2] += k * (-wc + mg);
  }
}

async function saveJpeg(dir, base, jpeg, recipe) {
  const bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
  const r = normalizeRecipe(recipe);
  const toning = isMono(r.film) && (r.monoWC || r.monoMG);
  let last = null;
  for (const [suffix, width, q] of SIZES) {
    const w = Math.min(width, bitmap.width);
    const h = Math.round(bitmap.height * w / bitmap.width);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    if (toning) { const img = ctx.getImageData(0, 0, w, h); tone(img, r.monoWC, r.monoMG); ctx.putImageData(img, 0, 0); }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: q });
    await writeFile(dir, `${base}${suffix}.jpg`, blob);
    if (suffix === '-s') last = blob;
  }
  bitmap.close();
  return last;
}

// ---- the run ----

function fmtTime(ms) {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

$('#r-stop').addEventListener('click', () => { stopping = true; $('#r-status').textContent = 'Stopping after this render…'; });

$('#r-start').addEventListener('click', async () => {
  stopping = false;
  $('#r-start').disabled = true;
  $('#r-stop').hidden = false;
  const skip = $('#r-skip').checked;
  manifest.camera = camera.model;
  // Older manifests kept one notes list per recipe; notes are per photo now.
  for (const e of Object.values(manifest.renders)) {
    if (Array.isArray(e.notes)) e.notes = Object.fromEntries(e.scenes.map(id => [id, e.notes]));
  }
  for (const s of scenes) {
    const known = manifest.scenes.find(x => x.id === s.id);
    if (known) Object.assign(known, { label: s.label, raf: s.file.name });
    else manifest.scenes.push({ id: s.id, label: s.label, raf: s.file.name });
  }

  // What needs doing, so progress and time left are honest.
  const jobs = [];
  for (const s of scenes) {
    const dir = await folder.getDirectoryHandle(s.id, { create: true });
    const todo = [];
    if (!skip || !(await exists(dir, 'before.jpg'))) todo.push(null);
    for (const r of RECIPES) {
      const done = manifest.renders[r.id];
      if (skip && upToDate(done, r) && done.scenes.includes(s.id) && await exists(dir, `${r.id}.jpg`)) continue;
      todo.push(r);
    }
    if (todo.length) jobs.push({ scene: s, dir, todo });
  }
  const total = jobs.reduce((n, j) => n + j.todo.length, 0);
  if (!total) { log('Everything is already rendered.', 'ok'); finish(); return; }
  log(`${total} renders to do`);

  let done = 0;
  const started = Date.now();
  try {
    for (const { scene, dir, todo } of jobs) {
      if (stopping) break;
      $('#r-status').textContent = `Uploading ${scene.file.name}…`;
      await camera.loadRaf(await scene.file.arrayBuffer(), (m) => { $('#r-status').textContent = m; });
      manifest.scenes.find(x => x.id === scene.id).dr = camera.rawMaxDr;
      log(`${scene.label}: RAW loaded, shot at DR${camera.rawMaxDr}`);
      for (const r of todo) {
        if (stopping) break;
        const recipe = r ?? NEUTRAL_RECIPE;
        const name = r ? r.id : 'before';
        $('#r-status').textContent = `${scene.label} · ${recipe.name} (${done + 1}/${total})`;
        const t0 = Date.now();
        const { jpeg, notes } = await camera.renderRecipe(recipe);
        const thumb = await saveJpeg(dir, name, jpeg, recipe);
        if (r) {
          const entry = manifest.renders[r.id];
          const key = renderKey(r);
          // Notes differ by photo (a DR400 recipe is capped at each RAW's own DR).
          if (!upToDate(entry, r)) manifest.renders[r.id] = { key, v: RENDER_VERSION, scenes: [scene.id], notes: { [scene.id]: notes } };
          else {
            if (!entry.scenes.includes(scene.id)) entry.scenes.push(scene.id);
            if (Array.isArray(entry.notes) || !entry.notes) entry.notes = {};
            entry.notes[scene.id] = notes;
          }
        }
        manifest.updated = new Date().toISOString().slice(0, 10);
        await saveManifest();
        done++;
        const last = $('#r-last');
        if (last.src) URL.revokeObjectURL(last.src);
        last.src = URL.createObjectURL(thumb);
        last.hidden = false;
        $('#r-bar').style.width = `${(done / total * 100).toFixed(1)}%`;
        const left = (Date.now() - started) / done * (total - done);
        log(`${scene.label} · ${recipe.name}: ${fmtTime(Date.now() - t0)}${notes.length ? ` (${notes.join('; ')})` : ''}`);
        $('#r-status').textContent = `${done}/${total} done · about ${fmtTime(left)} left`;
      }
    }
    log(stopping ? `Stopped after ${done} renders. Start again to carry on.` : `Done: ${done} renders in ${fmtTime(Date.now() - started)}.`, 'ok');
  } catch (e) {
    log(`${e.message}. ${done} renders saved; start again to carry on.`, 'err');
    if (e.kind === 'lost') { camera = null; $('#r-camera').textContent = 'Disconnected'; $('#r-connect').disabled = false; $('#r-connect').textContent = 'Connect camera'; }
  }
  finish();
});

function finish() {
  $('#r-stop').hidden = true;
  $('#r-status').textContent = '';
  ready();
}
