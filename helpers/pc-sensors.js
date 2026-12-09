// Temperatures and fans, read only (24 Oct 2026, Shawn picked it; docs/handoff/display-health.md). No fan control, and
// nothing installed. What is read, with no new driver:
// - NVIDIA: nvidia-smi (helpers/gpu.js), temperature and fan %;
// - any graphics card whose driver reports them to Windows (AMD, Intel, NVIDIA): D3DKMT adapter performance data, the
//   source Task Manager uses (helpers/pc-sensors.ps1 over helpers/pc-native.cs);
// - the ACPI thermal zones Windows exposes as performance counters (often a fixed value on desktop boards: a zone
//   reading below room temperature is shown as not a real reading).
// The CPU temperature and the board's fan speeds (the SuperIO chip) need LibreHardwareMonitor: added on the person's
// click (Add CPU temperature and fan speeds, helpers/cpu-sensors.mjs), then read by helpers/cpu-sensors-read.js in the
// same request. Not added: notReadable says what would be needed. Read only, always.
// Read only while the card is on screen (at most every 5 s); the PowerShell session stops 30 s after the last question.
const path = require('path');
const { spawn, execFile } = require('child_process');

const PS1 = path.join(__dirname, 'pc-sensors.ps1');
const IDLE_MS = 30000;
const LHM = { name: 'LibreHardwareMonitor', url: 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases' };

// ---- the PowerShell session ----
let proc = null, buf = '', waiters = [], idle = null;
function session() {
  if (proc) return proc;
  const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS1], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  proc = p; buf = '';
  p.stdin.on('error', () => {});
  p.on('error', () => { if (proc === p) proc = null; for (const w of waiters.splice(0)) w(null); });
  p.on('exit', () => { if (proc === p) proc = null; for (const w of waiters.splice(0)) w(null); });
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      let j = null; try { j = JSON.parse(line); } catch {}
      const w = waiters.shift(); if (w) w(j);
    }
  });
  return p;
}
function askSession(ms = 20000, opts = {}) {
  const { getSession = session } = opts || {};
  const p = getSession();
  if (!p || !p.stdin || typeof p.stdin.write !== 'function') return Promise.resolve(null);
  clearTimeout(idle);
  idle = setTimeout(() => { if (proc) { try { proc.stdin.write('quit\n'); proc.stdin.end(); } catch {} proc = null; } }, IDLE_MS);
  idle.unref?.();
  return new Promise((resolve) => {
    const t = setTimeout(() => { const i = waiters.indexOf(done); if (i >= 0) waiters.splice(i, 1); resolve(null); }, ms);
    function done(v) { clearTimeout(t); resolve(v); }
    waiters.push(done);
    try { p.stdin.write('read\n'); } catch { const i = waiters.indexOf(done); if (i >= 0) waiters.splice(i, 1); done(null); }
  });
}

// is PawnIO installed (its service is registered)? Read once.
let pawnio = null;
const pawnioInstalled = () => (pawnio !== null ? Promise.resolve(pawnio) : new Promise((resolve) => execFile('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\PawnIO'], { windowsHide: true, timeout: 5000 }, (e) => resolve((pawnio = !e)))));

// ---- the decision (pure; tests/display-health.mjs) ----
const round = (n) => (Number.isFinite(n) ? Math.round(n) : null);
const sameCard = (a, b) => String(a || '').toLowerCase().replace(/\s+/g, ' ').trim() === String(b || '').toLowerCase().replace(/\s+/g, ' ').trim();
function zoneTemp(z) {
  if (!z) return null;
  const c = Number.isFinite(z.tenthsK) && z.tenthsK > 0 ? z.tenthsK / 10 - 273.15 : Number.isFinite(z.kelvin) && z.kelvin > 0 ? z.kelvin - 273.15 : null;
  return Number.isFinite(c) ? Math.round(c * 10) / 10 : null;
}
const LHM_SRC = 'LibreHardwareMonitor';
// the CPU card (24 Oct 2026, Shawn: "make the cpu temperature and fans show a card like the graphics card"): Windows' own
// load and clock (helpers/pc-sensors.ps1), and with LibreHardwareMonitor its temperature, hottest core and the CPU fan
// (the board's header named CPU, else the pump). Many boards' fan chips are not named by LibreHardwareMonitor and read
// "Fan #1", "Fan #2" (24 Oct 2026, Shawn: "why doesnt mine show the cpu fan speed?"): then Fan #1, the chip's first input,
// which is the CPU_FAN header on ITE (Gigabyte) and Nuvoton (ASUS, MSI, ASRock) boards; the card says it is a guess.
const ACER_SRC = "The laptop's own sensors (Acer)";
// acer: helpers/acer-control.mjs readings, once its fan and charge controls are set up (3 Nov 2026): the laptop's own CPU
// temperature and fan speed, as NitroSense shows them; before LibreHardwareMonitor's, after it nothing else
function cpuCard(win, lhm, zones = [], acer = null) {
  const c = lhm?.setUp && lhm.state === 'ok' ? (lhm.cpu || [])[0] || null : null;
  const a = acer?.cpuC != null ? acer.cpuC : null;
  // without the add-on, a laptop's ACPI zone is shown as an approximate CPU temperature, said so (3 Nov 2026: the card
  // read "—", or Shawn could not tell which sensor the number was); the add-on's reading is the CPU's own
  const zone = c?.packageC == null && a == null ? (zones || []).map(zoneTemp).filter((t) => t != null && t >= 25 && t <= 110).sort((a, b) => b - a)[0] ?? null : null;
  const fans = (lhm?.setUp && lhm.state === 'ok' && Array.isArray(lhm.fans) ? lhm.fans : []).filter((f) => f && typeof f.name === 'string');
  const named = fans.find((f) => /cpu/i.test(f.name) && !/opt/i.test(f.name)) || fans.find((f) => /cpu|pump|aio/i.test(f.name)) || null;
  const fan = named || (fans.some((f) => /cpu|system|chassis|pump/i.test(f.name)) ? null : fans.find((f) => /^fan #?1$/i.test(f.name.trim())) || null);
  const acerFan = !fan && acer?.cpuFanRpm != null ? acer.cpuFanRpm : null;
  if (!win?.name && !c) return null;
  return {
    name: win?.name || c?.name || 'Processor',
    tempC: c?.packageC ?? a ?? (zone != null ? Math.round(zone) : null), coresMaxC: c?.coresMaxC ?? null,
    // short, to fit the card's row (3 Nov 2026: the add-on's full name ran out of the card)
    tempSource: c?.packageC != null ? 'CPU sensor' : a != null ? 'Laptop sensor (Acer)' : zone != null ? 'Laptop sensor (approximate)' : null,
    loadPct: win?.loadPct ?? null, clockMHz: win?.clockMHz ?? null,
    fanRpm: fan?.rpm ?? acerFan, fanName: fan?.name ?? (acerFan != null ? 'CPU fan' : null), fanGuess: !!fan && !named, fanCount: fans.length || (acerFan != null ? 1 : 0), sensors: !!c || a != null,
  };
}
function decide({ nvidia = null, kmt = [], zones = [], pawnio: hasPawnio = false, lhm = null, cpu = null, acer = null } = {}) {
  const readings = [];
  if (acer) {
    if (acer.cpuC != null) readings.push({ name: 'CPU', kind: 'cpu', tempC: acer.cpuC, fanPct: null, fanRpm: null, source: ACER_SRC });
    if (acer.systemC != null) readings.push({ name: 'Inside the case', kind: 'board', tempC: acer.systemC, fanPct: null, fanRpm: null, source: ACER_SRC });
    if (acer.cpuFanRpm != null) readings.push({ name: 'CPU fan', kind: 'fan', tempC: null, fanPct: null, fanRpm: acer.cpuFanRpm, source: ACER_SRC });
    if (acer.gpuFanRpm != null) readings.push({ name: 'Graphics card fan', kind: 'fan', tempC: null, fanPct: null, fanRpm: acer.gpuFanRpm, source: ACER_SRC });
  }
  const lhmOk = lhm?.setUp && lhm.state === 'ok';
  if (lhmOk) {
    for (const c of lhm.cpu || []) {
      if (c.packageC != null) readings.push({ name: 'CPU package', kind: 'cpu', tempC: c.packageC, fanPct: null, fanRpm: null, source: LHM_SRC });
      if (c.coresMaxC != null && c.coresMaxC !== c.packageC) readings.push({ name: 'CPU cores, hottest', kind: 'cpu', tempC: c.coresMaxC, fanPct: null, fanRpm: null, source: LHM_SRC });
    }
    for (const x of lhm.fans || []) readings.push({ name: x.name, kind: 'fan', tempC: null, fanPct: null, fanRpm: x.rpm, source: LHM_SRC });
    for (const x of lhm.boardTemps || []) readings.push({ name: `Board: ${x.name}`, kind: 'board', tempC: x.tempC, fanPct: null, fanRpm: null, source: LHM_SRC });
  }
  const nv = nvidia?.available ? nvidia.gpus || [] : [];
  for (const g of nv) readings.push({ name: g.name, kind: 'gpu', tempC: round(g.tempC), fanPct: g.fanPct, fanRpm: null, source: "NVIDIA's nvidia-smi" });
  for (const g of kmt || []) {
    if (nv.some((n) => sameCard(n.name, g.name))) continue;
    // with no card of NVIDIA's read, the first of these is the one on the Graphics card card (helpers/gpu.js): not listed twice
    const onCard = !nv.length && !readings.some((r) => r.kind === 'gpu');
    readings.push({ name: g.name || 'Graphics card', kind: 'gpu', tempC: round(g.tempC), fanPct: null, fanRpm: g.fanRpm ?? null, source: "Windows (the card's own driver)", ...(onCard ? { onCard: true } : {}) });
  }
  // the ACPI zones: only a real reading, and only when LibreHardwareMonitor does not read the CPU itself
  for (const z of lhmOk ? [] : zones || []) {
    const t = zoneTemp(z);
    if (t == null || t < 20 || t > 110) continue;
    const label = `Board thermal zone ${String(z.name || '').replace(/^.*\./, '') || ''}`.trim();
    const real = t >= 20 && t <= 110;
    readings.push({ name: label, kind: 'zone', tempC: round(t), fanPct: null, fanRpm: null, source: 'Windows (ACPI)',
      note: real ? 'Board zone, not the CPU.' : t < 20 ? 'Below room temperature, so not a real reading.' : 'Out of range, so not a real reading.', real });
  }
  const notReadable = [];
  if (!readings.some((r) => r.kind === 'gpu')) notReadable.push({ what: 'Graphics card temperature', why: "Its driver does not report it to Windows.", need: "An up-to-date driver from the card's maker usually adds it." });
  const lhmNeed = hasPawnio ? `PawnIO is already installed, so only ${LHM.name} (free, open source) is needed.` : `${LHM.name} (free, open source) with the PawnIO driver is needed.`;
  if (!lhm?.setUp && acer?.cpuC == null) {
    notReadable.push({ what: 'CPU temperature', why: 'Needs the add-on below.', need: lhmNeed, link: LHM.url });
    notReadable.push({ what: 'CPU and case fan speeds', why: "They sit on the board's fan chip (SuperIO).", need: lhmNeed, link: LHM.url });
  } else if (lhmOk) {
    if (!(lhm.cpu || []).some((c) => c.packageC != null)) notReadable.push({ what: 'CPU temperature', why: `${LHM_SRC} found no temperature on this CPU.`, need: 'Make sure PawnIO is installed, then restart the PC.' });
    if (!(lhm.fans || []).length) notReadable.push({ what: 'CPU and case fan speeds', why: lhm.boardFound ? (lhm.idleFans ? `Every fan header reads 0 RPM.` : 'The fan chip reports no fans.') : `${LHM_SRC} found no fan chip on this board.`, need: lhm.boardFound ? 'Fans on a hub with its own power are not read.' : 'Some boards hide it; a BIOS update can help.' });
  }
  if (!nv.length && readings.some((r) => r.kind === 'gpu' && r.fanRpm == null)) notReadable.push({ what: 'Graphics card fan speed', why: 'Its driver reports the temperature but not the fan.', need: "The card maker's own app shows it." });
  const sensors = lhm ? { setUp: !!lhm.setUp, state: lhm.state || null, why: lhm.why || null, idleFans: lhm.idleFans || 0 } : { setUp: false, state: null, why: null, idleFans: 0 };
  return { readings, notReadable, cpuSensors: sensors, cpu: cpuCard(cpu, lhm, zones, acer) };
}

// ---- the CPU from Node itself (24 Oct 2026, Shawn: "make the processor be read quicker when I open the pc area") ----
// os.cpus() answers at once: the name, and the load from the time each core spent busy since the last reading (the first
// reading takes two samples 250 ms apart). The live clock still comes from the PowerShell reader once it is running.
const os = require('os');
let lastTimes = null;
const totals = () => os.cpus().reduce((a, c) => { const t = c.times; a.busy += t.user + t.nice + t.sys + t.irq; a.all += t.user + t.nice + t.sys + t.irq + t.idle; return a; }, { busy: 0, all: 0 });
try { lastTimes = { ...totals(), at: Date.now() }; } catch {}
async function nodeCpu({ cpus = os.cpus, sample = totals, wait = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const list = cpus();
  if (!list?.length) return null;
  const dt = lastTimes ? now() - lastTimes.at : -1;
  let prev = sample === totals && dt >= 0 && dt < 15000 ? lastTimes : null;
  if (!prev) { prev = { ...sample(), at: now() }; await wait(250); }
  const cur = { ...sample(), at: now() };
  lastTimes = cur;
  const d = cur.all - prev.all;
  const loadPct = d > 0 ? Math.max(0, Math.min(100, Math.round(((cur.busy - prev.busy) / d) * 100))) : null;
  return { name: String(list[0].model || '').trim() || null, loadPct, clockMHz: null };
}

// ---- the read ----
let cache = { at: 0, value: null }, pending = null, lastLhm = { at: 0, value: null };
// the PowerShell reader's last answer, and the question it is working on: /api/temps waits at most FIRST_WAIT_MS for it
// (its first answer, which loads its code, takes a few seconds), then answers with what it has; the slow answer fills the
// next reading
const FIRST_WAIT_MS = 450;
let lastSession = null, asking = null;
// the native helper first (helpers/pc-reads.cs op sensors: the same JSON line, no PowerShell and no Add-Type compile,
// 26 Oct 2026); the PowerShell session only when the helper cannot answer
const askReader = () => require('./helper-reads').read('sensors', { ps: askSession, ms: 20000 });
function sessionNow() {
  if (!asking) asking = askReader().then((v) => { if (v) lastSession = v; return v; }).finally(() => { asking = null; });
  return Promise.race([asking, new Promise((r) => setTimeout(() => r(lastSession), FIRST_WAIT_MS))]);
}
// the Acer laptop's own sensors once their controls are set up (helpers/acer-control.mjs; nothing on any other PC)
const acerRead = async () => (await import('./acer-control.mjs')).read();
async function read({ gpu = require('./gpu'), cpuReader = require('./cpu-sensors-read') } = {}) {
  // the PC page asks every second while it is on screen (3 Nov 2026); the helper's reader is long-lived, so this is cheap
  const ttl = 900;
  if (cache.value && Date.now() - cache.at < ttl) return cache.value;
  if (pending) return pending;
  pending = (async () => {
    if (process.platform !== 'win32') return { readings: [], notReadable: [], errors: ['only on Windows'] };
    const [nvidia, s, pw, rawLhm, nc, ar] = await Promise.all([gpu.read().catch(() => null), sessionNow(), pawnioInstalled(), cpuReader.read().catch((e) => ({ setUp: true, state: 'error', why: e.message })), nodeCpu().catch(() => null), acerRead().catch(() => null)]);
    const acer = ar?.fresh && !ar.error ? ar : null;
    if (rawLhm?.state === 'ok' && rawLhm.anything) lastLhm = { at: Date.now(), value: rawLhm };
    const lhm = rawLhm?.state === 'starting' && lastLhm.value && Date.now() - lastLhm.at < 60000 ? lastLhm.value : rawLhm;
    // the CPU: Node's name and load at once; the reader's name (Windows' own wording) and live clock when it has answered
    // load: Windows' "% Processor Utility", the counter Task Manager shows (3 Nov 2026: Node's busy time read lower than
    // Task Manager and Acer's app); Node's only until the reader has answered
    const cpu = nc || s?.cpu ? { name: s?.cpu?.name || nc?.name || null, loadPct: s?.cpu?.loadPct ?? nc?.loadPct ?? null, clockMHz: s?.cpu?.clockMHz ?? null } : null;
    const v = { ...decide({ nvidia, kmt: s?.gpus || [], zones: s?.zones || [], pawnio: pw, lhm, cpu, acer }), pawnio: pw, errors: s ? s.errors || [] : asking ? [] : ['the sensor reader did not answer'], at: new Date().toISOString() };
    cache = { at: Date.now(), value: v };
    return v;
  })();
  try { return await pending; } finally { pending = null; }
}
function stop() { clearTimeout(idle); idle = null; if (proc) { try { proc.kill(); } catch {} proc = null; } }

// each graphics card's temperature and fan RPM as its driver reports them to Windows (helpers/gpu.js, a card that is
// not NVIDIA's): the reader's answer, waited for the first time
async function windowsGpus() {
  const s = (await sessionNow()) || (await (asking || askReader()).catch(() => null));
  return s?.gpus || [];
}

module.exports = { read, stop, windowsGpus, _test: { decide, zoneTemp, cpuCard, nodeCpu, askSession } };
