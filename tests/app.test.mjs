import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROP, recipeToWrites, propsToRecipe, normalizeRecipe, readU16, readI16, packString, unpackString,
  recipeToText, slotName, DEFAULT_RECIPE, recipeToProfile, renderKey, NEUTRAL_RECIPE, rafDynamicRange,
} from '../web/js/fuji.js';
import { parseRecipeText } from '../web/js/parse.js';
import { PTPSession, FujiCamera } from '../web/js/camera.js';
import { LIBRARY } from '../web/js/recipes.js';
import { POPULAR } from '../web/js/popular.js';
import { matchesFilters, tagCounts } from '../web/js/filter.js';
import { typicalExposure, defaultSample, SAMPLES } from '../web/js/preview.js';
import { FakeCamera } from './fake-camera.mjs';

const pick = (r, keys) => Object.fromEntries(keys.map(k => [k, r[k]]));
const EDITABLE = ['film', 'grain', 'colorChrome', 'colorChromeBlue', 'smoothSkin', 'wb', 'wbRed', 'wbBlue', 'dr',
  'highlight', 'shadow', 'sharpness', 'nr', 'clarity'];

async function connect(opts) {
  const fake = new FakeCamera(opts);
  const cam = new FujiCamera(new PTPSession(fake));
  await cam.start();
  return { fake, cam };
}

test('exposure ranges are read as their midpoint', () => {
  assert.equal(typicalExposure('+1/3 to +1'), 2 / 3);
  assert.equal(typicalExposure('0 to +2/3 (typically)'), 1 / 3);
  assert.equal(typicalExposure('−1 to −1/3'), -2 / 3);
  assert.ok(Math.abs(typicalExposure('+1/3 to +1 1/3') - 5 / 6) < 1e-9);
  assert.equal(typicalExposure(''), 0);
});

test('popular recipes are credited and every one has a preview photo', () => {
  for (const r of POPULAR) {
    assert.match(r.url, /^https:\/\/fujixweekly\.com\//, r.id);
    assert.ok(r.by && r.description, r.id);
    assert.ok(SAMPLES.some(s => s.id === defaultSample(r)), r.id);
  }
});

test('library recipes are already valid (normalizing changes nothing)', () => {
  const ids = new Set();
  for (const r of [...POPULAR, ...LIBRARY]) {
    assert.ok(!ids.has(r.id), `duplicate id ${r.id}`);
    ids.add(r.id);
    const n = normalizeRecipe(r);
    for (const k of Object.keys(DEFAULT_RECIPE)) {
      if (k in r) assert.deepEqual(n[k], typeof DEFAULT_RECIPE[k] === 'string' ? String(r[k]) : r[k], `${r.id}.${k}`);
    }
  }
});

test('encodes the documented values', () => {
  const { writes } = recipeToWrites({
    film: 'classic-chrome', grain: 'weak-large', colorChrome: 'strong', colorChromeBlue: 'weak',
    wb: 'kelvin', kelvin: 5500, wbRed: 2, wbBlue: -4, dr: '400',
    highlight: -1.5, shadow: 0.5, color: 2, sharpness: -2, nr: -4, clarity: -3,
  });
  const by = new Map(writes.map(w => [w.prop, w.bytes]));
  assert.equal(readU16(by.get(PROP.FILM)), 0x0B);
  assert.equal(readU16(by.get(PROP.GRAIN)), 4);
  assert.equal(readU16(by.get(PROP.COLOR_CHROME)), 3);
  assert.equal(readU16(by.get(PROP.COLOR_CHROME_BLUE)), 2);
  assert.equal(readU16(by.get(PROP.WB)), 0x8007);
  assert.equal(readU16(by.get(PROP.WB_KELVIN)), 5500);
  assert.equal(readI16(by.get(PROP.WB_RED)), 2);
  assert.equal(readI16(by.get(PROP.WB_BLUE)), -4);
  assert.equal(readU16(by.get(PROP.DYNAMIC_RANGE)), 400);
  assert.equal(readI16(by.get(PROP.HIGHLIGHT)), -15);
  assert.equal(readI16(by.get(PROP.SHADOW)), 5);
  assert.equal(readI16(by.get(PROP.COLOR)), 20);
  assert.equal(readI16(by.get(PROP.SHARPNESS)), -20);
  assert.equal(readU16(by.get(PROP.NR)), 0x8000);
  assert.equal(readI16(by.get(PROP.CLARITY)), -30);
  // colour temperature goes straight after the WB mode
  const order = writes.map(w => w.prop);
  assert.equal(order.indexOf(PROP.WB_KELVIN), order.indexOf(PROP.WB) + 1);
});

test('monochrome: no Color write, toning written; colour: no toning', () => {
  const mono = recipeToWrites({ film: 'acros', monoWC: 3 }).writes.map(w => w.prop);
  assert.ok(!mono.includes(PROP.COLOR));
  assert.ok(mono.includes(PROP.MONO_WC));
  const col = recipeToWrites({ film: 'provia' }).writes.map(w => w.prop);
  assert.ok(col.includes(PROP.COLOR));
  assert.ok(!col.includes(PROP.MONO_WC));
});

test('settings the camera cannot take are reported, not guessed', () => {
  const { writes, notes } = recipeToWrites({ dr: 'auto', wb: 'auto-white' });
  assert.ok(!writes.some(w => w.prop === PROP.DYNAMIC_RANGE));
  assert.equal(readU16(writes.find(w => w.prop === PROP.WB).bytes), 0x0002);
  assert.equal(notes.length, 2);
});

test('PTP strings round-trip', () => {
  for (const s of ['', 'A', 'Harbour Light', 'x'.repeat(25)]) assert.equal(unpackString(packString(s)), s);
  assert.equal(slotName('Café — Noir ✨'), 'Cafe  Noir');
  assert.equal(slotName('x'.repeat(40)).length, 25);
});

test('every library recipe writes to a camera and reads back the same', async () => {
  const { cam, fake } = await connect();
  for (const [i, recipe] of LIBRARY.entries()) {
    const slot = (i % 7) + 1;
    const res = await cam.writeRecipe(slot, recipe);
    const r = normalizeRecipe(recipe);
    const expectProblems = r.film.startsWith('acros') || r.film.startsWith('monochrome')
      ? [r.monoWC, r.monoMG].filter(v => v === 0).length : 0;
    // toning 0 is refused on a slot that already holds 0, which is fine: it reads back right.
    assert.equal(res.problems.length, 0, `${recipe.id}: ${res.problems.join('; ')} (${expectProblems})`);
    const back = await cam.readSlot(slot);
    assert.equal(back.name, slotName(recipe.name));
    const got = propsToRecipe(back.name, back.props);
    // DR Auto and Auto (White Priority) can't be written over USB yet, so they aren't compared.
    const keys = EDITABLE.filter(k => !(k === 'dr' && r.dr === 'auto') && !(k === 'wb' && r.wb === 'auto-white'));
    if (!r.film.startsWith('acros') && !r.film.startsWith('mono') && r.film !== 'sepia') keys.push('color');
    else keys.push('monoWC', 'monoMG');
    if (r.wb === 'kelvin') keys.push('kelvin');
    assert.deepEqual(pick(got, keys), pick(r, keys), recipe.id);
  }
  assert.equal(fake.slot, 1, 'the selected slot is put back afterwards');
});

test('a write returns a backup that restores the slot exactly', async () => {
  const { cam, fake } = await connect();
  await cam.writeRecipe(3, LIBRARY.find(r => r.id === 'monsoon'));
  const before = structuredClone([...fake.slots[2].props]);
  const beforeName = fake.slots[2].name;
  const res = await cam.writeRecipe(3, LIBRARY.find(r => r.id === 'charcoal'));
  assert.notEqual(fake.slots[2].name, beforeName);
  const restored = await cam.restoreSlot(res.backup);
  assert.deepEqual(restored.problems, []);
  assert.equal(fake.slots[2].name, beforeName);
  assert.deepEqual([...fake.slots[2].props], before);
});

test('toning left on a slot by an earlier recipe is reported when it cannot be cleared', async () => {
  const { cam } = await connect();
  await cam.writeRecipe(2, { name: 'warm', film: 'acros', monoWC: 4 });
  const res = await cam.writeRecipe(2, { name: 'neutral', film: 'acros', monoWC: 0 });
  assert.equal(res.problems.length, 1);
  assert.match(res.problems[0], /warm\/cool/);
});

test('a film the camera lacks is reported', async () => {
  const fake = new FakeCamera();
  const cam = new FujiCamera(new PTPSession(fake));
  await cam.start();
  const realSet = fake.set.bind(fake);
  fake.set = (prop, bytes, tid) => (prop === PROP.FILM && readU16(bytes) === 0x14
    ? (fake.respond(0x201C, tid)) : realSet(prop, bytes, tid));
  const res = await cam.writeRecipe(1, { name: 'r', film: 'reala-ace' });
  assert.equal(res.problems.length, 1);
  assert.match(res.problems[0], /Film simulation.*refused/);
});

test('cameras without custom slots over USB are detected', async () => {
  const { cam } = await connect({ supportsSlots: false });
  assert.equal(cam.supportsSlots, false);
});

test('a session left open by an earlier page is closed and reopened', async () => {
  const fake = new FakeCamera();
  fake.sessionOpen = true;
  const cam = new FujiCamera(new PTPSession(fake));
  await cam.start();
  assert.equal(cam.model, 'X-T5');
});

test('parses blog-style recipe text', () => {
  const { recipe, unrecognized } = parseRecipeText(`My Test Recipe
Classic Negative
Dynamic Range: DR400
Highlight: -1.5
Shadow: +1
Color: +3
Noise Reduction: -4
Sharpening: -2
Clarity: -3
Grain Effect: Strong, Large
Color Chrome Effect: Strong
Color Chrome FX Blue: Weak
White Balance: 4800K, +3 Red & -5 Blue
ISO: Auto, up to ISO 6400
Exposure Compensation: +1/3 to +2/3 (typically)`);
  assert.deepEqual(unrecognized, []);
  assert.deepEqual(pick(recipe, ['name', 'film', 'dr', 'highlight', 'shadow', 'color', 'nr', 'sharpness', 'clarity',
    'grain', 'colorChrome', 'colorChromeBlue', 'wb', 'kelvin', 'wbRed', 'wbBlue', 'iso', 'exposure']), {
    name: 'My Test Recipe', film: 'classic-neg', dr: '400', highlight: -1.5, shadow: 1, color: 3, nr: -4,
    sharpness: -2, clarity: -3, grain: 'strong-large', colorChrome: 'strong', colorChromeBlue: 'weak',
    wb: 'kelvin', kelvin: 4800, wbRed: 3, wbBlue: -5, iso: 'Auto, up to ISO 6400',
    exposure: '+1/3 to +2/3 (typically)',
  });
});

test('parses other common spellings', () => {
  const a = parseRecipeText('Film Simulation: Acros+R\nTone Curve: +1H & +1.5S\nGrain: Weak\nWhite Balance: Auto White Priority, 0 Red & 0 Blue\nDynamic Range: DR-Auto\nToning: WC +2, MG -1').recipe;
  assert.deepEqual(pick(a, ['film', 'highlight', 'shadow', 'grain', 'wb', 'dr', 'monoWC', 'monoMG']),
    { film: 'acros-r', highlight: 1, shadow: 1.5, grain: 'weak-small', wb: 'auto-white', dr: 'auto', monoWC: 2, monoMG: -1 });
  const b = parseRecipeText('Film Simulation: Eterna Bleach Bypass\nWhite Balance: Fluorescent 3, -2 Red & +4 Blue\nSharpness: −1').recipe;
  assert.deepEqual(pick(b, ['film', 'wb', 'wbRed', 'wbBlue', 'sharpness']),
    { film: 'eterna-bleach', wb: 'fluorescent-3', wbRed: -2, wbBlue: 4, sharpness: -1 });
  const c = parseRecipeText('Film Simulation: Monochrome+Ye\nWhite Balance: Daylight, +1 R, -2 B').recipe;
  assert.deepEqual(pick(c, ['film', 'wb', 'wbRed', 'wbBlue']), { film: 'monochrome-ye', wb: 'daylight', wbRed: 1, wbBlue: -2 });
});

test('recipe text round-trips through the parser', () => {
  for (const r of LIBRARY) {
    const back = parseRecipeText(recipeToText(r));
    assert.deepEqual(back.unrecognized, [], r.id);
    const n = normalizeRecipe(r);
    const keys = [...EDITABLE, 'name', 'iso', 'exposure', n.wb === 'kelvin' ? 'kelvin' : 'wb'];
    if (n.film.startsWith('acros') || n.film.startsWith('mono')) { if (n.monoWC || n.monoMG) keys.push('monoWC', 'monoMG'); }
    else keys.push('color');
    assert.deepEqual(pick(back.recipe, keys), pick(n, keys), r.id);
  }
});

// ---- RAW conversion on the camera ----

test('a RAF renders with each recipe; the settings land in the right D185 fields', async () => {
  const { cam, fake } = await connect();
  assert.ok(cam.supportsRawConversion);
  const raf = new Uint8Array(3 * 1024 * 1024 + 7).fill(9);
  const base = await cam.loadRaf(raf);
  assert.equal(base.length, 625);
  assert.equal(fake.raf.length, raf.length, 'the whole file arrived');

  const portra = POPULAR.find(r => r.id === 'kodak-portra-400-v2');
  const { jpeg, notes } = await cam.renderRecipe(portra);
  assert.deepEqual([...jpeg], [0xFF, 0xD8, 0xFF, 0xD9]);
  assert.equal(fake.objects.size, 0, 'the render is deleted from the camera after download');
  const f = fake.renders.at(-1);
  const r = normalizeRecipe(portra);
  assert.equal(f[8], 11, 'film: Classic Chrome');
  assert.equal(f[16], r.highlight * 10);
  assert.equal(f[17], r.shadow * 10);
  assert.equal(f[18], r.color * 10);
  assert.equal(f[13], r.wbRed);
  assert.equal(f[14], r.wbBlue);
  assert.equal(f[4], Math.round(Math.round(typicalExposure(r.exposure) * 3) * 1000 / 3), 'exposure in 1/3 stops');
  assert.equal(f[6], 100, 'DR400 capped: the test RAF has no DR tag, so DR100 is assumed');
  assert.deepEqual(notes, ['DR400 shown as DR100, the most this RAW file allows']);

  // Every recipe produces a profile the camera takes.
  for (const rec of [...LIBRARY, ...POPULAR, NEUTRAL_RECIPE]) await cam.renderRecipe(rec);
  assert.equal(fake.renders.length, 2 + LIBRARY.length + POPULAR.length);
  const neutral = fake.renders.at(-1);
  assert.deepEqual([neutral[8], neutral[9], neutral[10], neutral[16], neutral[17], neutral[18], neutral[4]], [1, 1, 1, 0, 0, 0, 0]);
});

test('render notes: B&W skips Color and flags toning; unwritable WB is shown as Auto', () => {
  const base = new FakeCamera().baseProfile();
  const v = (p) => { const d = new DataView(p.buffer); const off = 625 - 29 * 4; return (i) => d.getInt32(off + i * 4, true); };
  const bw = recipeToProfile({ film: 'acros-r', color: 3, monoWC: 2, monoMG: 0 }, base);
  assert.equal(v(bw.profile)(18), 0, 'Color untouched on B&W');
  assert.deepEqual(bw.notes, ['monochromatic toning added afterwards']);
  const awp = recipeToProfile({ wb: 'auto-white', dr: 'auto' }, base);
  assert.equal(v(awp.profile)(12), 2);
  assert.equal(awp.notes.length, 2);
  assert.throws(() => recipeToProfile({}, new Uint8Array(40)));
});

test('render keys: same settings, same key; any visible change, new key', () => {
  const r = POPULAR[0];
  assert.equal(renderKey(r), renderKey({ ...r, name: 'Copy', description: 'x', tags: [] }));
  assert.notEqual(renderKey(r), renderKey({ ...r, shadow: r.shadow + 1 }));
  assert.notEqual(renderKey(r), renderKey({ ...r, exposure: '+1' }));
  assert.equal(renderKey({ film: 'acros', color: 2 }), renderKey({ film: 'acros', color: -1 }), 'Color does nothing on B&W');
  const keys = new Set([...LIBRARY, ...POPULAR].map(renderKey));
  assert.equal(keys.size, LIBRARY.length + POPULAR.length, 'every published recipe renders differently');
});

// A RAF-like buffer: the RAF header, then a FUJIFILM maker note whose IFD holds tag 0x1403.
function fakeRaf(dr) {
  const b = new Uint8Array(4096);
  b.set(new TextEncoder().encode('FUJIFILMCCD-RAW 0201'), 0);
  const at = 1000;
  b.set(new TextEncoder().encode('FUJIFILM'), at);
  const v = new DataView(b.buffer);
  v.setUint32(at + 8, 12, true);
  v.setUint16(at + 12, 2, true);
  v.setUint16(at + 14, 0x1402, true); v.setUint16(at + 16, 3, true); v.setUint32(at + 18, 1, true); v.setUint16(at + 22, 7, true);
  v.setUint16(at + 26, 0x1403, true); v.setUint16(at + 28, 3, true); v.setUint32(at + 30, 1, true); v.setUint16(at + 34, dr, true);
  return b;
}

test('the RAF\'s shooting DR is read and no recipe is rendered past it', async () => {
  assert.equal(rafDynamicRange(fakeRaf(400)), 400);
  assert.equal(rafDynamicRange(fakeRaf(200)), 200);
  assert.equal(rafDynamicRange(new Uint8Array(4096)), null);
  const base = new FakeCamera().baseProfile();
  const field = (p, i) => new DataView(p.buffer).getInt32(625 - 29 * 4 + i * 4, true);
  for (const [maxDr, dr, want] of [[100, '400', 100], [200, '400', 200], [400, '400', 400], [100, '200', 100], [400, '200', 200], [100, '100', 100]]) {
    assert.equal(field(recipeToProfile({ dr }, base, { maxDr }).profile, 6), want, `DR${dr} on a DR${maxDr} RAF`);
  }
  const { cam, fake } = await connect();
  await cam.loadRaf(fakeRaf(400));
  await cam.renderRecipe(POPULAR.find(r => r.id === 'kodak-portra-400-v2'));
  assert.equal(fake.renders.at(-1)[6], 400, 'a DR400 RAF renders DR400 recipes at DR400');
});

test('filters: every selected tag, with source, colour and search', () => {
  const f = (o) => ({ q: '', film: '', source: 'all', type: '', tags: new Set(), ...o });
  const night = { name: 'A', film: 'classic-neg', tags: ['color', 'night', 'portrait'], source: 'mine' };
  const day = { name: 'B', film: 'provia', tags: ['color', 'daylight', 'portrait'], source: 'popular' };
  const mono = { name: 'C', film: 'acros', tags: ['bw', 'night'], source: 'mine' };
  const all = [night, day, mono];
  const names = (o) => all.filter(r => matchesFilters(r, f(o))).map(r => r.name).join('');
  assert.equal(names({}), 'ABC', 'no filter shows everything');
  assert.equal(names({ tags: new Set(['night']) }), 'AC');
  assert.equal(names({ tags: new Set(['night', 'portrait']) }), 'A', 'several tags: only recipes with all of them');
  assert.equal(names({ tags: new Set(['night']), type: 'bw' }), 'C');
  assert.equal(names({ tags: new Set(['portrait']), source: 'mine' }), 'A');
  assert.equal(names({ source: 'popular' }), 'B');
  assert.equal(names({ q: 'daylight' }), 'B', 'search still finds tags');
  assert.equal(names({ tags: new Set(['sunset']) }), '');
});

test('tag buttons: every tag in use, most used first, without color and bw', () => {
  const counts = tagCounts([
    { tags: ['color', 'night', 'warm'] }, { tags: ['color', 'night', 'night'] }, { tags: ['bw', 'cool'] }, {},
  ]);
  assert.deepEqual(counts, [['night', 2], ['cool', 1], ['warm', 1]]);
  assert.ok(tagCounts([...POPULAR, ...LIBRARY]).some(([t]) => t === 'daylight'));
});
