// Offline test (27 Dec 2026 bug hunt, server, backups and library drivers): one case per bug found, on the real modules
// with pretend devices and temp folders. Nothing here opens a device.
//   node tests/server-library-hunt.mjs          every case, each in its own process
//   node tests/server-library-hunt.mjs <case>   one case
import { createRequire } from 'node:module';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.join(path.dirname(SELF), '..');
const require = createRequire(import.meta.url);
const only = process.argv[2];
let bad = 0;
const check = (ok, what) => { if (!ok) { bad++; console.error(`  ${only}: ${what}`); } };
const temp = () => { const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-slhunt-')); process.on('exit', () => { try { fs.rmSync(t, { recursive: true, force: true }); } catch {} }); return t; };

// a library driver in a temp my-devices folder, run by guard(). world: the pretend device behind it
async function driver(world, { getter = false } = {}) {
  const root = temp(), folder = path.join(root, 'my-devices', 'pretend');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"1.0.0"}');
  const mark = { source: 'device-library/pretend', name: 'pretend', id: 'pretend', status: 'read-only' };
  fs.writeFileSync(path.join(folder, 'library.json'), JSON.stringify(mark));
  const md = await import('../helpers/my-devices.mjs');
  let clock = Date.parse('2026-12-27T10:00:00Z');
  const load = () => {
    const S = { dpi: { key: 'dpi', label: 'DPI', type: 'slider', min: 1, max: 9 }, off: { key: 'off', label: 'Sleep', type: 'toggle' }, light: { key: 'light', label: 'Light', type: 'toggle' } };
    const list = () => Object.keys(world.values).map((k) => S[k]);
    const a = { id: 'pretend', title: 'Pretend', kind: 'Mouse', plugin: true, hid: { vid: '1209', pid: '0001', pids: ['0001', '0002'] },
      get connectedPid() { return world.pid; },
      async connect() { return true; }, async info() { return {}; },
      async read() { const v = { ...world.values }; if (world.miss > 0) { world.miss--; delete v.off; } return v; },
      async write(k, v) { world.writes.push([world.pid, k, v]); world.values[k] = v; return v; } };
    if (getter) Object.defineProperty(a, 'settings', { configurable: true, enumerable: true, get: list });   // the driver's own objects every time
    else a.settings = Object.values(S);
    return md.guard(a, folder, JSON.parse(fs.readFileSync(path.join(folder, 'library.json'), 'utf8')), { now: () => new Date(clock), makerApp: async () => null, backup: async () => {}, log: () => {}, version: 'v1' });
  };
  return { load, later: (h) => { clock += h * 3600e3; } };
}

const CASES = {
  // one missed reply while its settings were turned on locked a setting for good
  async missed() {
    const w = { pid: '0001', values: { dpi: 3, off: true, light: true }, writes: [], miss: 0 };
    const { load } = await driver(w);
    let a = load(); await a.connect();
    w.miss = 1; await a.turnOn();
    check(!a.mayWrite('off').ok && a.mayWrite('dpi').ok, 'the setting it did not report is locked, the others work');
    const r = await a.recheck();
    check(r.ran && a.mayWrite('off').ok, `Check again looks at it again (${r.why || 'ran'})`);
    w.miss = 0;
    // and by itself on the next connect
    const w2 = { pid: '0001', values: { dpi: 3, off: true, light: true }, writes: [], miss: 0 };
    const d2 = await driver(w2); a = d2.load(); await a.connect(); w2.miss = 1; await a.turnOn();
    a = d2.load(); await a.connect();
    check(a.mayWrite('off').ok, 'the next connect checks it');
    const n = w2.writes.length; await a.connect(); check(w2.writes.length === n, 'and then never again');
    // a model that really lacks it: nothing is written for it, on any connect
    const w3 = { pid: '0001', values: { dpi: 3, light: true }, writes: [], miss: 0 };
    a = (await driver(w3)).load(); await a.connect(); await a.turnOn(); const m = w3.writes.length; await a.connect();
    check(w3.writes.length === m && !a.mayWrite('off').ok, 'a setting the model lacks is left alone');
    check((await a.recheck()).ran === false, 'Check again has nothing to do there');
  },

  // a second model on the same driver was written without a self-check of its own
  async models() {
    const w = { pid: '0001', values: { dpi: 3, off: true, light: true }, writes: [], miss: 0 };
    const { load } = await driver(w);
    let a = load(); await a.connect(); await a.turnOn();
    const first = w.writes.length;
    check(first === 3 && w.writes.every((x) => x[0] === '0001'), 'the first mouse is checked');
    w.pid = '0002'; w.values = { dpi: 7, off: false, light: false }; w.writes = [];
    await a.connect();
    check(w.writes.length === 3 && w.writes.every((x) => x[0] === '0002') && a.mayWrite('dpi').ok, `the second gets its own check (${w.writes.length} writes)`);
    w.pid = '0001'; w.values = { dpi: 3, off: true, light: true }; w.writes = [];
    await a.connect();
    check(!w.writes.length && a.mayWrite('dpi').ok, 'the first one back: its own record, no new check');
    a = load(); w.pid = '0002'; await a.connect();
    check(!w.writes.length && a.mayWrite('dpi').ok, 'both records last over a restart');
  },

  // Turn on settings for one model turned off the settings of the other
  async pressed() {
    const w = { pid: '0001', values: { dpi: 3, light: true }, writes: [], miss: 0 };
    const { load } = await driver(w, { getter: true });
    const a = load(); await a.connect(); await a.turnOn();
    check(a.mayWrite('light').ok, 'the first model: light on');
    w.pid = '0002'; w.values = { dpi: 5, off: true }; await a.connect();
    check(a.mayWrite('off').gated, "the second model's own setting waits for a press");
    await a.turnOn(); check(a.mayWrite('off').ok, 'turned on there');
    w.pid = '0001'; w.values = { dpi: 3, light: true }; await a.connect();
    check(a.mayWrite('light').ok, 'and the first model still has its light');
  },

  // a driver that hands out its own setting objects stayed read-only on its page after the check passed
  async readOnlyMark() {
    const S = [{ key: 'dpi', label: 'DPI', type: 'slider', min: 1, max: 9 }];
    const root = temp(), folder = path.join(root, 'my-devices', 'p'); fs.mkdirSync(folder, { recursive: true });
    const md = await import('../helpers/my-devices.mjs');
    let v = 3;
    const a = { id: 'p', title: 'P', kind: 'Mouse', hid: { vid: '1209', pid: '0001' }, get settings() { return S; }, async connect() { return true; }, async info() { return {}; }, async read() { return { dpi: v }; }, async write(k, x) { v = x; return x; } };
    md.guard(a, folder, { status: 'read-only', id: 'p' }, { makerApp: async () => null, backup: async () => {}, log: () => {}, version: 'v1' });
    await a.connect(); check(a.settings[0].readOnly === true, 'read-only before Turn on settings');
    await a.turnOn(); check(a.mayWrite('dpi').ok && !a.settings[0].readOnly && !/Read-only/.test(a.settings[0].hint || ''), 'its slider works after the check passed');
  },

  // sharing a driver that lists its ids in hid.pids named none of them
  async sharePids() {
    const t = temp(), dir = path.join(t, 'my-devices', 'p'), lib = path.join(t, 'device-library'); fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(lib);
    fs.writeFileSync(path.join(dir, 'device.mjs'), "export default { id: 'acme-x', title: 'Acme X', kind: 'Mouse', hid: { vid: '1209', pid: '0001', pids: ['0001', '0002'], page: 'FF00', usage: '0001', len: 64, reportId: 0 }, settings: [{ key: 'dpi', label: 'DPI', type: 'slider', min: 1, max: 9 }], async connect() { return true; }, async info() { return {}; }, async read() { return { dpi: 1 }; }, async write(k, v) { return v; } };\n");
    const m = await import('../helpers/share-device.mjs');
    const r = await m.shareDevice(dir, { libraryDir: lib, status: 'untested', by: 'Test', how: 'pretend' });
    const f = fs.existsSync(lib) ? fs.readdirSync(lib)[0] : null;
    const meta = f ? JSON.parse(fs.readFileSync(path.join(lib, f, 'device.json'), 'utf8')) : null;
    check(meta?.pids?.includes('0002'), `both ids are in device.json (${meta ? meta.pids : r.error})`);
  },

  // a settings file that could not be read was replaced by the report id alone
  async installId() {
    const root = temp(); fs.mkdirSync(path.join(root, 'data')); fs.mkdirSync(path.join(root, 'helpers'));
    const f = path.join(root, 'data', 'settings.json'), text = '{"themeBg":"milk","autoSwitch":tr';
    fs.writeFileSync(f, text);
    const ar = await import('../helpers/auto-report.mjs');
    ar.start({ root, log: () => {}, owner: false, retryMs: [], fetch: async () => ({ ok: true, status: 200 }) });
    check(/^[a-f0-9]{32}$/.test(ar.installId()), 'the report still has an id');
    check(fs.readFileSync(f, 'utf8') === text, 'the settings file is left as it was');
    fs.writeFileSync(f, '{"themeBg":"milk"}');
    const id = ar.installId(), s = JSON.parse(fs.readFileSync(f, 'utf8'));
    check(s.themeBg === 'milk' && s.reportInstall === id && ar.installId() === id, 'a readable one keeps its settings and gets the id');
  },

  // Settings > Health and Diagnose counted no crashes where Windows writes the date day first
  async crashTimes() {
    const { launcherAt } = require('../helpers/log-time.js');
    const { parseLog } = await import('../helpers/diagnose.mjs');
    const now = Date.parse('2026-12-27T12:00:00Z');
    const log = (stamp, at) => `DeviceHub on http://localhost:5577\n[start] 2026-12-26T01:00:00.000Z\n[crash] TypeError: x\n[launcher] ${stamp} server exited with code 7; restart 1 of 5\r\nDeviceHub on http://localhost:5577\n${at ? `[start] ${at}\n` : ''}`;
    for (const stamp of ['12/27/2026 11:00:00', '27/12/2026 11:00:00', '27.12.2026 11:00:00', '6-12-27 11:00:00']) {
      const c = parseLog(log(stamp, '2026-12-27T11:00:04.000Z'), now).crashes;
      check(c.length === 1 && c[0].at === Date.parse('2026-12-27T11:00:04Z'), `"${stamp}": counted, at the start after it (${JSON.stringify(c)})`);
    }
    check(parseLog(log('12/27/2026 06:00:00', null), now).crashes.length === 1, 'a log from an older version: the date as before');
    check(parseLog(log('27/12/2026 11:00:00', '2026-12-20T11:00:04.000Z'), now).crashes.length === 0, 'an old crash is not today\'s');
    const lines = ['DeviceHub on http://x', '[start] 2026-12-20T10:00:00.000Z', '[launcher] 20.12.2026 server exited with code 7; restart 6 of 5', 'DeviceHub on http://x', '[start] 2026-12-27T10:00:00.000Z'];
    check(launcherAt(lines, 2, 'x') === Date.parse('2026-12-20T10:00:00Z'), 'given up: the start before it, not next week\'s');
  },

  // going back to a backup, or loading a setup file, never did anything for an added device
  async addedRestore() {
    const { env } = await import('../public/core/env.js');
    Object.assign(env, { agent: true, api: async () => ({ file: 'x' }), toast: () => ({ update() {}, close() {} }), saveWaiting: () => {} });
    globalThis.document ??= { createElement: () => ({ style: {}, classList: { add() {} }, append() {}, setAttribute() {}, addEventListener() {} }), createElementNS: () => ({ setAttribute() {}, append() {} }), addEventListener() {}, body: { append() {} }, documentElement: { style: {}, dataset: {} } };
    globalThis.window ??= globalThis; globalThis.addEventListener ??= () => {}; globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.location ??= { search: '', hash: '', href: 'http://127.0.0.1/' }; globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });
    const core = await import('../public/core/devices.js');
    const { restorePlan } = await import('../public/pages/backups.js');
    const locked = new Set();
    core.register({ id: 'my-mouse', title: 'My mouse', kind: 'Mouse', plugin: true, mayWrite: (k) => ({ ok: !locked.has(k) }),
      settings: [{ key: 'dpi', label: 'DPI', type: 'slider', min: 1, max: 9, unit: 'x' }, { key: 'fast', label: 'Fast', type: 'toggle' }, { key: 'batt', label: 'Battery', type: 'display' }],
      async connect() { return true; }, async read() { return {}; }, async write(k, v) { return v; } });
    core.devices['my-mouse'].values = { dpi: 3, fast: true, batt: 80 };
    const b = { device: 'my-mouse', data: { settings: { dpi: 5, fast: true, batt: 20, gone: 1 } } };
    const p = restorePlan('my-mouse', b, () => false);
    check(p.length === 1 && p[0].key === 'dpi' && p[0].to === 5 && p[0].label === 'DPI' && p[0].from === '3 x' && p[0].show === '5 x', `the setting that differs, in words (${JSON.stringify(p)})`);
    locked.add('dpi'); check(!restorePlan('my-mouse', b).length, 'a setting that may not be written is left out');
  },

  // a wallpaper another program holds: "Invalid status code: EBUSY" instead of an answer
  async wallpaperBusy() {
    const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'helpers', 'wallpapers.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'helpers', 'acer-control.mjs'), 'utf8');
    check(!/send\(res, e\.code \|\|/.test(src), "no route sends Windows' error word as the HTTP status");
  },

  // a two-byte letter cut between two chunks of a save came out as two wrong ones; two saves at once lost one
  async bodies() {
    const T = temp(), port = 20000 + Math.floor(Math.random() * 20000);
    for (const d of ['helpers', 'public']) fs.cpSync(path.join(ROOT, d), path.join(T, d), { recursive: true, filter: (f) => !/native-rs[\\/]target|[\\/]tools[\\/]/.test(f) });
    for (const f of ['server.js', 'package.json']) fs.copyFileSync(path.join(ROOT, f), path.join(T, f));
    fs.mkdirSync(path.join(T, 'data')); fs.writeFileSync(path.join(T, 'data', 'settings.json'), JSON.stringify({ ownerPc: true, autoReport: false }));
    const p = spawn(process.execPath, ['server.js'], { cwd: T, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DEVICEHUB_ISOLATED: '1', DEVICEHUB_AGENT: '0', DEVICEHUB_TRAY: '0', DEVICEHUB_PORT: String(port) } });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    try {
      const url = `http://127.0.0.1:${port}`;
      let up = false; for (let i = 0; i < 60 && !up; i++) { await new Promise((r) => setTimeout(r, 250)); try { up = (await fetch(`${url}/api/version`)).ok; } catch {} }
      check(up, `an isolated copy starts (${out.slice(0, 300)})`);
      if (!up) return;
      check(/^DeviceHub on http.*\r?\n\[start\] \d{4}-\d\d-\d\dT/m.test(out), 'its start time is in the log');
      const http = await import('node:http');
      const post = (chunks, gap) => new Promise((res, rej) => { const r = http.request(`${url}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url } }, (x) => { x.resume(); x.on('end', res); }); r.on('error', rej); (async () => { for (const c of chunks) { r.write(c); await new Promise((z) => setTimeout(z, gap)); } r.end(); })(); });
      const body = Buffer.from(JSON.stringify({ defaultProfile: 'Spiel für alle' })), cut = body.indexOf(0xc3) + 1;
      const slow = post([body.subarray(0, cut), body.subarray(cut)], 400);
      await new Promise((r) => setTimeout(r, 200));
      await post([JSON.stringify({ themeBg: 'black' })], 0);
      await slow;
      const s = JSON.parse(fs.readFileSync(path.join(T, 'data', 'settings.json'), 'utf8'));
      check(s.defaultProfile === 'Spiel für alle', `the letter stays whole (${s.defaultProfile})`);
      check(s.themeBg === 'black', 'a save made meanwhile is kept');
    } finally { p.kill(); await new Promise((r) => { p.exitCode !== null || p.signalCode ? r() : p.on('exit', r); }); }
  },
};

if (only) {
  if (!CASES[only]) { console.error(`no case "${only}"`); process.exit(2); }
  try { await CASES[only](); } catch (e) { bad++; console.error(`  ${only}: ${e.stack || e}`); }
  process.exit(bad ? 1 : 0);
}
let failed = 0;
for (const name of Object.keys(CASES)) {
  const r = spawnSync(process.execPath, [SELF, name], { encoding: 'utf8', windowsHide: true, timeout: 90000 });
  if (r.status !== 0) { failed++; console.error(`${name} failed\n${r.stderr || r.stdout || r.error || ''}`); }
}
console.log(failed ? `server-library-hunt: ${failed} of ${Object.keys(CASES).length} cases failed` : `server-library-hunt: all ${Object.keys(CASES).length} cases passed`);
process.exit(failed ? 1 : 0);
