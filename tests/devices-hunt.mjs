// Offline test (27 Dec 2026 bug hunt, devices and sound): one case per bug found, each run on the real modules with
// pretend devices. Nothing here opens a device or starts the native helper (its request function is replaced first).
//   node tests/devices-hunt.mjs          every case, each in its own process (they replace shared modules and the clock)
//   node tests/devices-hunt.mjs <case>   one case
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SELF = fileURLToPath(import.meta.url);
const require = createRequire(new URL('../helpers/native.js', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a busy PC runs timers late: waited for up to 10 s, not a fixed moment
const until = async (ok) => { for (let i = 0; i < 500 && !ok(); i++) await sleep(20); };
const only = process.argv[2];
let bad = 0;
const check = (ok, what) => { if (!ok) { bad++; console.error(`  ${only}: ${what}`); } };

// a pretend data folder and a helper that is never there
function stage() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-devhunt-'));
  process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
  const dd = require('./data-dir'); dd.dataFile = (n) => path.join(tmp, n); dd.DATA = tmp;
  const native = require('./native'); native.request = async () => 'GONE'; native.onEvent = () => {};
  return { tmp, native };
}
async function agentCore() {
  const { env } = await import('../public/core/env.js');
  const core = await import('../public/core/devices.js');
  Object.assign(env, { agent: true, toast: () => ({ update() {}, close() {} }), api: async () => ({ file: 'x' }), saveWaiting: () => {} });
  return { env, core };
}

const CASES = {
  // an empty { } in a macro wrote a stray byte that split it and pushed every later macro down one slot
  async macro() {
    const { encodeMacro } = await import('../public/devices/macros.js');
    for (const t of ['x{}y', '{ }', '{+}']) { let e = null; try { encodeMacro(t); } catch (x) { e = x; } check(/empty/.test(e?.message || ''), `${t} is refused before anything is sent (${e?.message})`); }
    check(encodeMacro('a{Ctrl+C}{{}}').every((b) => Number.isInteger(b)), 'a normal macro is all bytes');
  },

  // a change waiting for one headset, and its Undo, went to the next headset plugged in
  async otherHeadset() {
    stage();
    const { core } = await agentCore();
    const m = await import('../public/devices/headset-adapter.js');
    const mk = (usb, device, p) => ({ usb, device, playback: [{ id: p }], recording: [{ id: `${p}r` }] });
    const A = mk('VID_1038&PID_12E0', 'Arctis Nova 7', 'A'), B = mk('VID_0951&PID_16A4', 'HyperX Cloud', 'B');
    let plugged = [A]; const vol = { A: 30, B: 20 };
    m.setCorsairCall(async (a, b = {}) => {
      if (a === 'icue-running') return { running: false }; if (a === 'direct-open') return { found: false };
      if (a === 'usb-headsets') return { headsets: plugged };
      if (a === 'audio-list') return { endpoints: plugged.map((h) => ({ id: h.playback[0].id, flow: 'playback', name: h.device, volume: vol[h.playback[0].id], muted: false })) };
      if (a === 'audio-set') { vol[b.id] = b.volume; return { id: b.id, flow: 'playback', volume: b.volume, muted: false }; }
      if (a === 'sidetone') return {}; if (a === 'mic-boost') return { available: false };
      throw new Error(`n/a ${a}`);
    });
    core.register(m.default); await core.connect('headset');
    const d = core.devices.headset;
    await core.write('headset', 'vol:playback', 35, { label: 'Volume', display: '35%' });
    check(d.undo && vol.A === 35, 'a change on the first headset, with Undo');
    plugged = []; await core.refresh('headset', { quiet: true });
    await core.write('headset', 'vol:playback', 90, { label: 'Volume', display: '90%' });
    check(d.waiting?.length === 1, 'unplugged: the change waits');
    plugged = [B]; await core.connect('headset'); await sleep(800);
    check(vol.B === 20 && d.adapter.title === 'HyperX Cloud', `another headset keeps its own volume (${vol.B})`);
    check(!d.waiting?.length && !d.undo, 'nothing waits and no Undo for the headset that was here before');
    check(d.values['vol:playback'] === 20, `the page shows this headset's volume (${d.values['vol:playback']})`);
    // the same headset again: its waiting change is applied as before
    plugged = []; await core.refresh('headset', { quiet: true });
    await core.write('headset', 'vol:playback', 25, { label: 'Volume', display: '25%' });
    plugged = [B]; await core.connect('headset'); await sleep(800);
    check(vol.B === 25, `the same headset back: its change is applied (${vol.B})`);
  },

  // several changes in flight as the device falls asleep: the later ones failed, and the older value won
  async queue() {
    stage();
    const { core } = await agentCore();
    let awake = true; const dev = { light: 5, speed: 1 };
    const nr = () => { throw new Error('mouse is asleep or out of range: move it and retry'); };
    core.register({ id: 'mouse', title: 'Sim', kind: 'Mouse', connect: async () => true, info: async () => ({ Model: 's' }), read: async () => { await sleep(20); if (!awake) nr(); return { ...dev }; }, write: async (k, v) => { await sleep(20); if (!awake) nr(); dev[k] = v; return v; } });
    await core.connect('mouse'); awake = false;
    const r = await Promise.allSettled([core.write('mouse', 'light', 6), core.write('mouse', 'light', 9), core.write('mouse', 'speed', 3)]);
    check(r.every((x) => x.status === 'fulfilled'), `all three wait (${r.map((x) => x.reason?.message || 'ok')})`);
    awake = true; await core.refresh('mouse', { quiet: true }); await until(() => dev.light === 9 && dev.speed === 3);
    check(dev.light === 9 && dev.speed === 3, `the newest values are applied (${JSON.stringify(dev)})`);
    awake = false;
    await core.writeBatch('mouse', [{ key: 'light', value: 1 }, { key: 'speed', value: 2 }], 'restore').catch(() => {});
    awake = true; await core.refresh('mouse', { quiet: true }); await until(() => core.devices.mouse.status === 'connected' && !core.isBusy());
    check(core.devices.mouse.status === 'connected' && !core.isBusy(), 'a batch as it sleeps leaves nothing stuck');
  },

  // sidetone on another USB headset with no reading yet always failed
  async sidetone() {
    stage();
    const m = await import('../public/devices/headset-adapter.js');
    const sent = []; let answers = false;
    m.setCorsairCall(async (a, b = {}) => {
      if (a === 'icue-running') return { running: false }; if (a === 'direct-open') return { found: false };
      if (a === 'usb-headsets') return { headsets: [{ usb: 'VID_1038&PID_12E0', device: 'Arctis', playback: [{ id: 'P' }], recording: [{ id: 'R' }] }] };
      if (a === 'audio-list') return { endpoints: [] }; if (a === 'mic-boost') return { available: false };
      if (a === 'sidetone') { if (!answers) throw new Error('late'); return { db: -10, on: true, min: -20, max: 0 }; }
      if (a === 'sidetone-set') { sent.push(b.db); return { db: b.db, on: true, min: -20, max: 0 }; }
      throw new Error(`n/a ${a}`);
    });
    await m.default.connect(); await m.default.read(); answers = true;
    let e = null; try { await m.default.write('sidetone', 40); } catch (x) { e = x; }
    check(!e && sent.length === 1, `written with the control's own range (${e?.message || 'ok'})`);
  },

  // DPI presses were no longer heard after the cable went in or out
  async watch() {
    const { native } = stage();
    let cable = false; const open = new Set(), watch = new Set();
    native.request = async (c, q) => {
      const onC = c.includes(':3506:'), w = q.split(' ')[0];
      if (w === 'OPEN') { if ((onC && !cable) || !(onC || c.includes(':5402:') || open.size === 0)) return 'NODEVICE'; open.add(c); return 'OK'; }
      if (w === 'CLOSE') { open.delete(c); watch.delete(c); return 'OK'; }
      if (w === 'WATCH') { if (!open.has(c)) return 'GONE'; watch.add(c); return 'OK'; }
      if (!open.has(c) || (onC && !cable)) return 'GONE';
      return '04 00 00 00 02 3c 01 0f 30 00 00 00 00 00 00 00';
    };
    const host = await import('../helpers/hid-host.mjs');
    const mouse = await host.provider([{ vendorId: 0x3710, usagePage: 0xff02 }]);
    await sleep(20);
    check(mouse && !mouse.onCable && watch.size === 1, 'on the dongle: listening');
    cable = true; await mouse.checkCableNow(); await sleep(20);
    check(mouse.onCable && [...watch].some((c) => c.includes(':3506:')), 'on the cable: listening there');
    cable = false; await mouse.checkCableNow(); await sleep(20);
    check(!mouse.onCable && [...watch].some((c) => !c.includes(':3506:')), 'back on the dongle: listening again');
  },

  // the HS80's lights stayed off after iCUE was open for a moment; and switching it on was never noticed
  async hs80() {
    const { native } = stage();
    const real = Date.now.bind(Date), t0 = real(), K = 20;   // the clock and the light timer 20 times faster
    Date.now = () => t0 + (real() - t0) * K;
    const si = globalThis.setInterval; globalThis.setInterval = (f, ms) => si(f, ms / K);
    let icue = false, mode = 2, answers = true, lights = 0;
    native.running = () => true; native.helperKind = () => 'rust';
    native.request = async (c, q) => {
      if (c === 'pc:running') return JSON.stringify({ ok: true, result: { iCUE: icue } });
      const w = q.split(' ');
      if (w[0] === 'OPEN') return c.includes('0A6B') ? 'OK' : 'NODEVICE';
      if (!answers && w[0] !== 'CLOSE') return 'NONE';
      if (w[0] === 'LIGHT') lights++;
      if (w[0] === 'MODE') mode = 2;
      if (w[0] === 'GET') { const v = { 3: mode, 15: 800, 166: 1 }[parseInt(w[1], 16)] ?? 0; return `00 ${(v & 255).toString(16)} ${(v >> 8).toString(16)} 0 0`; }
      return '00';
    };
    const h = require('./hs80-direct');
    let back = [];
    h.onBack((ms) => back.push(ms));
    const wait = (ms) => sleep(ms / K);
    await h.open(); await wait(12000);
    check(h.lights().timer && lights > 0, 'the lights run');
    icue = true; await until(() => !h.lights().timer);
    check(!h.lights().timer, 'iCUE open: they give way');
    icue = false; mode = 1; await wait(12000); await h.read(); const n = lights; await until(() => lights > n && mode === 2);
    check(h.lights().timer && lights > n && mode === 2, `iCUE closed again: the next read starts them (${lights - n} messages, mode ${mode})`);
    check(back.length === 0, 'none of that counts as switched on');
    answers = false; await wait(4000); answers = true; await wait(9000);
    check(back.length === 0, 'a short silence is not a switch-on');
    const power = require('./power'), every = power.every;   // on battery the pause after one lost reply is 15 s
    power.every = (ms) => ms * 3; answers = false; await wait(3000); answers = true; await wait(25000); power.every = every;
    check(back.length === 0, 'one lost reply on battery is not a switch-on');
    answers = false; await wait(40000); answers = true; await until(() => back.length);
    check(back.length === 1 && back[0] >= 10000, `switched off and on: noticed once (${back.map(Math.round)})`);
    h.close();
  },
  async turnOn() {
    const { headsetSound } = await import('../helpers/headset-sound.mjs');
    let t = 0, set = {}; const defaults = { playback: 'MONITOR' }, moved = [];
    const hs = headsetSound({ call: async (a, b = {}) => { if (a === 'hs80-endpoints') return { endpoints: [{ id: 'H', flow: 'playback', state: 1, wireless: true, name: 'HS80' }], defaults }; if (a === 'set-default') { moved.push(b.id); return { now: b.id }; } throw new Error(a); }, log: () => {}, readSettings: () => set, now: () => t, wait: async () => {} });
    t = 20000; await hs.turnedOn({ status: 'connected' }); check(!moved.length, 'nothing right after DeviceHub starts');
    set = { headsetSoundSwitch: false }; t = 60000; await hs.turnedOn({ status: 'connected' }); check(!moved.length, 'nothing with the setting off');
    set = {}; await hs.turnedOn({ status: 'connected' }); check(moved.join() === 'H', 'switched on: the sound moves to it');
    check(/onBack\(/.test(fs.readFileSync(new URL('../helpers/agent.mjs', import.meta.url), 'utf8')), 'the agent passes the switch-on along');
  },

  // two quick sound switches: the first was lost
  async eq() {
    const { tmp } = stage();
    const d = path.join(tmp, 'EqualizerAPO', 'config'); fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(path.join(tmp, 'b'));
    fs.writeFileSync(path.join(d, 'config.txt'), '# x\r\n');
    process.env.ProgramFiles = tmp; process.env.DEVICEHUB_EQ_STORE = path.join(tmp, 'eq.json');
    let slow = 0;
    const eq = require('./eqapo.js')(null, async () => { if (slow) await sleep(slow); return { headset: ['{h}'], mic: ['{m}'], speakers: [], mics: [], headsetModel: 'HS80' }; }, path.join(tmp, 'b'));
    await eq.read(); slow = 60;
    const a = eq.setExtras({ micRumble: true }); await sleep(20); const b = eq.setExtras({ micClarity: true });
    await Promise.all([a, b]);
    const s = JSON.parse(fs.readFileSync(process.env.DEVICEHUB_EQ_STORE)).extras;
    check(s.micRumble === true && s.micClarity === true, `both are kept (${s.micRumble}, ${s.micClarity})`);
    let e = null; try { await eq.activate({ id: 'nope' }); } catch (x) { e = x; }
    check(/unknown preset/.test(e?.message) && (await eq.setExtras({ micRumble: false })).extras.micRumble === false, 'a refused change does not hold up the next one');
  },

  // changes waiting for a monitor that is off went out in the wrong order; and a change made during a background read showed the old value
  async monitors() {
    const { tmp } = stage(); fs.mkdirSync(path.join(tmp, 'b'));
    const mon = require('./monitors.js');
    let on = true, hold = 0; const v = { 0x10: 50, 0x12: 50, 0x14: 5, 0x16: 50, 0x18: 50, 0x1a: 50 };
    const hx = (n) => n.toString(16).toUpperCase().padStart(2, '0');
    mon.start({ async request(c, q) {
      q = JSON.parse(q);
      if (q.op === 'monitors') { const vals = Object.fromEntries(Object.entries(v).map(([k, x]) => [hx(+k), { cur: x, max: 100 }])); if (hold) await sleep(hold); return JSON.stringify({ ok: true, monitors: [{ id: 'M', screen: '\\\\.\\DISPLAY1', name: 'T', ddc: on, caps: q.caps ? '(model(TEST)vcp(10 12 14(04 05 06 0B) 16 18 1A))' : undefined, values: on ? vals : {} }] }); }
      if (!on) return JSON.stringify({ ok: false, error: 'the monitor did not answer' });
      v[q.code] = q.value; return JSON.stringify({ ok: true, cur: q.value, max: 100 });
    } }, path.join(tmp, 'b'), () => {});
    await mon.list(true); on = false; await mon.list(true);
    await mon.set('M', 'colorPreset', 11); await mon.set('M', 'red', 40); await mon.set('M', 'colorPreset', 4);
    on = true; await mon.list(true); await sleep(300);
    check(v[0x14] === 4, `the preset picked last is the one the monitor has (${v[0x14]})`);
    await mon.list(true); mon._test.age(11000); hold = 150; await mon.list(false); await sleep(30);
    const r = await mon.set('M', 'brightness', 80); hold = 0;
    check(r.value === 80 && (await mon.list(false))[0].brightness.value === 80, 'the page shows the new brightness at once');
  },

  // the mouse's battery jumped to 99% after a long gap on the cable
  async level() {
    stage();
    const { filter } = require('./mouse-level');
    let t = Date.parse('2026-12-01T20:00:00Z'); const r = (p, c) => filter({ percent: p, charging: c, mv: 3800 }, t).percent;
    r(40, false); t += 60000; r(45, true); t += 60000; r(45, true);
    t += 10 * 3600e3; const after = r(45, true);
    check(after >= 40 && after <= 45, `10 hours without a reading, the mouse says 45%: ${after}%`);
    for (let i = 0; i < 30; i++) { t += 60000; r(80, true); }
    const on = r(80, true); check(on > 60 && on < 99, `it keeps charging from there (${on}%)`);
    t += 10 * 3600e3; check(r(100, true) === 100, 'full when the mouse says so');
  },
};

if (only) {
  try { await CASES[only](); } catch (e) { bad++; console.error(`  ${only}: threw ${e.stack}`); }
  process.exit(bad ? 1 : 0);
}
const failed = [];
for (const name of Object.keys(CASES)) {
  const r = spawnSync(process.execPath, [SELF, name], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (r.status !== 0) failed.push(`${name}\n${r.stderr || r.error?.message || ''}`);
}
if (failed.length) { console.error(`devices-hunt: ${failed.length} of ${Object.keys(CASES).length} failed\n${failed.join('\n')}`); process.exit(1); }
console.log(`devices-hunt (macros, another headset, changes as a device sleeps, sidetone, DPI presses, HS80 lights and switch-on, EQ, monitors, mouse battery): all ${Object.keys(CASES).length} cases passed`);
