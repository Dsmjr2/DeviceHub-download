// The one native helper process (helpers/bin/DeviceHubHelper.exe, source in helpers/native/): every device and
// audio request goes through it on its own channel. Built here with Windows' C# compiler when missing or older
// than its sources (helpers/native/build.ps1), or, in an installed copy that carries a pre-built one, only when the
// sources no longer match the hash it was built from (build() below). If it stops, every waiting request answers GONE and the next one
// starts it again; the devices then reconnect the way they do after an unplug.
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const bragiGuard = require('./bragi-guard');

const helperSources = require('./helper-sources');
const rustSources = require('./rust-helper-sources');
const EXE = path.join(__dirname, 'bin', helperSources.EXE_NAME);
let CUE_DLL = null;
try { CUE_DLL = path.join(path.dirname(require.resolve('cue-sdk')), 'prebuilds', 'win32-x64', 'iCUESDK.x64_2019.dll'); } catch {}

// Pre-built helper (22 Oct 2026, docs/handoff/prebuilt-helper.md): an installed copy carries the exe and the hash of
// the sources it was built from (helpers/bin/helper-sources.sha256); while they match it is never rebuilt. A copy
// without that file (a development copy) rebuilds when a source is newer than the exe, as before (helpers/helper-sources.js).
// (dir and run are for tests/prebuilt-helper.mjs: another helpers folder, a stand-in for the compiler; returns the mode)
// tests only (tests/native-stale-helper.mjs): stands in for the build; csharpStale: see start()
let buildForTest = null, csharpStale = false;
const runBuildPs1 = (dir) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'native', 'build.ps1')], { windowsHide: true, stdio: 'ignore', timeout: 120000 });
function build(dir = __dirname, run = runBuildPs1) {
  if (buildForTest) { buildForTest(); csharpStale = false; return 'test'; }
  const d = helperSources.decide(dir);
  if (!d.build) { csharpStale = false; return d.mode; }
  try {
    run(dir);
  } catch (e) {
    // the sources changed but the build failed: the helper built from the earlier sources keeps running (start() logs
    // this one line, and tries the build again at most every 10 minutes)
    if (d.mode === 'changed' && fs.existsSync(path.join(dir, 'bin', helperSources.EXE_NAME))) {
      const f = new Error(`the sources changed but the helper could not be rebuilt (${String(e.message).split('\n')[0]}); running the shipped helper built from the earlier sources`);
      f.fallback = true;
      throw f;
    }
    throw e;
  }
  if (d.mode === 'changed') { try { helperSources.recordHash(dir); } catch {} }
  csharpStale = false;
  return d.mode;
}

let proc = null, buf = '', seq = 0;
// Hang watchdog (20 Oct 2026): a helper that crashes is started again on the next request, but a frozen one is not
// noticed by itself. Every minute a heartbeat on its own channel: no answer in 10 s = the whole helper is frozen.
// Three timeouts in a row on one channel (with the oldest over a minute) = that part is stuck. Either way the helper
// is stopped; the next request starts a fresh one (the tray icon restarts with it), and server.log says why.
const timeouts = new Map();          // chan -> { n, since }
let dogTimer = null, restarts = [];
const waiters = new Map();          // `${chan} ${seq}` -> resolve
const eventHandlers = new Map();    // chan -> fn(id, value)
// Windows' device messages (the helper's "dev" events) for anyone else who wants them (3 Nov 2026: the HS80 loops look
// at once on a plug instead of every 2 s); the agent keeps its own handler through onEvent('dev')
const deviceListeners = new Set();
const onDeviceChange = (fn) => { deviceListeners.add(fn); return () => deviceListeners.delete(fn); };
const exitHandlers = new Set();
// problems for the automatic problem reports (helpers/auto-report.mjs, 22 Oct 2026): the build failed, the helper could
// not start, or it stopped by itself 3 times in an hour. Kept until server.js listens (the first build runs before it).
const problemHandlers = new Set(), problemsSoFar = [];
let exits = [];
function problem(code, text) {
  if (problemsSoFar.length < 10) problemsSoFar.push([code, text]);
  for (const fn of problemHandlers) { try { fn(code, text); } catch {} }
}
const onProblem = (fn) => { problemHandlers.add(fn); for (const [c, t] of problemsSoFar) { try { fn(c, t); } catch {} } };

// a build that failed (no C# compiler, a compile error, antivirus) is tried again at most every 10 minutes; until
// then an older helper, if there is one, runs, and without one every request answers GONE (20 Oct 2026: the throw
// went up through the first request and took the server down, five times, and then the launcher gave up)
let buildFailedAt = 0, goneLogged = false, helperChoiceLogged = null, activeKind = null;
// (13 Nov 2026 bug hunt) the Rust helper on trial: each time it stops by itself or cannot start; selectHelper then
// runs C# for the rest of this run, so a broken Rust build does not leave every device answering GONE
const rustCrashes = [];
// (15 Nov 2026, work map job 5) once it fell back, C# stays until DeviceHub restarts, as the message says: before, the
// next helper start after 10 minutes (the crashes no longer recent) picked the broken Rust helper again. Only the
// last 10 minutes of stops are kept.
let rustFellBack = null;
const noteRustCrash = () => { const now = Date.now(); rustCrashes.push(now); while (rustCrashes.length && now - rustCrashes[0] > 600000) rustCrashes.shift(); };
// tests only (tests/native-watchdog.mjs): picks the helper instead of selectHelper, so the Rust crash path can be run
// with a stand-in script; never set in DeviceHub itself
let selectForTest = null;
// (15 Nov 2026 review) the C# helper kept after a failed rebuild was built from earlier sources, which may not know the
// request deadline (@deadline=, work map job 1): it would answer every request "ERR unknown command". Its requests go
// without the deadline until a build succeeds. (The Rust helper is never run stale: selectHelper checks its hash.)
let deadlines = true;
function start() {
  if (proc) return;
  const standIn = process.env.DEVICEHUB_HELPER_JS;
  const choice = standIn ? { kind: 'standin', exe: standIn, reason: 'DEVICEHUB_HELPER_JS' } : (rustFellBack || (selectForTest || rustSources.selectHelper)({ dir: __dirname, crashes: rustCrashes }));
  if (choice.crashed) rustFellBack = choice;
  if (choice.crashed && !problemsSoFar.some(([c]) => c === 'rust-helper-fallback')) problem('rust-helper-fallback', choice.reason);
  const useRust = choice.kind === 'rust';
  activeKind = choice.kind;
  const targetExe = choice.exe;
  if (choice.kind === 'csharp' && Date.now() - buildFailedAt > 600000) {
    try {
      build(); buildFailedAt = 0;
      // still no exe after a build (1 Nov 2026, a new-setup audit: antivirus removes it): without this every request
      // built again, holding the whole server up to 120 s each time; now the 10-minute wait above applies
      if (!fs.existsSync(EXE)) {
        buildFailedAt = Date.now();
        if (!goneLogged) { goneLogged = true; console.log('[helper] the helper was removed after it was built (antivirus?); trying again in 10 minutes'); problem('helper-build', 'the helper was removed after it was built (antivirus?)'); }
      }
    } catch (e) { buildFailedAt = Date.now(); if (e.fallback) csharpStale = true; console.log(e.fallback ? `[helper] ${e.message}` : `[helper] could not be built: ${String(e.message).split('\n')[0]}`); problem('helper-build', e.fallback ? e.message : `could not be built: ${String(e.message).split('\n')[0]}`); }
  }
  if (!fs.existsSync(targetExe)) return;
  const logKey = `${choice.kind}:${choice.reason}`;
  if (helperChoiceLogged !== logKey) {
    helperChoiceLogged = logKey;
    console.log(`[helper] running ${standIn ? 'stand-in' : useRust ? 'Rust' : 'C# (basic mode)'} helper (${choice.reason})`);
  }
  const p = standIn || /\.m?js$/i.test(targetExe)
    ? spawn(process.execPath, [targetExe], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    : spawn(targetExe, CUE_DLL ? [CUE_DLL] : [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  proc = p; buf = '';
  deadlines = !(choice.kind === 'csharp' && csharpStale);
  // a write to a helper that has just stopped fails with EPIPE; unhandled, that took the whole server down (19 Oct
  // 2026, 20:26). The helper's exit is handled below (waiters answered "GONE", the next request starts a new one).
  p.stdin.on('error', () => {});
  // the helper could not start (not built: no C# compiler on this PC): DeviceHub keeps running without it
  p.on('error', (e) => { if (useRust) noteRustCrash(); console.log(`[helper] could not start: ${e.message}`); problem('helper-start', `could not start: ${e.message}`); if (proc === p) { proc = null; for (const w of waiters.values()) w('GONE'); waiters.clear(); } });
  p.stdout.setEncoding('utf8');
  let bufWarned = false;
  p.stdout.on('data', (d) => {
    if (proc !== p) return;
    buf += d;
    if (buf.length > 1048576 && !buf.includes('\n')) {
      buf = '';
      if (!bufWarned) { bufWarned = true; console.log('[helper] dropped oversized stdout chunk without newline'); }
      return;
    }
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      const a = l.indexOf(' '), b = l.indexOf(' ', a + 1);
      if (a < 0 || b < 0) continue;
      const chan = l.slice(0, a), tag = l.slice(a + 1, b), rest = l.slice(b + 1);
      if (tag === 'EVT') {
        const [id, v] = rest.split(' ');
        eventHandlers.get(chan)?.(parseInt(id, 16), Number(v));
        if (chan === 'dev') for (const fn of deviceListeners) { try { fn(); } catch {} }
        continue;
      }
      const w = waiters.get(`${chan} ${tag}`);
      if (w) { waiters.delete(`${chan} ${tag}`); w(rest); }
    }
  });
  p.on('exit', (code) => {
    if (proc !== p) return;
    proc = null;
    // stopped by itself (or by the watchdog), not by stop(): the third time in an hour is a problem report
    exits = exits.filter((t) => Date.now() - t < 3600000); exits.push(Date.now());
    if (useRust) noteRustCrash();
    if (exits.length === 3) problem('helper-restarts', `the helper stopped ${exits.length} times in the last hour (last exit code ${code})`);
    for (const w of waiters.values()) w('GONE');
    waiters.clear();
    for (const fn of exitHandlers) { try { fn(); } catch {} }
  });
  if (!dogTimer) { dogTimer = setInterval(heartbeat, 60000); dogTimer.unref?.(); }
}

function restartFrozen(why) {
  const p = proc;
  if (!p) return;
  restarts = restarts.filter((t) => Date.now() - t < 3600000);
  // a helper that keeps freezing is not restarted over and over: after 6 in an hour, only a note
  if (restarts.length >= 6) { console.log(`[watchdog] ${new Date().toISOString()} helper looks frozen (${why}); not restarted, 6 restarts in the last hour already`); timeouts.clear(); return; }
  restarts.push(Date.now());
  console.log(`[watchdog] ${new Date().toISOString()} helper restarted: ${why} (${restarts.length} in the last hour)`);
  timeouts.clear();
  try { p.kill(); } catch {}
}
async function heartbeat() {
  if (!proc) return;
  const r = await request('watchdog', 'PING', 10000);
  if (r === 'TIMEOUT') restartFrozen('no answer to the heartbeat for 10 s');
}

// requests by kind (the channel's first part: hid, hs80, audio, monitor ...), counted since start: Settings > Health and
// the daily check can see a part that keeps asking more and more (21 Oct 2026: CPU crept up over a night)
const calls = {};
let traceAt = 0;
const callCounts = () => ({ ...calls });

// One request on one channel; resolves with the reply text, or 'TIMEOUT'.
function request(chan, cmd, ms = 8000) {
  const timeoutMs = Number.isFinite(ms) && ms > 0 ? ms : 8000;
  // (9 Nov 2026, security audit run-2) one request per line: a channel name with a space or a line break, or a command
  // with a line break, would be read by the helper as more than one request, so it is refused before anything is written
  if (/\s/.test(String(chan)) || /[\r\n]/.test(String(cmd))) { console.log('[native] refused a request with a space or line break in its channel or a line break in its command'); return Promise.resolve('ERR refused: line break in a helper request'); }
  // a library driver's Corsair Bragi channel ("bragi" tag): the never list first, before the helper even starts
  // (helpers/bragi-guard.js, final audit 22 Oct 2026). DeviceHub's own HS80 channels have no tag and are not checked.
  if (bragiGuard.isBragi(chan)) { const no = bragiGuard.refusal(chan, cmd); if (no) { console.log(`[never] ${chan} ${String(cmd).split(' ')[0]}: ${no}`); return Promise.resolve(`ERR ${no}`); } }
  // a device channel by its device too (hid:3710 the mouse, hid:342D the keyboard), the rest by kind
  // (a HID request by its command byte too: REQ <echo> <ms> <command> ...)
  const c = chan.split(':'), w = String(cmd).split(' ');
  const kind = `${c[0] === 'hid' || c[0] === 'hs80' ? `${c[0]}:${c[1]}` : c[0]} ${w[0]}${c[0] === 'hid' && w[0] === 'REQ' ? ` ${w[3]}` : ''}`;
  calls[kind] = (calls[kind] || 0) + 1;
  // DEVICEHUB_TRACE=<kind>: where the first request of each burst of that kind comes from, in server.log (diagnosis)
  if (process.env.DEVICEHUB_TRACE === kind && Date.now() - (traceAt || 0) > 1000) console.log(`[trace] ${kind} ${new Error().stack.split('\n').slice(2, 9).map((l) => l.trim().replace(/^at /, '').replace(/\(?file:\/\/\/[^)]*\/DeviceHub\//, '')).join(' < ')}`);
  if (process.env.DEVICEHUB_TRACE === kind) traceAt = Date.now();
  start();
  const key = `${chan} ${++seq}`;
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      waiters.delete(key); resolve('TIMEOUT');
      if (chan === 'watchdog') return;
      const x = timeouts.get(chan) || { n: 0, since: Date.now() - timeoutMs };
      x.n++; timeouts.set(chan, x);
      if (x.n >= 3 && Date.now() - x.since > 60000) restartFrozen(`the ${chan.split(':')[0]} channel stopped answering (${x.n} timeouts in a row)`);
    }, timeoutMs);
    waiters.set(key, (v) => { clearTimeout(t); timeouts.delete(chan); resolve(v); });
    // no helper (it could not be built or started): answer at once instead of throwing
    if (!proc || !proc.stdin.writable) { waiters.delete(key); clearTimeout(t); resolve('GONE'); return; }
    const wireCmd = String(cmd) === 'CLOSE' || !deadlines ? cmd : `@deadline=${Date.now() + timeoutMs} ${cmd}`;
    try { proc.stdin.write(`${key} ${wireCmd}\n`); } catch { waiters.delete(key); clearTimeout(t); resolve('GONE'); }
  });
}

const onEvent = (chan, fn) => { if (fn) eventHandlers.set(chan, fn); else eventHandlers.delete(chan); };
const onExit = (fn) => exitHandlers.add(fn);
// (15 Nov 2026, work map job 4) proc is cleared first, so the exit handler above skips this process: what was still
// waiting answers GONE here at once (it waited 8-15 s for TIMEOUT before), and the exit listeners (hid-host marks its
// devices unplugged) hear it, as for any other stop. Not counted as a crash.
function stop() {
  const p = proc;
  proc = null;
  if (!p) return;
  try { p.stdin.end(); } catch {}
  for (const w of waiters.values()) w('GONE');
  waiters.clear();
  for (const fn of exitHandlers) { try { fn(); } catch {} }
}

// is the helper running now (helpers/helper-reads.js asks it only then: a read never starts or builds it, so a test or
// script that reads the PC does not start a helper of its own)
const running = () => !!(proc && proc.stdin.writable);
const helperKind = () => activeKind || rustSources.selectHelper({ dir: __dirname }).kind;
// the helper's process id (Settings > Health measures it when the helper does not report its own memory: the Rust one)
const helperPid = () => (proc && proc.stdin.writable ? proc.pid : null);
const _test = { setSelect(fn) { selectForTest = fn; }, setBuild(fn) { buildForTest = fn; } };
module.exports = { request, onEvent, onDeviceChange, onExit, onProblem, stop, start, heartbeat, callCounts, running, buildHelper: build, helperKind, helperPid, _test };
