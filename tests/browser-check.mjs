// End-to-end check in headless Chrome, with navigator.usb replaced by a simulated camera.
// Usage: node tests/browser-check.mjs [outdir]
// Serves the repo itself, so the page can import tests/fake-camera.mjs.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { LIBRARY } from '../web/js/recipes.js';
import { POPULAR } from '../web/js/popular.js';
import { matchesFilters } from '../web/js/filter.js';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const OUT = resolve(process.argv[2] || join(tmpdir(), 'film-recipes-check'));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

// Camera renders are served from memory (filled by the render-page check below), never from
// web/samples/cam on disk, so the earlier checks always see simulated previews.
const camFiles = new Map();
const CAM = '/web/samples/cam/';

const server = createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url.startsWith(CAM)) {
    const f = camFiles.get(url.slice(CAM.length));
    if (!f) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': url.endsWith('.json') ? 'application/json' : 'image/jpeg' }).end(f);
    return;
  }
  const path = join(ROOT, url);
  if (!path.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(path.endsWith('/') ? join(path, 'index.html') : path);
    res.writeHead(200, { 'content-type': TYPES[extname(path) || '.html'] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(0);
const port = server.address().port;

// Installed before the page's own scripts: a fake WebUSB device wired to FakeCamera.
const FAKE_USB = `
(() => {
  const ready = import('/tests/fake-camera.mjs').then(m => { window.fakeCam = new m.FakeCamera({ model: 'X-T5' }); });
  const device = {
    productName: 'X-T5', vendorId: 0x04cb, productId: 0x02fc, configuration: null,
    async open() {}, async close() {},
    async selectConfiguration() {
      this.configuration = { interfaces: [{ interfaceNumber: 0, alternate: { interfaceClass: 6, endpoints: [
        { endpointNumber: 1, direction: 'in', type: 'bulk' }, { endpointNumber: 2, direction: 'out', type: 'bulk' },
        { endpointNumber: 3, direction: 'in', type: 'interrupt' }] } }] };
    },
    // Like macOS's ptpcamerad: the interface is held by someone else until window.heldUntil passes.
    async claimInterface() {
      await ready;
      if (Date.now() < (window.heldUntil || 0)) throw new DOMException('Unable to claim interface.', 'NetworkError');
    },
    async releaseInterface() {}, async clearHalt() {},
    async transferOut(ep, data) { await window.fakeCam.send(new Uint8Array(data)); return { status: 'ok', bytesWritten: data.length }; },
    async transferIn(ep, len) { const b = await window.fakeCam.receive(); return { status: 'ok', data: new DataView(b.buffer, b.byteOffset, b.byteLength) }; },
  };
  const usb = new EventTarget();
  usb.requestDevice = async () => device;
  usb.getDevices = async () => [device];
  Object.defineProperty(navigator, 'usb', { value: usb });
  window.confirm = () => true;
})();`;

const profile = await mkdtemp(join(tmpdir(), 'fr-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--window-size=1400,1000', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((ok, fail) => {
  let buf = '';
  chrome.stderr.on('data', d => { buf += d; const m = buf.match(/ws:\/\/\S+/); if (m) ok(m[0]); });
  setTimeout(() => fail(new Error('Chrome did not start')), 15000);
});

const browser = new WebSocket(wsUrl);
await new Promise(r => browser.addEventListener('open', r));
let id = 0;
const pending = new Map();
const listeners = [];
browser.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const { ok, fail } = pending.get(m.id); pending.delete(m.id); m.error ? fail(new Error(m.error.message)) : ok(m.result); }
  else listeners.forEach(l => l(m));
});
const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
  const i = ++id; pending.set(i, { ok, fail });
  browser.send(JSON.stringify({ id: i, method, params, sessionId }));
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
const errors = [];
listeners.push((m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
});
await S('Runtime.enable');
await S('Page.enable');
await S('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_USB });

const evaluate = async (expr) => {
  const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(expr, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await evaluate(expr)) return; await wait(100); }
  throw new Error(`timed out waiting for: ${expr}`);
}
await mkdir(OUT, { recursive: true });
async function shot(name, w = 1400, h = 1000, mobile = false) {
  await S('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
  await wait(300);
  const { data } = await S('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
}
const click = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent`);
const results = [];
const check = (name, cond, detail = '') => { results.push([cond ? 'PASS' : 'FAIL', name, detail]); };

try {
  await S('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await S('Page.navigate', { url: `http://localhost:${port}/web/` });
  await until(`document.querySelectorAll('.card').length > 0`);
  const BUILT_IN = [...POPULAR.map(r => ({ ...r, source: 'popular' })), ...LIBRARY.map(r => ({ ...r, source: 'built-in' }))];
  const expect = (f) => BUILT_IN.filter(r => matchesFilters(r, { q: '', film: '', source: 'all', type: '', tags: new Set(), ...f })).length;
  check('library renders', await evaluate(`document.querySelectorAll('.card').length`) === BUILT_IN.length);
  await until(`document.querySelectorAll('.card .ba:not(.loading)').length >= 8`, 30000);
  check('card previews render', await evaluate(`!document.querySelector('.ba.failed')`));
  await shot('1-library');

  // every film simulation's preview renders without error (one card per film, opened in detail)
  await evaluate(`[...document.querySelectorAll('.card')].find(c => c.textContent.includes('Kodak Tri-X 400')).click()`);
  await until(`document.querySelector('#d-preview .ba:not(.loading)')`, 20000);
  await evaluate(`{ const b = document.querySelector('#d-preview .ba'); b.style.setProperty('--split', '50%'); }`);
  await shot('1b-detail-bw');
  await evaluate(`document.querySelector('#detail').close()`);
  await evaluate(`[...document.querySelectorAll('.card')].find(c => c.textContent.includes('Cyan Tide')).click()`);
  await until(`document.querySelector('#d-preview .ba:not(.loading)')`, 20000);
  check('recipe uses its own sample photo', await evaluate(`document.querySelector('#d-preview .ba-before-img').src.includes('beach')`));
  await shot('1d-detail-beach');
  await evaluate(`document.querySelector('#detail').close()`);
  await evaluate(`[...document.querySelectorAll('.card')].find(c => c.textContent.includes('CineStill 800T')).click()`);
  await until(`document.querySelector('#d-preview .ba:not(.loading)')`, 20000);
  await shot('1c-detail-night');
  // switch the preview photo
  await evaluate(`[...document.querySelectorAll('.photo-pick')].find(b => b.textContent === 'Golden hour').click()`);
  await until(`document.querySelector('#d-preview .ba:not(.loading)')`, 20000);
  check('photo switch re-renders', await evaluate(`document.querySelector('#d-preview .ba-before-img').src.includes('golden')`));
  await evaluate(`document.querySelector('#detail').close()`);

  // filters
  await evaluate(`[...document.querySelectorAll('.chip')].find(c => c.textContent === 'Black & white').click()`);
  check('B&W filter', await evaluate(`document.querySelectorAll('.card').length`) === 10);
  await evaluate(`[...document.querySelectorAll('.chip')].find(c => c.textContent === 'All').click()`);
  await evaluate(`{ const s = document.querySelector('#search'); s.value = 'neon'; s.dispatchEvent(new Event('input')) }`);
  check('search', await evaluate(`document.querySelectorAll('.card').length`) === 1);
  await evaluate(`{ const s = document.querySelector('#search'); s.value = ''; s.dispatchEvent(new Event('input')) }`);
  const cards = () => evaluate(`document.querySelectorAll('.card').length`);
  const press = (label, sel = '.chip') => evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].find(c => c.textContent === ${JSON.stringify(label)}).click()`);
  check('count, unfiltered', await text('#count') === `${BUILT_IN.length} recipes`, await text('#count'));
  await press('Daylight', '#tag-chips .chip');
  const daylight = expect({ tags: new Set(['daylight']) });
  check('one tag', await cards() === daylight, `${await cards()} cards, expected ${daylight}`);
  check('count, filtered', await text('#count') === `Showing ${daylight} of ${BUILT_IN.length} recipes`, await text('#count'));
  await press('Warm', '#tag-chips .chip');
  const both = expect({ tags: new Set(['daylight', 'warm']) });
  await shot('1e-tags');
  check('two tags: recipes with both', await cards() === both && both < daylight, `${await cards()} cards, expected ${both}`);
  await press('Color');
  check('tags and colour together', await cards() === expect({ tags: new Set(['daylight', 'warm']), type: 'color' }));
  await press('Color');
  await press('Warm', '#tag-chips .chip');
  check('unpressing a tag', await cards() === daylight);
  await press('Clear', '#tag-chips .chip');
  check('clear', await cards() === BUILT_IN.length);
  await press('Night', '#tag-chips .chip');
  await press('All');
  check('All clears the tags', await cards() === BUILT_IN.length && !(await evaluate(`document.querySelector('#tag-chips [aria-pressed="true"]')`)));

  // connect while another program holds the camera: the page waits, then connects by itself
  await evaluate(`window.heldUntil = Date.now() + 2500`);
  await click('#btn-camera');
  await until(`document.querySelector('#r-title').textContent === 'Camera is busy'`);
  check('busy camera shows the waiting screen', (await text('#r-body')).includes('Waiting for the camera'));
  await shot('0-busy');
  await until(`!document.querySelector('#result').open`, 10000);
  await until(`[...document.querySelectorAll('#slots .nm')].every(n => n.textContent !== '…')`);
  check('connects and reads C1–C7', (await text('#camera-label')).includes('X-T5'), await text('#camera-label'));
  await shot('2-connected');

  // open a recipe, send to C3
  await evaluate(`[...document.querySelectorAll('.card')].find(c => c.textContent.includes('Monsoon')).click()`);
  await until(`document.querySelector('#detail').open`);
  await evaluate(`[...document.querySelectorAll('#d-slots button')][2].click()`);
  await shot('3-detail');
  await click('#d-send');
  await until(`document.querySelector('#r-title').textContent.startsWith('Sent')`, 30000);
  check('send reports success', (await text('#r-body')).includes('Every setting checked out'), await text('#r-body'));
  await shot('4-sent');
  check('camera holds the recipe', await evaluate(`window.fakeCam.slots[2].name`) === 'Monsoon');
  check('backup stored', await evaluate(`JSON.parse(localStorage.getItem('fr.backups')).length`) === 1);
  await until(`document.querySelectorAll('#slots .nm')[2].textContent === 'Monsoon'`);

  // undo
  await click('#r-undo');
  await until(`document.querySelector('#r-title').textContent === 'Restored'`, 30000);
  check('undo restores the old slot', await evaluate(`window.fakeCam.slots[2].name`) === 'Slot 3', await evaluate(`window.fakeCam.slots[2].name`));
  await evaluate(`document.querySelector('#result').close()`);

  // a recipe with settings that need doing by hand
  await evaluate(`document.querySelector('#detail').close()`);
  await evaluate(`[...document.querySelectorAll('.card')].find(c => c.textContent.includes('Kitchen Table')).click()`);
  await until(`document.querySelector('#detail').open`);
  check('hand-set notes shown before sending', (await text('#d-send-hint')).includes('DR Auto'));
  await evaluate(`document.querySelector('#detail').close()`);

  // paste → editor → save → appears in My recipes
  await click('#btn-paste');
  await evaluate(`document.querySelector('#p-text').value = ${JSON.stringify('Rainy Tram\nFilm Simulation: Classic Negative\nGrain Effect: Weak, Large\nColor Chrome Effect: Strong\nWhite Balance: 4600K, +2 Red & -3 Blue\nDynamic Range: DR400\nHighlight: -1\nShadow: +1.5\nColor: +2\nSharpness: -2\nNoise Reduction: -4\nClarity: -1')}`);
  await evaluate(`document.querySelector('#p-form').requestSubmit()`);
  await until(`document.querySelector('#editor').open`);
  check('paste fills the editor', await evaluate(`document.querySelector('#e-form').elements.namedItem('name').value`) === 'Rainy Tram' &&
    await evaluate(`document.querySelector('#e-form').elements.namedItem('kelvin').value`) === '4600');
  await shot('5-editor');
  await evaluate(`document.querySelector('#e-form').requestSubmit()`);
  await until(`document.querySelector('#detail').open && document.querySelector('#d-name').textContent === 'Rainy Tram'`);
  await evaluate(`document.querySelector('#detail').close()`);
  await evaluate(`[...document.querySelectorAll('.chip')].find(c => c.textContent === 'My recipes').click()`);
  check('saved to my recipes', await evaluate(`document.querySelectorAll('.card').length`) === 1);

  // share link round trip
  await evaluate(`document.querySelector('.card').click()`);
  const link = await evaluate(`(async () => { let t; navigator.clipboard.writeText = async (x) => { t = x; }; document.querySelector('#d-share').click(); await new Promise(r => setTimeout(r, 50)); return t; })()`);
  check('share link made', /#r=/.test(link || ''), link);
  await S('Page.navigate', { url: link.replace(/^https?:\/\/[^/]+/, `http://localhost:${port}`) });
  await until(`document.querySelector('#detail')?.open`);
  check('share link opens the recipe', await text('#d-name') === 'Rainy Tram');
  await evaluate(`document.querySelector('#detail').close()`);

  // mobile layout
  await shot('6-mobile', 390, 844, true);
  await evaluate(`document.querySelector('.card').click()`);
  await until(`document.querySelector('#detail').open`);
  await shot('7-mobile-detail', 390, 844, true);

  // ---- render previews on the (simulated) camera ----
  await S('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await S('Page.navigate', { url: `http://localhost:${port}/web/render.html` });
  await until(`window.fakeCam && document.querySelector('#r-connect')`);
  await evaluate(`(async () => {
    window.fakeCam.jpeg = new Uint8Array(await (await fetch('/web/samples/car.jpg')).arrayBuffer());
    const root = await navigator.storage.getDirectory();
    for await (const name of root.keys()) await root.removeEntry(name, { recursive: true });
    window.showDirectoryPicker = async () => root;
  })()`);
  await click('#r-connect');
  await until(`document.querySelector('#r-camera').textContent.includes('connected')`);
  await evaluate(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(2 * 1024 * 1024).fill(7)], 'DSCF0367.RAF'));
    const input = document.querySelector('#r-files');
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
  })()`);
  check('RAW file named after its scene', await evaluate(`document.querySelector('.scene input').value`) === 'shophouse');
  await click('#r-folder');
  await until(`!document.querySelector('#r-start').disabled`);
  await click('#r-start');
  await until(`document.querySelector('#r-log').textContent.includes('Done:')`, 120000);
  const nRecipes = await evaluate(`import('/web/js/popular.js').then(async p => p.POPULAR.length + (await import('/web/js/recipes.js')).LIBRARY.length)`);
  check('every recipe rendered once, plus the before', await evaluate(`window.fakeCam.renders.length`) === nRecipes + 1);
  await shot('8-render-page');
  await click('#r-start');
  await until(`document.querySelector('#r-log').textContent.includes('already rendered')`);
  check('a second run skips finished renders', await evaluate(`window.fakeCam.renders.length`) === nRecipes + 1);

  // Hand the output to the server, then check the site uses it.
  const files = await evaluate(`(async () => {
    const out = {};
    const walk = async (dir, prefix) => {
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') await walk(h, prefix + name + '/');
        else { const b = new Uint8Array(await (await h.getFile()).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); out[prefix + name] = btoa(s); }
      }
    };
    await walk(await navigator.storage.getDirectory(), '');
    return out;
  })()`);
  for (const [k, v] of Object.entries(files)) camFiles.set(k, Buffer.from(v, 'base64'));
  const manifest = JSON.parse(camFiles.get('manifest.json'));
  check('manifest lists the scene and every recipe', manifest.scenes[0]?.id === 'shophouse' && Object.keys(manifest.renders).length === nRecipes);
  check('images and thumbnails saved', camFiles.has('shophouse/before.jpg') && camFiles.has('shophouse/before-s.jpg') && camFiles.has('shophouse/kodak-portra-400-v2-s.jpg'));

  await S('Page.navigate', { url: `http://localhost:${port}/web/` });
  await until(`document.querySelectorAll('.card .ba:not(.loading)').length >= 8`, 30000);
  check('published recipes show the camera renders', await evaluate(`[...document.querySelectorAll('.card')].find(c => c.textContent.includes('Kodak Gold 200')).querySelector('.ba-after-img').src.endsWith('/samples/cam/shophouse/kodak-gold-200-s.jpg')`));
  check('a recipe with no render is simulated', await evaluate(`[...document.querySelectorAll('.card')].find(c => c.textContent.includes('Rainy Tram')).querySelector('.ba-after-img').src.startsWith('blob:')`));
  check('no card failed', await evaluate(`!document.querySelector('.ba.failed')`));
  await shot('9-library-camera');
  await evaluate(`[...document.querySelectorAll('.card')].find(c => c.textContent.includes('Kodak Portra 400 v2')).click()`);
  await until(`document.querySelector('#d-preview .ba:not(.loading)')`, 20000);
  check('detail says it is the camera\'s own JPEG', (await text('#d-approx')).includes('Rendered by a Fujifilm X-T5'));
  check('detail offers the camera scenes', await evaluate(`[...document.querySelectorAll('.photo-pick')].map(b => b.textContent).join()`) === 'Shophouses,+Your photo');
  await shot('9b-detail-camera');
} catch (e) {
  results.push(['FAIL', 'script', e.message]);
} finally {
  for (const r of results) console.log(r.filter(Boolean).join('  '));
  console.log(errors.length ? `Page errors:\n${errors.join('\n')}` : 'No page errors');
  console.log(`Screenshots: ${OUT}`);
  browser.close();
  chrome.kill();
  server.close();
  process.exitCode = results.some(r => r[0] === 'FAIL') || errors.length ? 1 : 0;
}
