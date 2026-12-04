// Talking to a Fujifilm camera over USB: PTP (ISO 15740) carried over WebUSB bulk transfers.
//
// The camera must be in the USB mode X RAW STUDIO uses
// ("USB RAW CONV./BACKUP RESTORE" in Connection Setting → PC Connection Mode).

import {
  PROP, SLOT_PROPS, PROP_LABEL, FILMS, wbById, readU16, packString, unpackString, recipeToWrites, slotName,
  recipeToProfile, rafDynamicRange, u16,
} from './fuji.js';

export const FUJI_VENDOR_ID = 0x04CB;

const OP = {
  GetDeviceInfo: 0x1001,
  OpenSession: 0x1002,
  CloseSession: 0x1003,
  GetObjectHandles: 0x1007,
  GetObject: 0x1009,
  DeleteObject: 0x100B,
  GetDevicePropValue: 0x1015,
  SetDevicePropValue: 0x1016,
  // Fujifilm's own upload commands, used for RAW conversion
  FujiSendObjectInfo: 0x900C,
  FujiSendObject2: 0x900D,
};
const RAW_PROFILE = 0xD185;   // RAW conversion settings
const RAW_START = 0xD183;     // write 0 to start a conversion
const RC = { OK: 0x2001, SessionAlreadyOpen: 0x201E };
const RC_NAMES = {
  0x2001: 'OK', 0x2002: 'General error', 0x2003: 'Session not open', 0x2005: 'Operation not supported',
  0x2006: 'Parameter not supported', 0x2019: 'Device busy', 0x201C: 'Invalid device property value',
  0x200A: 'Property not supported', 0x201E: 'Session already open', 0x2017: 'Access denied',
};
const TYPE = { COMMAND: 1, DATA: 2, RESPONSE: 3 };
const TIMEOUT_MS = 5000;
const CHUNK = 512 * 1024;

export function responseName(code) {
  return RC_NAMES[code] ?? `0x${code.toString(16).padStart(4, '0')}`;
}

export class CameraError extends Error {
  constructor(message, kind = 'other') { super(message); this.kind = kind; }
}

// ---- PTP over a bulk pipe -------------------------------------------------

function container(type, code, tid, params = [], payload = null) {
  const len = 12 + (payload ? payload.length : params.length * 4);
  const b = new Uint8Array(len);
  const v = new DataView(b.buffer);
  v.setUint32(0, len, true);
  v.setUint16(4, type, true);
  v.setUint16(6, code, true);
  v.setUint32(8, tid, true);
  if (payload) b.set(payload, 12);
  else params.forEach((p, i) => v.setUint32(12 + i * 4, p >>> 0, true));
  return b;
}

/**
 * PTP session over any object with send(Uint8Array) and receive(): Promise<Uint8Array>.
 * WebUSBPipe below is the real one; tests pass a simulated camera.
 */
export class PTPSession {
  constructor(pipe, log = () => {}) {
    this.pipe = pipe;
    this.log = log;
    this.tid = 0;
    this.busy = Promise.resolve();
  }

  // Run fn with exclusive use of the pipe, one transaction at a time.
  exclusive(fn) {
    const run = this.busy.then(fn, fn);
    this.busy = run.catch(() => {});
    return run;
  }

  async readContainer() {
    let buf = await this.pipe.receive();
    while (buf.length === 0) buf = await this.pipe.receive(); // zero-length packet
    const total = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, true);
    const parts = [buf];
    let have = buf.length;
    while (have < total) {
      const more = await this.pipe.receive();
      parts.push(more);
      have += more.length;
    }
    const all = parts.length === 1 ? buf : new Uint8Array(have);
    if (parts.length > 1) { let o = 0; for (const p of parts) { all.set(p, o); o += p.length; } }
    const v = new DataView(all.buffer, all.byteOffset, all.byteLength);
    const type = v.getUint16(4, true);
    const code = v.getUint16(6, true);
    const body = all.subarray(12, total);
    return { type, code, body };
  }

  /**
   * One transaction. dataOut: payload to send in a data phase.
   * Returns { code, data } where data is the camera's data phase, if any.
   */
  async transaction(op, params = [], dataOut = null, { timeout } = {}) {
    const tid = ++this.tid;
    const before = this.pipe.timeoutMs;
    if (timeout) this.pipe.timeoutMs = timeout;
    try {
      await this.pipe.send(container(TYPE.COMMAND, op, tid, params));
      if (dataOut) await this.pipe.send(container(TYPE.DATA, op, tid, [], dataOut));
      let c = await this.readContainer();
      let data = null;
      if (c.type === TYPE.DATA) {
        data = c.body.slice();
        c = await this.readContainer();
      }
      if (c.type !== TYPE.RESPONSE) throw new CameraError(`Unexpected reply from camera (type ${c.type})`);
      return { code: c.code, data };
    } finally { this.pipe.timeoutMs = before; }
  }

  async open() {
    let { code } = await this.transaction(OP.OpenSession, [1]);
    if (code === RC.SessionAlreadyOpen) {
      // Left open by an earlier page load: close it and start again.
      await this.transaction(OP.CloseSession);
      this.tid = 0;
      ({ code } = await this.transaction(OP.OpenSession, [1]));
    }
    if (code !== RC.OK) throw new CameraError(`The camera refused to open a session (${responseName(code)})`);
  }

  async close() {
    try { await this.transaction(OP.CloseSession); } catch { /* already gone */ }
  }

  async deviceInfo() {
    const { code, data } = await this.transaction(OP.GetDeviceInfo);
    if (code !== RC.OK || !data) throw new CameraError(`GetDeviceInfo failed (${responseName(code)})`);
    let p = 0;
    const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const u16 = () => { const x = v.getUint16(p, true); p += 2; return x; };
    const u32 = () => { const x = v.getUint32(p, true); p += 4; return x; };
    const str = () => { const n = data[p]; const s = unpackString(data.subarray(p)); p += 1 + n * 2; return s; };
    const arr = () => { const n = u32(); const a = []; for (let i = 0; i < n; i++) a.push(u16()); return a; };
    u16(); u32(); u16(); str(); u16();
    const operations = arr(); arr();
    const properties = arr(); arr(); arr();
    const manufacturer = str();
    const model = str();
    const version = str();
    return { manufacturer, model, version, operations, properties };
  }

  async getProp(prop) {
    const { code, data } = await this.transaction(OP.GetDevicePropValue, [prop]);
    return code === RC.OK && data ? data : null;
  }

  async setProp(prop, bytes) {
    const { code } = await this.transaction(OP.SetDevicePropValue, [prop], bytes);
    return code;
  }
}

// ---- custom slots ---------------------------------------------------------

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i]);

export class FujiCamera {
  constructor(session, log = () => {}) {
    this.session = session;
    this.log = log;
    this.info = null;
  }

  get model() { return this.info?.model || 'Fujifilm camera'; }

  async start() {
    await this.session.exclusive(() => this.session.open());
    this.info = await this.session.exclusive(() => this.session.deviceInfo());
    this.log(`Connected: ${this.info.model} (firmware ${this.info.version})`);
  }

  // Whether this camera exposes custom slots over USB.
  get supportsSlots() {
    return !this.info || this.info.properties.length === 0 || this.info.properties.includes(PROP.SLOT);
  }

  async selectSlot(slot) {
    const code = await this.session.setProp(PROP.SLOT, new Uint8Array([slot, 0]));
    if (code !== RC.OK) throw new CameraError(`The camera refused to select C${slot} (${responseName(code)})`);
    await sleep(100);
  }

  async readSlotUnlocked(slot) {
    await this.selectSlot(slot);
    const nameBytes = await this.session.getProp(PROP.NAME);
    const props = new Map();
    for (const p of SLOT_PROPS) {
      const b = await this.session.getProp(p);
      if (b) props.set(p, b);
    }
    return { slot, name: unpackString(nameBytes), props };
  }

  // Read one slot: { slot, name, props: Map<prop, Uint8Array> }
  readSlot(slot) {
    return this.session.exclusive(async () => {
      const orig = await this.session.getProp(PROP.SLOT);
      try { return await this.readSlotUnlocked(slot); }
      finally { if (orig) await this.session.setProp(PROP.SLOT, orig); }
    });
  }

  // Read C1–C7. onSlot(result) is called as each one arrives.
  readAllSlots(onSlot = () => {}) {
    return this.session.exclusive(async () => {
      const orig = await this.session.getProp(PROP.SLOT);
      const out = [];
      try {
        for (let s = 1; s <= 7; s++) {
          const r = await this.readSlotUnlocked(s);
          out.push(r);
          onSlot(r);
        }
      } finally { if (orig) await this.session.setProp(PROP.SLOT, orig); }
      return out;
    });
  }

  /**
   * Write a recipe into slot 1–7.
   * Reads the slot first and hands that to onBackup (and returns it as `backup`), then
   * writes every setting and reads it back. A setting the camera rejects is a problem
   * only if the value it then holds is not the one wanted.
   * Returns { backup, notes, problems: [string], written: n }
   */
  writeRecipe(slot, recipe, onProgress = () => {}, onBackup = () => {}) {
    return this.session.exclusive(async () => {
      const orig = await this.session.getProp(PROP.SLOT);
      try {
        onProgress(`Backing up C${slot}…`);
        const backup = await this.readSlotUnlocked(slot);
        onBackup(backup);
        const { writes, notes } = recipeToWrites(recipe, backup.props);
        const result = await this.applyWrites(slot, slotName(recipe.name), writes, onProgress);
        return { backup, notes, ...result };
      } finally { if (orig) await this.session.setProp(PROP.SLOT, orig); }
    });
  }

  // Put a slot back exactly as a backup recorded it.
  restoreSlot(backup, onProgress = () => {}) {
    // Leave out settings the camera rejects for this slot's film and white balance.
    const film = readU16(backup.props.get(PROP.FILM));
    const mono = !!FILMS.find(f => f.code === film)?.mono;
    const skip = new Set(mono ? [PROP.COLOR] : [PROP.MONO_WC, PROP.MONO_MG]);
    if (readU16(backup.props.get(PROP.WB)) !== wbById.kelvin.code) skip.add(PROP.WB_KELVIN);
    const writes = SLOT_PROPS.filter(p => backup.props.has(p) && !skip.has(p))
      .map(p => ({ prop: p, bytes: backup.props.get(p), label: PROP_LABEL[p] }));
    // Color temperature must follow the white balance mode.
    const k = writes.findIndex(w => w.prop === PROP.WB_KELVIN);
    const wb = writes.findIndex(w => w.prop === PROP.WB);
    if (k > -1 && wb > -1) { const [kw] = writes.splice(k, 1); writes.splice(wb + 1, 0, kw); }
    return this.session.exclusive(async () => {
      const orig = await this.session.getProp(PROP.SLOT);
      try { return await this.applyWrites(backup.slot, backup.name, writes, onProgress); }
      finally { if (orig) await this.session.setProp(PROP.SLOT, orig); }
    });
  }

  async applyWrites(slot, name, writes, onProgress) {
    await this.selectSlot(slot);
    onProgress(`Writing “${name}” to C${slot}…`);
    const nameCode = await this.session.setProp(PROP.NAME, packString(name));
    if (nameCode !== RC.OK) throw new CameraError(`The camera refused the name (${responseName(nameCode)})`);

    const rejected = new Set();
    for (const w of writes) {
      const code = await this.session.setProp(w.prop, w.bytes);
      if (code !== RC.OK) {
        rejected.add(w.prop);
        this.log(`${w.label}: camera answered ${responseName(code)}`);
      }
    }

    onProgress(`Checking C${slot}…`);
    const problems = [];
    const readName = unpackString(await this.session.getProp(PROP.NAME));
    if (readName !== name) problems.push(`Name reads back as “${readName}”`);
    // A later write can change an earlier one, so check the final value of each.
    const wanted = new Map();
    for (const w of writes) wanted.set(w.prop, w);
    for (const w of wanted.values()) {
      const got = await this.session.getProp(w.prop);
      if (same(got, w.bytes)) continue;
      if (w.passthrough) continue; // copied back unchanged; not ours to check
      problems.push(`${w.label} was not set${rejected.has(w.prop) ? ' (the camera refused it — this model may not have it)' : ''}`);
    }
    this.log(`C${slot}: ${wanted.size - problems.length}/${wanted.size} settings confirmed`);
    return { problems, written: wanted.size };
  }

  // ---- RAW conversion: the camera renders a RAF with a recipe ----

  // Whether this camera offers RAW conversion over USB.
  get supportsRawConversion() {
    return !this.info || this.info.properties.length === 0 || this.info.properties.includes(RAW_PROFILE);
  }

  /**
   * Upload a RAF (ArrayBuffer or Uint8Array). It stays on the camera for renderRecipe()
   * until another one is loaded.
   */
  loadRaf(raf, onProgress = () => {}) {
    const data = raf instanceof Uint8Array ? raf : new Uint8Array(raf);
    return this.session.exclusive(async () => {
      const s = this.session;
      this.rawProfile = null;
      // Unknown: assume DR100, which every RAF can be developed at.
      this.rawMaxDr = rafDynamicRange(data) ?? 100;
      // PTP ObjectInfo. The format must be 0xF802 (RAF) or the camera quietly ignores the file.
      const info = new Uint8Array(52 + 1 + 13 * 2 + 3);
      const v = new DataView(info.buffer);
      v.setUint16(4, 0xF802, true);
      v.setUint32(8, data.length, true);
      info.set(packString('FUP_FILE.dat'), 52);
      onProgress(`Sending the RAW file (${(data.length / 1048576).toFixed(0)} MB)…`);
      let { code } = await s.transaction(OP.FujiSendObjectInfo, [0, 0, 0], info);
      if (code !== RC.OK) throw new CameraError(`The camera refused the RAW file (${responseName(code)})`);
      ({ code } = await s.transaction(OP.FujiSendObject2, [], data, { timeout: 120_000 }));
      if (code !== RC.OK) throw new CameraError(`Uploading the RAW file failed (${responseName(code)})`);
      const profile = await s.getProp(RAW_PROFILE);
      if (!profile?.length) throw new CameraError('The camera did not accept the RAW file (is it from this camera model?)');
      this.rawProfile = profile;
      this.log(`RAW loaded (shot at DR${this.rawMaxDr}); conversion profile ${profile.length} bytes`);
      return profile;
    });
  }

  /**
   * Render the loaded RAF with a recipe. Returns { jpeg: Uint8Array, notes }.
   */
  renderRecipe(recipe, onProgress = () => {}) {
    return this.session.exclusive(async () => {
      if (!this.rawProfile) throw new CameraError('Load a RAW file first');
      const s = this.session;
      const { profile, notes } = recipeToProfile(recipe, this.rawProfile, { maxDr: this.rawMaxDr });
      let code = await s.setProp(RAW_PROFILE, profile);
      if (code !== RC.OK) throw new CameraError(`The camera refused these settings (${responseName(code)})`);
      code = await s.setProp(RAW_START, u16(0));
      if (code !== RC.OK) throw new CameraError(`The camera would not start the conversion (${responseName(code)})`);
      onProgress('Camera is rendering…');
      const start = Date.now();
      for (;;) {
        const { code: hc, data } = await s.transaction(OP.GetObjectHandles, [0xFFFFFFFF, 0, 0]);
        if (hc !== RC.OK) throw new CameraError(`Waiting for the render failed (${responseName(hc)})`);
        const n = data?.length >= 4 ? new DataView(data.buffer, data.byteOffset).getUint32(0, true) : 0;
        if (n > 0) {
          const handle = new DataView(data.buffer, data.byteOffset).getUint32(4, true);
          onProgress('Downloading the JPEG…');
          const got = await s.transaction(OP.GetObject, [handle], null, { timeout: 60_000 });
          if (got.code !== RC.OK || !got.data) throw new CameraError(`Downloading the render failed (${responseName(got.code)})`);
          await s.transaction(OP.DeleteObject, [handle]).catch(() => {});
          return { jpeg: got.data, notes };
        }
        if (Date.now() - start > 60_000) throw new CameraError('The camera took too long to render');
        await sleep(300);
      }
    });
  }

  async close() {
    await this.session.exclusive(() => this.session.close());
  }
}

// ---- WebUSB ---------------------------------------------------------------

export const webUsbAvailable = () => typeof navigator !== 'undefined' && 'usb' in navigator;

class WebUSBPipe {
  constructor(device, iface, epIn, epOut) {
    Object.assign(this, { device, iface, epIn, epOut, broken: false });
  }

  async send(bytes) {
    if (this.broken) throw new CameraError('Connection lost — reconnect the camera', 'lost');
    // Big uploads (RAW files) go in 512 KB pieces; some platforms reject one huge transfer.
    for (let o = 0; o < bytes.length; o += CHUNK) {
      const r = await this.device.transferOut(this.epOut, bytes.subarray(o, o + CHUNK));
      if (r.status !== 'ok') throw new CameraError(`USB write failed (${r.status})`, 'lost');
    }
  }

  async receive() {
    if (this.broken) throw new CameraError('Connection lost — reconnect the camera', 'lost');
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new CameraError('The camera stopped answering', 'lost')), this.timeoutMs ?? TIMEOUT_MS);
    });
    try {
      const r = await Promise.race([this.device.transferIn(this.epIn, CHUNK), timeout]);
      if (r.status === 'stall') {
        await this.device.clearHalt('in', this.epIn);
        throw new CameraError('USB read stalled', 'lost');
      }
      if (r.status !== 'ok') throw new CameraError(`USB read failed (${r.status})`, 'lost');
      return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    } catch (e) {
      // A transfer left pending would swallow the next reply, so the pipe can't be reused.
      this.broken = true;
      throw e;
    } finally { clearTimeout(timer); }
  }

  async close() {
    try { await this.device.releaseInterface(this.iface); } catch { /* ignore */ }
    try { await this.device.close(); } catch { /* ignore */ }
  }
}

const BUSY_RETRY_MS = 50;
const BUSY_GIVE_UP_MS = 120_000;

/**
 * Claim the PTP interface. If another program holds it (on macOS, ptpcamerad does as
 * soon as a camera is plugged in), call onBusy() once and keep retrying until the
 * interface comes free or signal aborts. macOS restarts ptpcamerad about a second after
 * it is killed, so retrying quickly is what catches the gap.
 */
async function claim(device, iface, onBusy, signal) {
  const start = Date.now();
  let told = false;
  for (;;) {
    try {
      await device.claimInterface(iface);
      return;
    } catch (e) {
      if (!onBusy) throw new CameraError(String(e.message || e), 'busy');
      if (!told) { told = true; onBusy(); }
      if (signal?.aborted) throw new CameraError('Stopped waiting for the camera', 'cancelled');
      if (Date.now() - start > BUSY_GIVE_UP_MS) throw new CameraError(String(e.message || e), 'busy');
      await sleep(BUSY_RETRY_MS);
    }
  }
}

async function openPipe(device, { onBusy, signal } = {}) {
  await device.open();
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    // The still-image (PTP) interface: class 6. Fall back to the first one with bulk endpoints.
    const ifaces = device.configuration.interfaces;
    const pick = ifaces.find(i => i.alternate.interfaceClass === 6) ??
      ifaces.find(i => i.alternate.endpoints.some(e => e.type === 'bulk'));
    if (!pick) throw new CameraError('This device has no PTP interface');
    await claim(device, pick.interfaceNumber, onBusy, signal);
    return pipeFor(device, pick);
  } catch (e) {
    try { await device.close(); } catch { /* ignore */ }
    throw e;
  }
}

function pipeFor(device, pick) {
  const eps = pick.alternate.endpoints;
  const epIn = eps.find(e => e.type === 'bulk' && e.direction === 'in')?.endpointNumber;
  const epOut = eps.find(e => e.type === 'bulk' && e.direction === 'out')?.endpointNumber;
  if (!epIn || !epOut) throw new CameraError('Could not find the camera\'s USB endpoints');
  return new WebUSBPipe(device, pick.interfaceNumber, epIn, epOut);
}

/**
 * Ask the user to pick the camera (must run inside a click handler), open it and start a session.
 * Pass a device to reconnect to one already permitted.
 */
export async function connectCamera(log, device = null, { onBusy, signal } = {}) {
  if (!webUsbAvailable()) throw new CameraError('This browser has no WebUSB', 'unsupported');
  if (!device) {
    try {
      device = await navigator.usb.requestDevice({ filters: [{ vendorId: FUJI_VENDOR_ID }] });
    } catch (e) {
      if (e.name === 'NotFoundError') throw new CameraError('No camera chosen', 'cancelled');
      throw new CameraError(String(e.message || e), e.name === 'SecurityError' ? 'security' : 'other');
    }
  }
  const pipe = await openPipe(device, { onBusy, signal });
  const camera = new FujiCamera(new PTPSession(pipe, log), log);
  camera.device = device;
  camera.pipe = pipe;
  try {
    await camera.start();
  } catch (e) {
    await pipe.close();
    throw e;
  }
  return camera;
}

export async function disconnectCamera(camera) {
  if (!camera) return;
  try { await camera.close(); } catch { /* ignore */ }
  await camera.pipe?.close();
}
