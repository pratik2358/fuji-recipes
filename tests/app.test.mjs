import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROP, recipeToWrites, propsToRecipe, normalizeRecipe, readU16, readI16, packString, unpackString,
  recipeToText, slotName, DEFAULT_RECIPE,
} from '../web/js/fuji.js';
import { parseRecipeText } from '../web/js/parse.js';
import { PTPSession, FujiCamera } from '../web/js/camera.js';
import { LIBRARY } from '../web/js/recipes.js';
import { POPULAR } from '../web/js/popular.js';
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
    const keys = EDITABLE.filter(k => !(k === 'dr' && r.dr === 'auto'));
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
