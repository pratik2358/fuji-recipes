// A simulated Fujifilm camera on the far side of a PTP pipe, for tests.
// It answers the same PTP transactions the app sends, keeps 7 custom slots, and
// mimics behaviour seen on real cameras:
//   - color temperature (D19C) is refused unless WB is in K mode
//   - Color (D19F) is refused on monochrome films
//   - monochromatic toning (D193/D194) refuses 0
//   - replies are split into 512-byte USB packets, with a zero-length packet after
//     a reply that is an exact multiple of 512
//   - RAW conversion: a RAF uploaded with 0x900C/0x900D, settings in D185 (625 bytes,
//     29 int32 fields at the end), D183 = 0 starts a render, the JPEG appears as an
//     object. `renders` records the D185 fields of each render.

import { PROP, SLOT_PROPS, u16, i16, packString, unpackString, readU16, FILMS } from '../web/js/fuji.js';

const MONO_CODES = new Set(FILMS.filter(f => f.mono).map(f => f.code));

function header(len, type, code, tid) {
  const b = new Uint8Array(len);
  const v = new DataView(b.buffer);
  v.setUint32(0, len, true); v.setUint16(4, type, true); v.setUint16(6, code, true); v.setUint32(8, tid, true);
  return b;
}

export class FakeCamera {
  constructor({ model = 'X-T5', supportsSlots = true, jpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xD9]) } = {}) {
    this.model = model;
    this.supportsSlots = supportsSlots;
    this.jpeg = jpeg;      // what a render returns
    this.raf = null;
    this.rawProfile = null;
    this.objects = new Map();
    this.renders = [];
    this.sessionOpen = false;
    this.slot = 1;
    this.slots = [];
    for (let s = 1; s <= 7; s++) {
      const props = new Map();
      for (const p of SLOT_PROPS) props.set(p, u16(0));
      props.set(PROP.IMAGE_SIZE, u16(7)); props.set(PROP.IMAGE_QUALITY, u16(4));
      props.set(PROP.DYNAMIC_RANGE, u16(100)); props.set(PROP.FILM, u16(1));
      props.set(PROP.MONO_WC, i16(0)); props.set(PROP.MONO_MG, i16(0));
      for (const p of [PROP.GRAIN, PROP.COLOR_CHROME, PROP.COLOR_CHROME_BLUE, PROP.SMOOTH_SKIN]) props.set(p, u16(1));
      props.set(PROP.WB, u16(2)); props.set(PROP.WB_KELVIN, u16(6500));
      props.set(PROP.NR, u16(0x2000)); props.set(PROP.LONG_EXP_NR, u16(1));
      props.set(PROP.COLOR_SPACE, u16(1)); props.set(PROP.UNKNOWN_D1A5, u16(7));
      this.slots.push({ name: `Slot ${s}`, props });
    }
    this.out = [];       // packets waiting for the host to read
    this.pending = null; // command waiting for its data phase
    this.log = [];       // [op, prop, value bytes, response]
  }

  // --- pipe interface used by PTPSession ---
  async send(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const type = v.getUint16(4, true), code = v.getUint16(6, true), tid = v.getUint32(8, true);
    if (type === 1) {
      const params = [];
      for (let o = 12; o + 4 <= bytes.length; o += 4) params.push(v.getUint32(o, true));
      if (code === 0x1016 || code === 0x900C || code === 0x900D) { this.pending = { code, tid, params }; return; }
      this.handle(code, tid, params, null);
    } else if (type === 2) {
      const p = this.pending; this.pending = null;
      this.handle(p.code, p.tid, p.params, bytes.slice(12));
    }
  }

  async receive() {
    if (!this.out.length) throw new Error('fake camera: nothing to read (host is out of step)');
    return this.out.shift();
  }

  // --- camera side ---
  queue(container) {
    for (let o = 0; o < container.length; o += 512) this.out.push(container.slice(o, o + 512));
    if (container.length % 512 === 0) this.out.push(new Uint8Array(0));
  }
  respond(code, tid) { this.queue(header(12, 3, code, tid)); }
  data(op, tid, payload) {
    const b = header(12 + payload.length, 2, op, tid); b.set(payload, 12); this.queue(b);
  }

  handle(op, tid, params, data) {
    if (op === 0x1002) {
      if (this.sessionOpen) return this.respond(0x201E, tid);
      this.sessionOpen = true; return this.respond(0x2001, tid);
    }
    if (op === 0x1003) { this.sessionOpen = false; return this.respond(0x2001, tid); }
    if (!this.sessionOpen) return this.respond(0x2003, tid);
    if (op === 0x1001) return this.deviceInfo(tid);
    if (op === 0x900C) {
      const fmt = new DataView(data.buffer, data.byteOffset).getUint16(4, true);
      this.rafExpected = fmt === 0xF802; return this.respond(this.rafExpected ? 0x2001 : 0x2002, tid);
    }
    if (op === 0x900D) {
      if (!this.rafExpected) return this.respond(0x2002, tid);
      this.raf = data; this.rawProfile = this.baseProfile();
      return this.respond(0x2001, tid);
    }
    if (op === 0x1007) {
      const b = new Uint8Array(4 + this.objects.size * 4); const v = new DataView(b.buffer);
      v.setUint32(0, this.objects.size, true); [...this.objects.keys()].forEach((h, i) => v.setUint32(4 + i * 4, h, true));
      this.data(op, tid, b); return this.respond(0x2001, tid);
    }
    if (op === 0x1009) {
      const o = this.objects.get(params[0]);
      if (!o) return this.respond(0x2009, tid);
      this.data(op, tid, o); return this.respond(0x2001, tid);
    }
    if (op === 0x100B) { this.objects.delete(params[0]); return this.respond(0x2001, tid); }
    if (op === 0x1015 && params[0] === 0xD185) {
      if (!this.rawProfile) return this.respond(0x2002, tid);
      this.data(op, tid, this.rawProfile); return this.respond(0x2001, tid);
    }
    if (op === 0x1016 && params[0] === 0xD185) {
      if (!this.raf || data.length !== 625) return this.respond(0x201C, tid);
      this.rawProfile = data.slice(); return this.respond(0x2001, tid);
    }
    if (op === 0x1016 && params[0] === 0xD183) {
      if (!this.raf) return this.respond(0x2002, tid);
      const v = new DataView(this.rawProfile.buffer, this.rawProfile.byteOffset);
      const n = v.getUint16(0, true), off = 625 - n * 4;
      this.renders.push(Array.from({ length: n }, (_, i) => v.getInt32(off + i * 4, true)));
      this.objects.set(0x1000 + this.renders.length, this.jpeg);
      return this.respond(0x2001, tid);
    }
    if (op === 0x1015) return this.get(params[0], tid);
    if (op === 0x1016) return this.set(params[0], data, tid);
    return this.respond(0x2005, tid);
  }

  // A D185 block like the X100VI's: 625 bytes, field count first, "as shot" sentinels.
  baseProfile() {
    const b = new Uint8Array(625); const v = new DataView(b.buffer);
    const n = 29; v.setUint16(0, n, true);
    const off = 625 - n * 4;
    for (let i = 0; i < n; i++) v.setInt32(off + i * 4, 0, true);
    v.setInt32(off + 20 * 4, 0x8000, true);
    v.setInt32(off + 8 * 4, 1, true);
    return b;
  }

  deviceInfo(tid) {
    const parts = [];
    const u16a = (arr) => { const b = new Uint8Array(4 + arr.length * 2); const v = new DataView(b.buffer); v.setUint32(0, arr.length, true); arr.forEach((x, i) => v.setUint16(4 + i * 2, x, true)); return b; };
    parts.push(new Uint8Array([100, 0]), new Uint8Array([14, 0, 0, 0]), new Uint8Array([100, 0]), packString(''), new Uint8Array([0, 0]));
    parts.push(u16a([0x1001, 0x1002, 0x1003, 0x1015, 0x1016]), u16a([]));
    const props = [0xD001, 0xD002];
    if (this.supportsSlots) props.push(PROP.SLOT, PROP.NAME, ...SLOT_PROPS, 0xD183, 0xD185);
    parts.push(u16a(props), u16a([]), u16a([]));
    parts.push(packString('FUJIFILM'), packString(this.model), packString('1.00'), packString('1234'));
    const len = parts.reduce((s, p) => s + p.length, 0);
    const all = new Uint8Array(len); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    this.data(0x1001, tid, all);
    this.respond(0x2001, tid);
  }

  get(prop, tid) {
    if (!this.supportsSlots && prop >= PROP.SLOT && prop <= PROP.UNKNOWN_D1A5) return this.respond(0x200A, tid);
    let v;
    if (prop === PROP.SLOT) v = u16(this.slot);
    else if (prop === PROP.NAME) v = packString(this.slots[this.slot - 1].name);
    else v = this.slots[this.slot - 1].props.get(prop);
    if (!v) return this.respond(0x200A, tid);
    this.data(0x1015, tid, v);
    this.respond(0x2001, tid);
  }

  set(prop, bytes, tid) {
    const reply = (code) => { this.log.push([0x1016, prop, bytes, code]); this.respond(code, tid); };
    if (!this.supportsSlots && prop >= PROP.SLOT && prop <= PROP.UNKNOWN_D1A5) return reply(0x200A);
    if (prop === PROP.SLOT) {
      const s = readU16(bytes);
      if (s < 1 || s > 7) return reply(0x201C);
      this.slot = s; return reply(0x2001);
    }
    const slot = this.slots[this.slot - 1];
    if (prop === PROP.NAME) { slot.name = unpackString(bytes); return reply(0x2001); }
    if (!slot.props.has(prop)) return reply(0x200A);
    const film = readU16(slot.props.get(PROP.FILM));
    if (prop === PROP.WB_KELVIN && readU16(slot.props.get(PROP.WB)) !== 0x8007) return reply(0x201C);
    if (prop === PROP.COLOR && MONO_CODES.has(film)) return reply(0x201C);
    if ((prop === PROP.MONO_WC || prop === PROP.MONO_MG) && (!MONO_CODES.has(film) || readU16(bytes) === 0)) return reply(0x201C);
    slot.props.set(prop, bytes.slice());
    reply(0x2001);
  }
}
