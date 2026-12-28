// Offline test (27 Dec 2026): which programs in a game folder are games (helpers/games.js), a "No" in Windows'
// permission box told in any Windows language (helpers/uac-declined.js), and the driver check for older NVIDIA cards.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const { isHelper } = require('../helpers/games.js');
const uac = require('../helpers/uac-declined.js');
const { _test: { graphicsDriver } } = require('../helpers/pc-check.js');

const fails = [];
let n = 0;
const check = (ok, what) => { n++; if (!ok) fails.push(what); };

const GAMES = ['Dispatch.exe', 'Dispatch-Win64-Shipping.exe', 'Breach.exe', 'IntoTheBreach.exe', 'CrashBandicootNSaneTrilogy.exe', 'CrashDrive3.exe', 'Peace.exe', 'Icefall.exe', 'VALORANT-Win64-Shipping.exe', 'cs2.exe', 'eldenring.exe', 'BeachBuggy.exe', 'r5apex.exe'];
const HELPERS = ['UnityCrashHandler64.exe', 'CrashReportClient.exe', 'crashpad_handler.exe', 'CrashSender1403.exe', 'crash.exe', 'crashdumper.exe', 'EasyAntiCheat_EOS_Setup.exe', 'EACLauncher.exe', 'eac.exe', 'start_eac.exe', 'cefprocess.exe', 'CefSharp.BrowserSubprocess.exe', 'patch.exe', 'patcher.exe', 'GamePatcher.exe', 'SteamInfo.exe', 'info.exe', 'GameUtil.exe', 'util.exe', 'MemDump.exe', 'dump_tool.exe', 'QtWebEngineProcess_webview.exe', 'vc_redist.x64.exe', 'unins000.exe', 'UnrealCEFSubProcess.exe', 'BsSndRpt_report.exe', 'autopatch.exe', 'createdump.exe', 'minidump.exe', 'sysinfo.exe', 'gpuinfo.exe', 'bspatch.exe', 'hpatchz.exe'];
for (const x of GAMES) check(!isHelper(x), `${x} is a game`);
for (const x of HELPERS) check(isHelper(x), `${x} is not a game`);

// the catch line in the real PowerShell, with the error a "No" gives and with another one. Windows' own text for 1223
// is asked for on this PC, so this holds in any Windows language
const ps = (thrown) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `try { throw (New-Object InvalidOperationException ("X: " + ${thrown})) } catch { ${uac.PS_ERROR} }`], { windowsHide: true, encoding: 'utf8' }).trim();
const no = ps('(New-Object ComponentModel.Win32Exception 1223).Message');
check(/^error\|\[declined\] X: /.test(no) && uac.declined(no), `a declined prompt is marked (${no})`);
const other = ps("'Access is denied'");
check(other === 'error|X: Access is denied' && !uac.declined(other), `another failure is not (${other})`);
check(uac.declined('[declined] Der Vorgang wurde durch den Benutzer abgebrochen') && uac.plain('[declined] Der Vorgang wurde abgebrochen') === 'Der Vorgang wurde abgebrochen', 'German: declined, and the mark is not shown');

const now = Date.parse('2026-12-27T00:00:00Z');
const card = (name, version = '32.0.15.8157') => graphicsDriver({ video: [{ name, maker: 'NVIDIA', version, date: '2026-11-20' }], driverUpdates: { nvidia: '621.01' } }, now)[0];
check(card('NVIDIA GeForce GTX 1080').level === 'ok', 'a GTX 1080 is not told about a driver it cannot use');
check(card('NVIDIA GeForce GTX 1660 SUPER').level === 'warn' && card('NVIDIA GeForce RTX 4070').level === 'warn', 'GTX 16 and RTX cards still are');

if (fails.length) { console.error('games-and-prompts: FAILED\n  ' + fails.join('\n  ')); process.exit(1); }
console.log(`games-and-prompts (games or helpers, a declined prompt in any language, older NVIDIA cards): all ${n} passed`);
