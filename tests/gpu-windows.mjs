// A graphics card NVIDIA's tool does not read (AMD, Intel) gets the Graphics card card from Windows itself: temperature
// and fan RPM from its driver (D3DKMT), load and video memory from Windows' GPU counters (9 Dec 2026: a PC with a new
// AMD card showed the card's name and no readings). Run: node tests/gpu-windows.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { _test: gpu } = require('../helpers/gpu.js');
const { _test: sensors } = require('../helpers/pc-sensors.js');
const fails = [];
const ok = (c, m) => { if (!c) fails.push(m); };

const KEY = ['HKEY_LOCAL_MACHINE', 'SYSTEM', 'CurrentControlSet', 'Control', 'Class', '{4d36e968-e325-11ce-bfc1-08002be10318}', '0001'].join(String.fromCharCode(92));
const names = gpu.parseReg(`\r\n${KEY}\r\n    DriverDesc    REG_SZ    AMD Radeon RX 7800 XT\r\n\r\nEnd of search: 1 match(es) found.\r\n`);
const sizes = gpu.parseReg(`\r\n${KEY}\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x3fc000000\r\n`);
ok(names[KEY] === 'AMD Radeon RX 7800 XT' && sizes[KEY] === '0x3fc000000', 'reg query output read by key');
const totals = gpu.totalsFrom(names, sizes);
ok(totals['amd radeon rx 7800 xt'] === 16320, 'the card\'s memory size from its driver entry (over 4 GB)');
ok(Object.keys(gpu.totalsFrom(names, { [KEY]: 'junk' })).length === 0 && Object.keys(gpu.totalsFrom({}, sizes)).length === 0, 'a size that is not a number, or no name: left out');

const amd = { name: 'AMD Radeon RX 7800 XT', tempC: 47.5, fanRpm: null, luid: '0x00000000_0x0000DE37' };
const igpu = { name: 'AMD Radeon(TM) Graphics', tempC: null, fanRpm: null, luid: '0x00000000_0x0000F49F' };
const used = [{ luid: '0x00000000_0x0000f49f', loadPct: 3, memUsedMB: 200 }, { luid: '0x00000000_0x0000de37', loadPct: 64, memUsedMB: 5120 }];
const cards = gpu.fromWindows([igpu, amd], used, totals);
ok(cards.length === 1 && cards[0].name === amd.name && cards[0].tempC === 47.5, 'only a card whose driver reports a temperature or fan');
ok(cards[0].loadPct === 64 && cards[0].memUsedMB === 5120 && cards[0].memTotalMB === 16320, 'load and memory matched by the adapter\'s LUID, whatever its letter case');
ok(cards[0].fanPct === null && cards[0].powerW === null && cards[0].headroomC === null, 'no fan %, power or headroom: those are NVIDIA\'s tool only');
ok(gpu.fromWindows([{ name: 'Intel Arc A750', tempC: 50, fanRpm: 1200 }], used, {})[0].loadPct === null, 'no LUID (an older helper): no load, never another card\'s');

const win = () => gpu.windowsRead({ sensors: async () => [amd], used: async () => used, sizes: async () => totals });
let r = await gpu.read({ nvidia: null, windows: win });
ok(r.available && r.gpus[0].name === amd.name && r.gpus[0].source === 'windows', 'no NVIDIA tool: the card from Windows');
r = await gpu.read({ nvidia: async () => ({ available: false, reason: 'nvidia-smi did not answer (x)' }), windows: win });
ok(r.available && r.gpus[0].tempC === 47.5, 'NVIDIA\'s tool left behind by an old card: the new card from Windows');
r = await gpu.read({ nvidia: async () => ({ available: true, gpus: [{ name: 'NVIDIA GeForce RTX 4070', tempC: 40 }] }), windows: async () => { throw new Error('not asked'); } });
ok(r.gpus[0].name === 'NVIDIA GeForce RTX 4070', 'an NVIDIA card its tool reads: Windows is not asked');
r = await gpu.read({ nvidia: null, windows: () => gpu.windowsRead({ sensors: async () => [], used: async () => [], sizes: async () => ({}) }) });
ok(!r.available && /does not report its temperature/.test(r.reason), 'a driver that reports nothing: said so, with what usually fixes it');
r = await gpu.read({ nvidia: async () => ({ available: false, reason: 'nvidia-smi did not answer (x)' }), windows: async () => null });
ok(!r.available && /nvidia-smi/.test(r.reason), 'neither answers: NVIDIA\'s own reason kept');

// the Temperatures and fans card does not list the card that is on the Graphics card card a second time
const d = sensors.decide({ nvidia: { available: false }, kmt: [amd, { name: 'Second card', tempC: 40, fanRpm: null }] });
ok(d.readings.filter((x) => x.kind === 'gpu').map((x) => !!x.onCard).join() === 'true,false', 'only the first Windows-read card is marked as on the Graphics card card');
ok(!sensors.decide({ nvidia: { available: true, gpus: [{ name: 'NVIDIA GeForce RTX 4070', tempC: 40, fanPct: 0 }] }, kmt: [amd] }).readings.some((x) => x.onCard), 'beside an NVIDIA card it stays in the list');

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
ok(/"gpu-usage" => json!\(gpu_usage\(\)\)/.test(read('helpers/native-rs/src/pc_reads.rs')) && /case "gpu-usage": o\["result"\] = GpuUsage\(\);/.test(read('helpers/pc-reads.cs')), 'both helpers answer gpu-usage');
ok(/"luid"/.test(read('helpers/native-rs/src/pc_native.rs')) && /"luid"/.test(read('helpers/pc-native.cs')), 'both helpers give each adapter\'s LUID');
ok(/r\.onCard \|\|/.test(read('public/ui/pc-health.js')) && /g\.fanRpm != null \?/.test(read('public/pages/fans.js')), 'the page: no second row, fans in RPM');

if (fails.length) { console.log(`gpu-windows: ${fails.length} failed`); for (const f of fails) console.log(`  FAIL ${f}`); process.exit(1); }
console.log('gpu-windows (an AMD or Intel graphics card is read from Windows: temperature, load, video memory): all good');
