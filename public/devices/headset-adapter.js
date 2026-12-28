// Corsair HS80 RGB Wireless through the local helper (server.js -> helpers/corsair.js):
//  - iCUE SDK: model, battery, mic / sidetone / surround / EQ preset status, LED color
//  - Windows Core Audio: headset volume and mic level / mute (iCUE not needed)
//  - without iCUE: battery, mic flip, firmware, sleep timer straight from the receiver (helpers/hs80-direct.js)
// Write keys: prop:<name> (only if iCUE marks it writable), vol:<flow>, mute:<flow>, led (#rrggbb)
import { cleanPick, chosenOther, genericFor, headsetChoices, isHs80, isJack, btBatteryFor } from '../core/headset-pick.js';
import { env } from '../core/env.js';

let call = async (action, body) => {
  const r = await fetch(`/api/corsair/${action}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  let j = {};
  try { j = await r.json(); } catch {}
  if (!r.ok || j.error) throw new Error(j.error || r.statusText);
  return j;
};
// Inside the server's agent the Corsair helper is called directly instead of over HTTP.
export function setCorsairCall(fn) { call = fn; }

let dev = null;
let lastKey = null;    // the headset last connected here: its USB id, or 'hs80' (a waiting change or Undo is only for that one)
let props = {};
let endpoints = [];
let led = null;
let hs80Open = false;   // the HS80 is being asked directly (helpers/hs80-direct.js), until direct-close
let mode = null;    // 'icue' (iCUE running, through its SDK) or 'direct' (straight to the receiver, read-only)
let raw = {};       // direct mode: the receiver's own readings
let lastFirmware = null;
let via = null;
// Charging on any charger (22 Oct 2026): the HS80 says nothing over the receiver when a charger is plugged in or out,
// but a charger lifts its battery voltage at once. Measured on Shawn's HS80 at 32%: 3,723 mV on its own, 4,168 mV
// within 5 s of plugging in, back to 3,735 mV within 10 s of unplugging. So it is charging when the voltage stands
// 200 mV or more above what a lithium cell at that level reads at rest (the usual curve; 3.72 V at 30%).
// Near full the lift is smaller, so (measured at 99% on 22 Oct: 4,183 mV on a wall charger, 4,055 mV a minute after
// unplugging; Shawn: "my headset is charging but the lights are still on") the curve's top follows the HS80, and 4,150 mV
// or more counts as a charger at any level: the HS80 rests well below that even at 99%. On the PC's cable it is always seen.
const REST = [[0, 3300], [10, 3550], [20, 3650], [30, 3720], [40, 3770], [50, 3820], [60, 3870], [70, 3930], [80, 3990], [90, 4030], [100, 4070]];
const restMv = (pct) => { for (let i = 1; i < REST.length; i++) if (pct <= REST[i][0]) { const [p0, v0] = REST[i - 1], [p1, v1] = REST[i]; return v0 + ((pct - p0) / (p1 - p0)) * (v1 - v0); } return 4070; };
export const CHARGER_MV = 4150;
export const chargerLifted = (pct, mv) => mv != null && pct != null && (mv >= CHARGER_MV || mv - restMv(pct) >= 200);
// Any USB headset (20 Oct 2026): with no HS80, the first USB headset Windows has (a USB device with headphones or a
// headset output and a mic, helpers/audio-default.cs) runs here on its sound features alone: volume, mutes, mic level,
// sidetone when Windows names one, and through the server its EQ, mic boost and mic filters. Its lights, battery and
// own settings need its protocol (ADD-YOUR-DEVICES.md). DEVICEHUB_HEADSET_GENERIC=1 treats the HS80 as unknown, to
// test this route on a real headset.
let generic = null;   // { usb, device, ids } in that mode
const forceGeneric = () => globalThis.process?.env?.DEVICEHUB_HEADSET_GENERIC === '1';
// Two or more USB headsets (22 Oct 2026, public/core/headset-pick.js): the one picked on the Headset page runs here.
// pick: settings.json "headsetPick" (helpers/agent.mjs sets it); null = as before (the HS80 first, else the first one).
let pick = null;
let usbList = [], listAt = 0;  // Windows' USB headsets, last read (the picker's choices)
let hs80FailedAt = 0;          // the HS80 was looked for and not found: no switch back to it on every read
export function setHeadsetPick(k) { pick = cleanPick(k); hs80FailedAt = 0; }
async function listHeadsets(maxAge = 0) {
  if (maxAge && Date.now() - listAt < maxAge) return usbList;
  try { usbList = (await call('usb-headsets', {})).headsets || []; listAt = Date.now(); } catch { return null; }
  return usbList;
}
// bt (29 Oct 2026, helpers/wired-headsets.js): 'only' = this headset is on Bluetooth only; 'also' = it is on USB and
// Bluetooth at once, and its Bluetooth sound devices count as this headset's too
const toGeneric = (h) => ({ usb: h.usb, device: h.device || h.usb, bt: h.bluetooth === true ? 'only' : h.bluetooth ? 'also' : null,
  ids: new Set([...h.playback, ...h.recording, ...(h.bluetooth?.playback || []), ...(h.bluetooth?.recording || [])].map((e) => e.id)) });
const gone = (msg) => Object.assign(new Error(msg), { gone: true });
// Windows' Bluetooth devices with their battery (GET /api/bluetooth, cached on the server too), at most once a minute
let btCache = { at: 0, list: [] };
async function btList() {
  if (Date.now() - btCache.at < 60000) return btCache.list;
  btCache.at = Date.now();
  try { const l = await env.api('/api/bluetooth'); btCache.list = Array.isArray(l) ? l : []; } catch {}
  return btCache.list;
}
async function findGeneric() {
  const list = await listHeadsets();
  if (!list) return null;
  const h = genericFor(list, pick, { asGeneric: forceGeneric() });
  return h ? toGeneric(h) : null;
}
// the HS80 is running: the picker's list (at most every 30 s, inside the usual read), and a switch when another
// headset was picked and is plugged in
async function hs80Pick() {
  // nothing picked, or the HS80 itself: no other headset to switch to, so Windows' USB headset list is not read every
  // 30 s (final audit, 22 Oct 2026); it is read once, so the Headset page's picker can show a second headset
  if (!pick || pick === 'hs80') {
    if (!listAt) await Promise.race([listHeadsets(), new Promise((r) => setTimeout(() => r(null), 3000))]);
    return;
  }
  // capped at 3 s, so a slow Windows answer never holds up the HS80's own read
  const list = await Promise.race([listHeadsets(30000), new Promise((r) => setTimeout(() => r(null), 3000))]);
  const other = list && chosenOther(list, pick, { asGeneric: forceGeneric() });
  if (other) throw gone(`switching to ${other.device || other.usb}`);
}
// a sidetone control's own range: percent as loudness from its bottom (0%) to its top (100%), so every percent has a
// level of its own and comes back as the same percent (15 Nov 2026 bug hunt: on a -20..0 dB control 2-10% all wrote
// the bottom and then failed "Windows reads 0% after setting 5%"). The HS80 keeps its own scale (sidetonePct below).
const floorOf = (min, max) => 10 ** ((min - max) / 20);
export const pctOf = (db, min, max) => {
  if (db <= min) return 0;
  const f = floorOf(min, max);
  return Math.max(0, Math.min(100, Math.round((100 * (10 ** ((db - max) / 20) - f)) / (1 - f))));
};
export const dbOf = (pct, min, max) => {
  if (pct <= 0) return min;
  const f = floorOf(min, max);
  return Math.max(min, Math.min(max, max + 20 * Math.log10(f + ((1 - f) * Math.min(100, pct)) / 100)));
};           // direct mode: 'wired' (USB cable) or 'receiver'  // from the last direct reading; iCUE's SDK does not report it

const ep = (flow) => endpoints.find((e) => e.flow === flow);
let sidetone = null;  // { db, on, min, max } from Windows

// iCUE's sidetone percent is a loudness scale: 100% = +4 dB, 50% = -2 dB, 10% = -16 dB (measured against iCUE
// 18 Oct 2026: 10% read -15.6 dB, 50% read -2.0 dB), and the control stops at -42 dB.
export const sidetonePct = (db) => (db <= -42 ? 0 : Math.max(0, Math.min(100, Math.round(100 * 10 ** ((db - 4) / 20)))));
export const sidetoneDb = (pct) => (pct <= 0 ? -42 : Math.max(-42, Math.min(4, 4 + 20 * Math.log10(pct / 100))));

// Windows audio answers are capped at 3 s: right after the receiver is re-plugged Windows is still setting up the
// HS80 sound devices and each question could wait the helper's full 15 s, which kept the headset on "Connecting" for
// about a minute (19 Oct 2026). A capped answer shows "—" and asks for a re-read a few seconds later.
let audioLate = false;
// the timer is cleared once the answer came (31 Oct 2026: left running, it marked every read "late", and the headset
// was read again every 5 s for good instead of once a minute)
const soon = (p, ms = 3000) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => { audioLate = true; rej(new Error('Windows audio not ready yet')); }, ms); })]).finally(() => clearTimeout(t)); };
export const takeAudioLate = () => { const x = audioLate; audioLate = false; return x; };

async function readBoost(v) {
  try { const b = await call('mic-boost', {}); if (b.available) v.micBoost = b.db; } catch {}
}
async function readSidetone(v) {
  // a wired headset on the PC's jack: its sidetone lives in the sound card's own app, not one Windows control; and the
  // HS80's must never be read (or set) for it
  if (generic && isJack(generic.usb)) { sidetone = null; return; }
  try { sidetone = await soon(call('sidetone', generic ? { usb: generic.usb } : {})); } catch { sidetone = null; }
  if (sidetone && sidetone.db != null) { v.sidetone = generic ? pctOf(sidetone.db, sidetone.min, sidetone.max) : sidetonePct(sidetone.db); if (sidetone.on != null) v.sidetoneOn = sidetone.on; }
}

const adapter = {
  id: 'headset',
  get title() { return generic ? generic.device : 'Corsair HS80'; },
  kind: 'Headset',
  // another headset's maker's app is found by its USB vendor id (29 Oct 2026, Shawn: "I want the app to look for whatever
  // app it is for whatever brand it is"): pages/common.js vendorNote asks the server which app that is and whether it is
  // installed (helpers/learn-apps.mjs MAKERS: SteelSeries GG, G HUB, Synapse, NGENUITY, ...). iCUE only for the HS80.
  get vendor() {
    if (!generic) return { label: 'iCUE', app: 'icue' };
    const vid = /VID_([0-9A-F]{4})/i.exec(generic.usb || '')?.[1];
    return { label: "its maker's app", app: vid ? `maker:${vid.toUpperCase()}` : null };
  },
  get unsupported() { return generic ? ['lights', ...(generic.bt ? [] : ['battery']), 'its own settings (teach them in Learn a device)'] : ['firmware updates', 'receiver pairing']; },
  get generic() { return generic; },
  get deviceKey() { return lastKey; },
  autoReconnect: true,
  pollRead: true,
  get props() { return props; },
  get endpoints() { return endpoints; },
  get mode() { return mode; },
  // the picker on the Headset page: one choice per USB headset (shown only with two or more), and the one running
  get headsets() { return headsetChoices(usbList, { hs80: mode === 'direct' || mode === 'icue', asGeneric: forceGeneric() }); },
  get picked() { return mode === 'generic' ? cleanPick(generic?.usb) : mode ? 'hs80' : null; },

  async connect() {
    const ok = await adapter.find();
    if (ok) lastKey = generic ? generic.usb : 'hs80';
    return ok;
  },

  async find() {
    const hadHs80 = mode === 'direct' || hs80Open;
    mode = null; dev = null; generic = null;
    // another headset was picked and is plugged in: that one, and the HS80 is left alone
    if (pick && pick !== 'hs80') {
      const list = await listHeadsets();
      const other = list && chosenOther(list, pick, { asGeneric: forceGeneric() });
      if (other) {
        // let go of the HS80: still asked, it switched on moved Windows' sound to this one (28 Dec 2026)
        if (hadHs80) { hs80Open = false; try { await call('direct-close', {}); } catch {} }
        generic = toGeneric(other); mode = 'generic'; dev = { id: 'generic' }; return true;
      }
    }
    if (!forceGeneric() && (await adapter.connectHs80())) return true;
    if (!forceGeneric()) hs80FailedAt = Date.now();
    const g = await findGeneric();
    if (!g) return false;
    generic = g; mode = 'generic'; dev = { id: 'generic' };
    return true;
  },

  async connectHs80() {
    if ((await call('icue-running', {})).running) {
      let devices;
      // iCUE starting up is not an error: the headset just cannot be found until its SDK answers.
      try { ({ devices } = await call('devices')); } catch (e) { if (/not connected|iCUE/i.test(e.message)) return false; throw e; }
      dev = devices.find((d) => /HS80/i.test(d.model)) || devices.find((d) => d.type === 'headset') || null;
      if (dev) mode = 'icue';
      return !!dev;
    }
    try { if (!(await call('direct-open', {})).found) return false; } catch { return false; }
    mode = 'direct'; hs80Open = true; dev = { id: 'direct' };
    const first = await call('direct-read', {});  // so info() has the firmware and sleep timer
    raw = first.values; via = first.connection;
    return true;
  },

  async info() {
    if (mode === 'generic' && generic.bt === 'only') return { Model: generic.device, Connection: 'Bluetooth', Control: 'Windows sound' };
    if (mode === 'generic' && isJack(generic.usb)) return { Model: generic.device, Connection: 'Wired (headphone jack)', Control: 'Windows sound' };
    if (mode === 'generic') return { Model: generic.device, 'USB id': generic.usb.replace('VID_', '').replace('&PID_', ':').toLowerCase(), Control: 'Windows sound (any USB headset)' };
    if (mode === 'direct') {
      const f = raw.firmware?.bytes;
      if (f) lastFirmware = `${f[0]}.${f[1]}.${f[2]}`;
      // while the headset is off, the firmware it gave when last on (helpers/hs80-direct.js keeps it); the sleep timer
      // is the Sleep when silent slider, so it is not repeated here (Shawn, 21 Oct 2026)
      let kept = {};
      if (!f) try { kept = await call('last-firmware', {}); } catch {}
      return { Model: 'CORSAIR HS80 RGB Wireless', Firmware: f ? `${f[0]}.${f[1]}.${f[2]}` : kept.firmware || 'turn the headset on to read it', Control: `DeviceHub direct over the ${via === 'wired' ? 'USB cable' : 'receiver'} (no iCUE)`, ...(raw.voltage?.value != null ? { 'Battery voltage': `${raw.voltage.value} mV` } : {}) };
    }
    let i;
    try { i = await call('info', { id: dev.id }); } catch (e) { throw Object.assign(e, { gone: true }); }
    if (!lastFirmware) try { lastFirmware = (await call('last-firmware', {})).firmware; } catch {}
    return { Model: `${i.model} RGB Wireless`, Firmware: lastFirmware || '—', Serial: i.serial || '—', LEDs: i.ledCount, Control: 'iCUE SDK + Windows audio' };
  },

  async battery() {
    // a Bluetooth headset run as a generic one: the level Windows shows for it (1 Nov 2026; Windows' list at most once a minute)
    if (mode === 'generic') return generic?.bt ? btBatteryFor(await btList(), generic.device) : null;
    const b = props.batteryLevel;
    if (!b || b.value == null) return null;
    if (mode !== 'direct') return { percent: b.value };
    return { percent: b.value, charging: via === 'wired' || chargerLifted(b.value, raw.voltage?.value) };
  },

  async read() {
    if (mode === 'generic') {
      const list = await listHeadsets();
      const here = list && list.find((x) => x.usb === generic.usb);
      if (!here) throw gone(`${generic.device} was unplugged`);
      // the HS80 was picked and Windows has it again (not right after it was looked for and not found)
      if (pick === 'hs80' && !forceGeneric() && list.some((x) => isHs80(x.usb)) && Date.now() - hs80FailedAt > 300000) throw gone('switching to the HS80');
      const want = genericFor(list, pick, { asGeneric: forceGeneric() });
      if (want && want.usb !== generic.usb) throw gone(`switching to ${want.device || want.usb}`);
      generic = toGeneric(here);
      try { endpoints = ((await soon(call('audio-list', { match: '' }))).endpoints || []).filter((e) => generic.ids.has(e.id)); } catch { endpoints = []; }
      const v = {};
      for (const e of endpoints) { v[`vol:${e.flow}`] = e.volume; v[`mute:${e.flow}`] = e.muted; }
      await readSidetone(v);
      await readBoost(v);
      v.headsetOn = true;
      if (takeAudioLate()) setTimeout(() => adapter.onLate?.(), 5000);
      return v;
    }
    if (mode === 'direct') {
      // iCUE started: hand the headset back to it (reconnect picks the iCUE route).
      if ((await call('icue-running', {})).running) throw Object.assign(new Error('iCUE started; switching the headset over to it'), { gone: true });
      await hs80Pick();
      const r = await call('direct-read', {});
      raw = r.values; via = r.connection;
      const on = !!raw.battery;
      props = on ? {
        batteryLevel: { name: 'batteryLevel', value: Math.round(raw.battery.value / 10), canWrite: false },
        micEnabled: { name: 'micEnabled', value: raw.micMuted ? raw.micMuted.value === 0 : null, canWrite: false },
      } : {};
      try { endpoints = (await soon(call('audio-list', { match: 'HS80' }))).endpoints; } catch { endpoints = []; }
      const v = Object.fromEntries(Object.entries(props).map(([k, p]) => [`prop:${k}`, p.value]));
      for (const e of endpoints) { v[`vol:${e.flow}`] = e.volume; v[`mute:${e.flow}`] = e.muted; }
      try {
        const ls = await call('light-settings', {});
        v.logoBrightness = ls.logoBrightness; v.micLight = ls.micLight; led = ls.logoColor;
      } catch {}
      if (on && raw.autoOff) v.autoOff = Math.round(raw.autoOff.value / 60000);
      await readSidetone(v);
      await readBoost(v);
      v.led = led;
      v.headsetOn = on;
      if (takeAudioLate()) setTimeout(() => adapter.onLate?.(), 5000);
      return v;
    }
    const { devices } = await call('devices');
    if (!devices.some((d) => d.id === dev.id)) throw Object.assign(new Error('the HS80 receiver was unplugged'), { gone: true });
    await hs80Pick();
    props = (await call('props', { id: dev.id })).props;
    try { endpoints = (await soon(call('audio-list', { match: 'HS80' }))).endpoints; } catch { endpoints = []; }
    const v = Object.fromEntries(Object.entries(props).map(([k, p]) => [`prop:${k}`, p.value]));
    for (const e of endpoints) { v[`vol:${e.flow}`] = e.volume; v[`mute:${e.flow}`] = e.muted; }
    await readSidetone(v);
    await readBoost(v);
    v.led = led;
    v.headsetOn = !!props.batteryLevel;
    if (takeAudioLate()) setTimeout(() => adapter.onLate?.(), 5000);
    return v;
  },

  async write(key, value) {
    const [kind, name] = key.split(':');
    if ((key === 'sidetone' || key === 'sidetoneOn') && generic && isJack(generic.usb)) throw new Error('a wired headset has no sidetone control in Windows');
    if (key === 'sidetone') {
      if (!(Number.isInteger(value) && value >= 0 && value <= 100)) throw new Error('sidetone must be 0-100');
      const g = generic ? { usb: generic.usb } : {};
      // a headset other than the HS80 goes by its own control's range, read first when there is no reading yet (it
      // was set with the HS80's formula then)
      let range = sidetone;
      if (generic && !range) { range = await call('sidetone', g); if (range?.db == null) throw new Error('no sidetone control in Windows for this headset'); }
      const after = await call('sidetone-set', { db: generic ? dbOf(value, range.min, range.max) : sidetoneDb(value), ...g });
      const got = generic ? pctOf(after.db, after.min, after.max) : sidetonePct(after.db);
      if (Math.abs(got - value) > 1) throw new Error(`Windows reads ${got}% after setting ${value}%`);
      return value;
    }
    if (key === 'micBoost') {
      if (!(Number.isInteger(value) && value >= 0 && value <= 10)) throw new Error('mic boost must be 0-10 dB');
      return (await call('mic-boost-set', { db: value })).db;
    }
    if (key === 'sidetoneOn') {
      if (typeof value !== 'boolean') throw new Error('sidetone must be on or off');
      const after = await call('sidetone-set', { on: value, ...(generic ? { usb: generic.usb } : {}) });
      if (after.on !== value) throw new Error(`Windows reads sidetone ${after.on ? 'on' : 'off'} after turning it ${value ? 'on' : 'off'}`);
      return value;
    }
    if (mode === 'generic' && ['logoBrightness', 'micLight', 'brightness', 'autoOff', 'led'].includes(key)) throw new Error(`${generic.device}: DeviceHub does not know its own settings yet: teach them in Learn a device`);
    if (key === 'logoBrightness' || key === 'micLight') {
      if (mode !== 'direct') throw new Error('iCUE is open: it runs the headset lights while it is');
      const after = await call('light-settings-set', { [key]: value });
      if (after[key] !== value) throw new Error(`DeviceHub reads ${after[key]} after setting ${value}`);
      return value;
    }
    if (key === 'brightness' || key === 'autoOff') {
      if (mode !== 'direct') throw new Error('iCUE is open: change this in iCUE, or close iCUE to change it here');
      const ok = key === 'brightness' ? Number.isInteger(value) && value >= 0 && value <= 100 : Number.isInteger(value) && value >= 1 && value <= 120;
      if (!ok) throw new Error(key === 'brightness' ? 'brightness must be 0-100' : 'sleep timer must be 1-120 minutes');
      const raw10 = key === 'brightness' ? value * 10 : value * 60000;
      const back = (await call('direct-set', { name: key, value: raw10 })).value;
      return key === 'brightness' ? Math.round(back / 10) : Math.round(back / 60000);
    }
    if (mode === 'direct' && kind === 'prop') throw new Error('needs iCUE running (DeviceHub only reads these directly)');
    if (mode === 'direct' && key === 'led') {
      if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`"${value}" is not a color like #ff6a1a`);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
      await call('direct-logo', { r, g, b });  // the logo only: the mic light stays red-when-muted
      led = value;
      return value;
    }
    if (kind === 'prop') {
      const p = props[name];
      if (!p?.canWrite) throw new Error(`${name} is read-only in iCUE`);
      return (await call('write', { id: dev.id, prop: p.prop, value })).value;
    }
    if (kind === 'vol' || kind === 'mute') {
      if (!['playback', 'recording'].includes(name)) throw new Error(`unknown audio device ${name}`);
      if (kind === 'vol' && !(Number.isInteger(value) && value >= 0 && value <= 100)) throw new Error('volume must be 0-100');
      if (kind === 'mute' && typeof value !== 'boolean') throw new Error('mute must be on or off');
      const e = ep(name);
      if (!e) throw new Error(`no ${generic ? generic.device : 'HS80'} ${name} device in Windows (is the headset on?)`);
      const after = await call('audio-set', { id: e.id, ...(kind === 'vol' ? { volume: value } : { muted: value }) });
      Object.assign(e, after);
      const got = kind === 'vol' ? after.volume : after.muted;
      if (got !== value) throw new Error(`Windows reports ${got} after setting ${value}`);
      return got;
    }
    if (key === 'led') {
      if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`"${value}" is not a color like #ff6a1a`);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
      await call('lighting', { id: dev.id, r, g, b }); // the helper reads the color back from iCUE and throws on a mismatch
      led = value;
      return value;
    }
    throw new Error(`unknown setting ${key}`);
  },

  hasLighting: () => !!mode && mode !== 'generic',
};
export default adapter;
