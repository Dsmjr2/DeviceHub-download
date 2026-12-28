// What a second look at the 27 Dec 2026 fixes found (28 Dec 2026), each on stand-ins. Every part runs in its own process,
// because the core keeps one list of devices.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
let failed = 0;
const check = (ok, what) => { if (!ok) { failed++; console.error(`FAIL ${what}`); } };
async function agentCore() {
  const { env } = await imp('public/core/env.js'), core = await imp('public/core/devices.js');
  Object.assign(env, { agent: true, toast: () => ({ update() {}, close() {} }), api: async () => ({ file: 'x' }), saveWaiting: () => {} });
  return core;
}
const gone = () => { throw Object.assign(new Error('unplugged'), { gone: true }); };

// a my-devices driver on pretend mice: at() is the mouse there now, as its driver tells it
async function guarded(at, { record, pids = ['C547'], asleep = false } = {}) {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dh-look-')), 'my-devices', 'p'); fs.mkdirSync(folder, { recursive: true });
  const on = '2026-12-20T10:00:00.000Z', mark = { source: 'x', name: 'p', id: 'p', status: 'read-only', settingsOn: { at: on, keys: ['dpi'] } };
  fs.writeFileSync(path.join(folder, 'library.json'), J(mark));
  if (record) fs.writeFileSync(path.join(folder, 'verified.json'), J(record));
  const md = await imp('helpers/my-devices.mjs'), writes = [];
  let sleeping = asleep;
  const base = { id: 'p', title: 'P', kind: 'Mouse', plugin: true, hid: { vid: '046D', pid: pids[0], pids }, settings: [{ key: 'dpi', label: 'DPI', type: 'slider', min: 1, max: 9 }],
    get connectedPid() { return at().pid || pids[0]; }, get receiver() { return !!at().features; }, get features() { return sleeping ? {} : at().features; }, get asleep() { return sleeping; },
    async awake() { sleeping = false; return true; }, async connect() { return true; }, async info() { return { Model: 'Mouse on receiver', ...at().info }; },
    async read() { return { dpi: at().dpi }; }, async write(k, x) { writes.push(at().name); at().dpi = x; return x; } };
  const a = md.guard(base, folder, mark, { makerApp: async () => null, backup: async () => {}, log() {}, version: 'v2' });
  return { a, writes, sleepNow: () => { sleeping = true; }, wake: () => { sleeping = false; }, verified: () => md.readVerified(folder), done: () => fs.rmSync(path.join(folder, '..', '..'), { recursive: true, force: true }) };
}

const parts = {
  // no setting is written before its own check passed on that very model
  async receiver() {
    const A = { name: 'A', dpi: 3, features: { 8193: { index: 9 }, 4100: { index: 6 } } }, B = { name: 'B', dpi: 4, features: { 8193: { index: 10 }, 4100: { index: 6 } } };
    let now = A;
    const g = await guarded(() => now);
    await g.a.connect();
    check(J(g.writes) === '["A"]', `the first mouse on a receiver is checked (${g.writes})`);
    now = B; g.writes.length = 0; await g.a.connect();
    check(J(g.writes) === '["B"]', `another mouse on the same receiver gets a check of its own (${g.writes})`);
    now = A; g.writes.length = 0; await g.a.connect();
    check(!g.writes.length && (await g.a.write('dpi', 5)) === 5, `the first one back keeps its record (${g.writes})`);
    g.done();
    // asleep when it connected, and the other mouse is the one that wakes
    now = A; const s = await guarded(() => now); await s.a.connect(); s.sleepNow(); await s.a.connect();
    now = B; s.writes.length = 0;
    const e = await s.a.write('dpi', 8).then(() => null, (x) => x.message);
    check(/has not passed its self-check yet/.test(e || '') && !s.writes.length, `a mouse woken by a change is not written unchecked (${e}, ${s.writes})`);
    s.done();
    now = A; const r = await guarded(() => now); await r.a.connect(); r.sleepNow(); await r.a.connect();
    now = B; r.writes.length = 0; r.wake(); await r.a.read();
    check(J(r.writes) === '["B"]' && B.dpi === 4, `it is checked on its first read awake (${r.writes})`);
    r.done();
    now = A; const q = await guarded(() => now); await q.a.connect(); q.sleepNow(); await q.a.connect();
    now = B; q.writes.length = 0; q.wake(); await q.a.recheck();
    check(J(q.writes) === '["B"]', `Check again on a mouse that just woke checks it once (${q.writes})`);
    q.done();
    // Corsair names the paired model in its info
    const C = { name: 'C', dpi: 3, info: { 'Paired device id': '1b1c:1bf1' } }, D = { name: 'D', dpi: 3, info: { 'Paired device id': '1b1c:1bf2' } };
    now = C; const c = await guarded(() => now); await c.a.connect(); now = D; c.writes.length = 0; await c.a.connect();
    check(J(c.writes) === '["D"]', `two paired ids on one receiver are two records (${c.writes})`);
    c.done();
  },
  async oldRecord() {
    const at = '2026-12-20T10:00:00.000Z', record = { checkedAt: at, firmware: null, driver: 'p', devicehub: 'v2', keys: { dpi: { ok: true, value: 3, readBack: 3, at } } };
    const two = await guarded(() => ({ name: 'second', pid: '0002', dpi: 7 }), { record, pids: ['0001', '0002'] });
    await two.a.connect();
    check(two.writes.length === 1, `a record that does not say whose it is is not trusted on a driver for several ids (${two.writes.length} check writes)`);
    two.done();
    const one = await guarded(() => ({ name: 'only', pid: '0001', dpi: 7 }), { record, pids: ['0001'] });
    await one.a.connect();
    check(!one.writes.length && one.verified().pid === '0001', `on a driver for one id it is kept (${one.writes.length}, ${one.verified().pid})`);
    one.done();
  },
  async lights() {
    const core = await agentCore(); const { realSwitches } = await imp('helpers/game-mode-live.mjs'), { createGameMode } = await imp('helpers/game-mode.mjs');
    let hsOn = true, saves = 0, state = null, running = [];
    const hs = { led: '#ff0000' }, kb = { hue: 1, saturation: 2, brightness: 200 };
    core.register({ id: 'headset', title: 'HS', kind: 'Headset', hasLighting: () => true, connect: async () => hsOn, info: async () => ({}), read: async () => (hsOn ? { ...hs } : gone()), write: async (k, v) => { if (!hsOn) gone(); hs[k] = v; return v; } });
    core.register({ id: 'keyboard', title: 'KB', kind: 'Keyboard', hasLighting: () => true, lightingKeys: () => [['hue', 9], ['saturation', 9]], connect: async () => true, info: async () => ({}), read: async () => ({ ...kb }), write: async (k, v) => { kb[k] = v; return v; } });
    await core.connect('headset'); await core.connect('keyboard');
    const gm = createGameMode({ switches: realSwitches({ core, api: async () => ({}), openrgb: { capture: async () => { throw new Error('off'); } }, notifications: {} }), procs: async () => running,
      store: { games: () => [{ id: 'g', name: 'Game', exes: ['game.exe'], setup: { lights: '#00ff00' } }], state: () => state, save: (s) => { saves++; state = JSON.parse(J(s)); }, backup() {} } });
    const play = async () => { hs.led = '#ff0000'; await core.refresh('headset', { quiet: true, full: true }); running = ['game.exe']; await gm.tick(); hsOn = false; await core.refresh('headset', { quiet: true }); running = []; await gm.tick(); };
    await play();
    check(gm.status().restoring === false && gm.status().active === null, `with only a light that is away left, nothing is being restored (${J(gm.status())})`);
    saves = 0; for (let i = 0; i < 5; i++) await gm.tick();
    check(saves === 0, `waiting for it writes no file (${saves})`);
    hsOn = true; await core.connect('headset'); await gm.tick();
    check(hs.led === '#ff0000', `back unchanged: the color from before the game (${hs.led})`);
    await play();
    await core.write('headset', 'led', '#0000ff', { label: 'Color', display: 'blue' });
    hsOn = true; await core.connect('headset'); await gm.tick(); await sleep(900); await gm.tick(); await gm.tick();
    check(hs.led === '#0000ff' && !Object.keys(state.before).length, `a color picked meanwhile stays (${hs.led}, ${J(state.before)})`);
    // a second game while it is still away: the color from before the first one comes back
    await play(); running = ['game.exe']; await gm.tick(); hsOn = true; await core.connect('headset'); running = []; await gm.tick(); await gm.tick();
    check(hs.led === '#ff0000', `away over two games: the color from before (${hs.led})`);
  },
  async lightsAway() {
    const core = await agentCore(); const { realSwitches } = await imp('helpers/game-mode-live.mjs'), { createGameMode } = await imp('helpers/game-mode.mjs');
    let hsOn = false, rgb = false, put = 0; const hs = { led: '#00ff00' }, log = [];
    core.register({ id: 'headset', title: 'HS', kind: 'Headset', hasLighting: () => true, connect: async () => hsOn, info: async () => ({}), read: async () => (hsOn ? { ...hs } : gone()), write: async (k, v) => { hs[k] = v; return v; } });
    const make = (state) => createGameMode({ switches: realSwitches({ core, api: async () => ({}), openrgb: { capture: async () => { if (!rgb) throw new Error('off'); return [1]; }, putBackAll: async () => { if (!rgb) throw new Error('off'); put++; } }, notifications: {} }), procs: async () => [], log: (t) => log.push(t),
      store: { games: () => [], state: () => state, save() {}, backup() {} } });
    const pc = make({ order: [], before: { lights: { pc: [1] } }, applied: { lights: '#00ff00' } });
    for (let i = 0; i < 5; i++) await pc.tick();
    rgb = true; await pc.tick();
    check(put === 1 && !log.length, `PC lights wait for OpenRGB and are not given up on (${put}, ${log})`);
    // left over by 1.96: no list of the game's colors in it
    rgb = false; const old = make({ order: [], before: { lights: { headset: '#ff0000' } }, applied: {} });
    await old.tick(); await old.tick(); hsOn = true; await core.connect('headset'); await old.tick(); await old.tick();
    check(hs.led === '#ff0000', `a light that waited since 1.96 still goes back (${hs.led})`);
  },
  async hdr() {
    const core = await agentCore(); const { realSwitches } = await imp('helpers/game-mode-live.mjs'), { createGameMode } = await imp('helpers/game-mode.mjs');
    const S = ['A', 'B'].map((id, i) => ({ id, screen: `D${i + 1}`, name: id, hdr: { supported: true, on: false } })); let here = S, state = null, running = ['one.exe'];
    const api = async (p, b) => { if (p === '/api/display') return { screens: here }; if (p === '/api/display/set') S.find((s) => s.screen === b.screen).hdr.on = b.value; return {}; };
    const game = (id, name, s) => ({ id, name, exes: [`${name}.exe`], setup: { hdr: { id: s.id, screen: s.screen, on: true } } });
    const make = () => createGameMode({ switches: realSwitches({ core, api, openrgb: {}, notifications: {} }), procs: async () => running, store: { games: () => [game('1', 'one', S[0]), game('2', 'two', S[1])], state: () => state, save: (s) => { state = JSON.parse(J(s)); }, backup() {} } });
    let gm = make();
    await gm.tick(); here = [S[1]]; running = []; await gm.tick(); running = ['two.exe']; for (let i = 0; i < 3; i++) await gm.tick();
    check(S[1].hdr.on, "a game's HDR turns on while another screen's waits to go back");
    running = []; await gm.tick(); await gm.tick();
    check(!S[1].hdr.on, 'and goes back when that game closes');
    gm = make(); here = S; await gm.tick(); await gm.tick();
    check(!S[0].hdr.on && !gm.needed() === false && !Object.keys(state.away).length, `the first screen goes back when it is there, after a restart too (${J(state.away)})`);
  },
  async crashes() {
    const { parseLog } = await imp('helpers/diagnose.mjs'), now = Date.now(), DAY = 864e5, p = (n) => String(n).padStart(2, '0');
    const us = (t) => { const d = new Date(t); return `${p(d.getMonth() + 1)}/${p(d.getDate())}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
    const cut = (t) => us(t).slice(4);   // a region without the day's name in front: %date:~4% cuts into the date
    for (const [name, text] of [['US dates', us], ['a cut-off date', cut]]) {
      const L = ['DeviceHub on http://localhost:5577', `[start] ${new Date(now - 6 * DAY).toISOString()}`];
      for (let i = 1; i <= 6; i++) L.push('[crash] TypeError: x', `[launcher] ${text(now - 3 * DAY + i * 4000)} server exited with code 7; restart ${i} of 5`);
      L.push('DeviceHub on http://localhost:5577', `[start] ${new Date(now - 60000).toISOString()}`);
      check(parseLog(L.join('\r\n'), now).crashes.length === 0, `${name}: crashes of 3 days ago are not today's`);
    }
    const L = ['DeviceHub on http://localhost:5577', `[start] ${new Date(now - 6 * DAY).toISOString()}`, `[launcher] ${cut(now - 60000)} server exited with code 7; restart 1 of 5`, 'DeviceHub on http://localhost:5577', `[start] ${new Date(now - 56000).toISOString()}`];
    check(parseLog(L.join('\r\n'), now).crashes.length === 1, 'a crash a minute ago still counts');
  },
  async headset() {
    const core = await agentCore(); const m = await imp('public/devices/headset-adapter.js');
    const B = { usb: 'VID_0951&PID_16A4', device: 'HyperX Cloud', playback: [{ id: 'B' }], recording: [{ id: 'Br' }] };
    let plugged = [], hs80 = false; const vol = { B: 20 }, acts = [];
    m.setCorsairCall(async (a, b = {}) => { acts.push(a); if (a === 'icue-running') return { running: false }; if (a === 'direct-open') return { found: hs80 }; if (a === 'direct-read') return { values: {}, connection: 'receiver' }; if (a === 'usb-headsets') return { headsets: plugged };
      if (a === 'audio-list') return { endpoints: plugged.map((h) => ({ id: 'B', flow: 'playback', name: h.device, volume: vol.B, muted: false })) };
      if (a === 'audio-set') { vol[b.id] = b.volume; return { id: b.id, flow: 'playback', volume: b.volume, muted: false }; } if (a === 'sidetone') return {}; if (a === 'mic-boost') return { available: false }; return {}; });
    core.register(m.default);
    core.devices.headset.values = { 'vol:playback': 30 }; core.devices.headset.savedOf = 'hs80'; await core.connect('headset');
    await core.write('headset', 'vol:playback', 90, { label: 'Volume', display: '90%' });
    plugged = [B]; await core.connect('headset'); await sleep(600);
    check(vol.B === 20, `a volume set before any headset was there is not for the next one plugged in (${vol.B})`);
    // the HS80 runs, then the other headset is picked: the HS80 is let go of
    hs80 = true; m.setHeadsetPick('hs80'); await m.default.find();
    check(m.default.picked === 'hs80' && !acts.includes('direct-close'), 'the HS80 runs');
    m.setHeadsetPick(B.usb); await m.default.find();
    check(m.default.generic?.usb === B.usb && acts.includes('direct-close'), 'picking another headset lets go of the HS80');
    const agent = fs.readFileSync(path.join(ROOT, 'helpers', 'agent.mjs'), 'utf8');
    check(/onBack\(\(\) => \{ if \(core\.devices\.headset\.adapter\.generic\) return;/.test(agent), 'the HS80 switched on moves no sound while another headset runs');
  },
  async batch() {
    const core = await agentCore(); let awake = true, n = 0; const dev = { a: 1, b: 1, c: 1, d: 1 };
    const nr = () => { throw new Error('mouse is asleep or out of range: move it and retry'); };
    core.register({ id: 'mouse', title: 'Sim', kind: 'Mouse', connect: async () => true, info: async () => ({}), read: async () => { if (!awake) nr(); return { ...dev }; }, write: async (k, v) => { if (++n > 1) awake = false; if (!awake) nr(); dev[k] = v; return v; } });
    await core.connect('mouse');
    const items = ['a', 'b', 'c', 'd'].map((key) => ({ key, value: 9, label: key }));
    const r = await core.writeBatch('mouse', items, 'before restoring');
    check(r.done === 1 && r.failed === 0 && r.waiting === 3, `asleep part way: what was set and what waits are counted apart (${J(r)})`);
    const all = await core.writeBatch('mouse', items, 'before restoring');
    check(all.done === 0 && all.waiting === 4, `asleep from the start: all of it waits (${J(all)})`);
  },
  async games() {
    const { isHelper } = require('../helpers/games');
    for (const x of ['gamepatcher.exe', 'wowpatcher64.exe', 'gameinfo.exe', 'pakutil.exe', 'vcutils.exe', 'texdump.exe', 'hwinfo64.exe']) check(isHelper(x), `${x} is not a game`);
    for (const x of ['dispatcher.exe', 'dispatch.exe', 'CrashBandicoot.exe', 'Peace.exe', 'Breach.exe']) check(!isHelper(x), `${x} can be a game`);
  },
};

if (process.argv[2]) { await parts[process.argv[2]](); process.exit(failed ? 1 : 0); }
for (const name of Object.keys(parts)) {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (r.status !== 0) { failed++; console.error(`${name}:\n${r.stdout.slice(-600)}${r.stderr}`); }
}
if (failed) { console.error(`second-look: ${failed} of ${Object.keys(parts).length} parts failed`); process.exit(1); }
console.log(`second-look: all ${Object.keys(parts).length} parts passed`);
