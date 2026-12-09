// The graphics card's temperature, fan speed, load and power (20 Oct 2026, the PC page), read-only through NVIDIA's
// own nvidia-smi (installed with every NVIDIA driver; nothing added). Read only while the PC page is open, at most
// every 1.5 s. Any other card (AMD, Intel; 9 Dec 2026, a PC with a new AMD card showed its name and no readings), and
// an NVIDIA one nvidia-smi does not answer for, is read from Windows itself, as Task Manager shows it: temperature and
// fan RPM as its driver reports them (D3DKMT, helpers/pc-sensors.js), load and video memory in use from Windows' GPU
// counters (the helper's gpu-usage), the card's memory size from its driver's registry entry. Power, headroom and a
// fan % are NVIDIA's tool only. DEVICEHUB_GPU_WINDOWS=1 reads an NVIDIA card the Windows way too, to try it.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const SMI = process.env.DEVICEHUB_GPU_WINDOWS === '1' ? null : [path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'nvidia-smi.exe'), 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'].find((p) => fs.existsSync(p));
const FIELDS = ['name', 'temperature.gpu', 'fan.speed', 'utilization.gpu', 'power.draw', 'power.limit', 'memory.used', 'memory.total', 'clocks.gr', 'temperature.gpu.tlimit'];
let cache = { at: 0, value: null }, pending = null;
// A laptop's NVIDIA card asleep (D3, switchable graphics) is shown as idle and not asked (3 Nov 2026, Shawn: Acer's
// Nitro app shows it "idle"; nvidia-smi woke it every read while the PC page was open). Its power state comes from
// Windows' own record through the helper (helpers/pc-reads.cs gpu-power); with no answer, nvidia-smi as before.
async function asleep(viaHelper = require('./helper-reads').viaHelper) {
  try {
    const h = await viaHelper('gpu-power', {}, 3000);
    const nv = (Array.isArray(h?.result) ? h.result : []).filter((g) => g && /VEN_10DE/i.test(g.id || ''));
    return nv.length && nv.every((g) => g.d >= 3) ? nv : null;
  } catch { return null; }
}
const num = (s) => { const t = s == null ? '' : String(s).trim(); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; };

// ---- from Windows: any card whose driver reports to it ----
const DISPLAY_CLASS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';
const cardKey = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
// reg query /s /v <name>: { 'HKEY_...\0001': 'value' }
function parseReg(out) {
  const r = {}; let key = null;
  for (const line of String(out || '').split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) { key = line.trim(); continue; }
    const m = /^\s+\S+\s+REG_\w+\s+(.*)$/.exec(line);
    if (m && key) r[key] = m[1].trim();
  }
  return r;
}
// each card's memory size in MB by its name, from its driver's own entry (Win32_VideoController stops at 4 GB); read once
function totalsFrom(names, sizes) {
  const t = {};
  for (const [k, hex] of Object.entries(sizes)) {
    const bytes = /^0x[0-9a-f]+$/i.test(hex) ? Number(BigInt(hex)) : NaN;
    if (names[k] && Number.isFinite(bytes) && bytes > 0) t[cardKey(names[k])] = Math.round(bytes / 1048576);
  }
  return t;
}
let totals = null;
const regQuery = (value) => new Promise((resolve) => execFile('reg', ['query', DISPLAY_CLASS, '/s', '/v', value], { windowsHide: true, timeout: 5000 }, (e, out) => resolve(String(out || ''))));
const memTotals = () => (totals ||= Promise.all([regQuery('DriverDesc'), regQuery('HardwareInformation.qwMemorySize')]).then(([n, s]) => totalsFrom(parseReg(n), parseReg(s))).catch(() => ({})));
// load and memory in use: Windows' counters cost ~0.3 s to read, so at most every 2.5 s
let use = { at: 0, value: [] };
async function usage(viaHelper = require('./helper-reads').viaHelper) {
  if (Date.now() - use.at < 2500) return use.value;
  try { const h = await viaHelper('gpu-usage', {}, 6000); use = { at: Date.now(), value: Array.isArray(h?.result) ? h.result : [] }; } catch { use = { at: Date.now(), value: [] }; }
  return use.value;
}
// the cards as the Graphics card card wants them: only one whose driver reports a temperature or a fan speed
function fromWindows(kmt = [], used = [], sizes = {}) {
  return (kmt || []).filter((g) => g && (g.tempC != null || g.fanRpm != null)).map((g) => {
    const u = g.luid ? (used || []).find((x) => x && cardKey(x.luid) === cardKey(g.luid)) : null;
    return { name: g.name || 'Graphics card', tempC: g.tempC ?? null, fanPct: null, fanRpm: g.fanRpm ?? null, loadPct: u?.loadPct ?? null, powerW: null, powerLimitW: null,
      memUsedMB: u?.memUsedMB ?? null, memTotalMB: sizes[cardKey(g.name)] ?? null, clockMHz: null, headroomC: null, source: 'windows' };
  });
}
async function windowsRead({ sensors = () => require('./pc-sensors').windowsGpus(), used = usage, sizes = memTotals } = {}) {
  const kmt = await sensors().catch(() => []);
  if (!kmt?.length) return null;
  const gpus = fromWindows(kmt, await used(), await sizes());
  return gpus.length ? { available: true, gpus } : null;
}
const NOT_REPORTED = "This card's driver does not report its temperature to Windows. An up-to-date driver from the card's maker usually adds it.";

// NVIDIA's tool first; a card it does not read (no tool, no answer, no card of NVIDIA's) from Windows
function read({ nvidia = SMI ? nvidiaRead : null, windows = windowsRead } = {}) {
  // at most every 0.9 s (the PC page asks every second while it is on screen)
  if (cache.value && Date.now() - cache.at < 900) return Promise.resolve(cache.value);
  if (pending) return pending;
  pending = Promise.resolve(nvidia ? nvidia() : null).then(async (nv) => {
    if (nv?.available && nv.gpus?.length) return nv;
    const win = await windows().catch(() => null);
    return win || (nv && !nv.available ? nv : { available: false, reason: NOT_REPORTED });
  }).then((v) => { cache = { at: Date.now(), value: v }; return v; }).finally(() => { pending = null; });
  return pending;
}

function nvidiaRead() {
  return asleep().then((idle) => {
    if (!idle) return null;
    return { available: true, gpus: idle.map((g) => ({ name: g.name, idle: true, tempC: null, fanPct: null, loadPct: 0, powerW: null, powerLimitW: null, memUsedMB: null, memTotalMB: null, clockMHz: null, headroomC: null })) };
  }).then((v) => v || new Promise((resolve) => {
    execFile(SMI, [`--query-gpu=${FIELDS.join(',')}`, '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 8000 }, (err, out) => {
      // an older driver may not know the last field: ask again without it
      if (err && /tlimit|Field/i.test(String(err.message) + out)) {
        return execFile(SMI, [`--query-gpu=${FIELDS.slice(0, -1).join(',')}`, '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 8000 }, (e2, o2) => done(e2, o2));
      }
      done(err, out);
    });
    function done(err, out) {
      if (err) return resolve({ available: false, reason: `nvidia-smi did not answer (${String(err.message).split('\n')[0]})` });
      const gpus = String(out).trim().split(/\r?\n/).filter(Boolean).map((l) => {
        const c = l.split(',').map((x) => x.trim());
        return { name: c[0], tempC: num(c[1]), fanPct: num(c[2]), loadPct: num(c[3]), powerW: num(c[4]), powerLimitW: num(c[5]), memUsedMB: num(c[6]), memTotalMB: num(c[7]), clockMHz: num(c[8]), headroomC: num(c[9]) };
      });
      resolve({ available: true, gpus });
    }
  }));
}

module.exports = { read, _test: { asleep, num, parseReg, totalsFrom, fromWindows, windowsRead, read: (o) => { cache = { at: 0, value: null }; return read(o); } } };
