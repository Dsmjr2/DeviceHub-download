// Windows settings on the PC page (26 Nov 2026, helpers/windows-quick.js): reg query read as each switch's on/off, a
// switch backed up before it is written and read back after, a read-back that differs reported as failed, only the
// five named values ever written (HKCU, no administrator), and only pages from the fixed list ever opened. Stand-ins
// for reg.exe and the start: nothing on this PC is read or written. Run: node tests/windows-quick.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const fails = [];
const check = (ok, what) => { if (!ok) fails.push(what); };
const require = createRequire(import.meta.url);
const wq = require('../helpers/windows-quick.js');
const { deps, parseQuery } = wq._test;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-windows-quick-'));
deps.backups = path.join(root, 'backups');
deps.now = () => new Date('2026-11-26T12:00:00Z');
let announced = 0, focused = 0;
deps.announce = async () => { announced++; };
deps.focus = async () => { focused++; };

// a pretend registry: key -> { name: dword }
const P = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
const A = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced';
let reg, calls, refuseWrite = false, ignoreWrite = false;
const reset = () => { reg = { [P]: { AppsUseLightTheme: 1, EnableTransparency: 1 }, [A]: { HideFileExt: 1, Hidden: 2, ShowSuperHidden: 0 } }; calls = []; refuseWrite = false; ignoreWrite = false; };
deps.run = async (cmd, args) => {
  calls.push([cmd, ...args]);
  if (cmd !== 'reg.exe') return { code: 1, out: 'not reg' };
  if (args[0] === 'query') {
    const k = reg[args[1]];
    if (!k) return { code: 1, out: 'ERROR: The system was unable to find the specified registry key or value.' };
    return { code: 0, out: `\r\n${args[1]}\r\n${Object.entries(k).map(([n, v]) => `    ${n}    REG_DWORD    0x${v.toString(16)}`).join('\r\n')}\r\n    Wallpaper    REG_SZ    C:\\x.jpg\r\n` };
  }
  if (args[0] === 'add') {
    if (refuseWrite) return { code: 1, out: 'ERROR: Access is denied.' };
    const [, key, , name, , type, , value, force] = args;
    if (type !== 'REG_DWORD' || force !== '/f') return { code: 1, out: 'bad args' };
    if (!ignoreWrite) (reg[key] ||= {})[name] = Number(value);
    return { code: 0, out: 'The operation completed successfully.' };
  }
  return { code: 1, out: 'unexpected' };
};

// ---- reading ----
const q = parseQuery('\r\nHKEY\r\n    AppsUseLightTheme    REG_DWORD    0x0\r\n    Hidden    REG_DWORD    0x2\r\n    Name    REG_SZ    0x1\r\n');
check(q.AppsUseLightTheme === 0 && q.Hidden === 2 && !('Name' in q), 'reg query: DWORDs read, other types left out');
reset();
let s = await wq.state();
const on = (id) => s.switches.find((x) => x.id === id)?.on;
check(s.ok && s.switches.length === 5, 'five switches');
check(on('appsDark') === false && on('transparency') === true && on('fileExtensions') === false && on('hiddenFiles') === false, 'light apps, transparency on, extensions and hidden files hidden');
check(on('windowsDark') === null, 'no SystemUsesLightTheme value: not known (its default depends on the Windows version)');
check(calls.every((c) => c[0] === 'reg.exe' && c[1] === 'query'), 'a read only queries');
reg = {};
s = await wq.state();
check(s.ok && on('appsDark') === false && on('hiddenFiles') === false, 'keys missing: Windows\' defaults');
reset(); reg[A].Hidden = 7;
s = await wq.state();
check(on('hiddenFiles') === null, 'a value that is neither on nor off reads as not known');

let err = null;
// a read that fails (not just a missing key): said, and nothing is backed up or written
reset();
const realRun = deps.run;
deps.run = async (cmd, args) => (args[0] === 'query' ? { code: 1, out: 'ERROR: Access is denied.' } : realRun(cmd, args));
err = null; try { await wq.state(); } catch (e) { err = e.message; }
check(/could not be read \(ERROR: Access is denied/.test(err || ''), `a failed read is said (${err})`);
err = null; try { await wq.set('appsDark', true); } catch (e) { err = e.message; }
check(/could not be read/.test(err || '') && !calls.some((c) => c[1] === 'add') && !fs.existsSync(deps.backups), 'a failed read: no backup, no write');
deps.run = realRun;

// ---- one switch ----
reset();
let r = await wq.set('appsDark', true);
check(r.ok && r.switches.find((x) => x.id === 'appsDark').on === true && reg[P].AppsUseLightTheme === 0, 'dark mode for apps: AppsUseLightTheme 0, read back');
check(r.text === 'Dark mode for apps: off → on', `the change is said (${r.text})`);
const adds = calls.filter((c) => c[1] === 'add');
check(adds.length === 1 && adds[0][2] === P && adds[0][4] === 'AppsUseLightTheme' && adds[0][8] === '0', 'exactly one reg add, of that value');
const addAt = calls.findIndex((c) => c[1] === 'add');
check(calls.slice(addAt + 1).some((c) => c[1] === 'query'), 'read back after the write');
const files = fs.readdirSync(deps.backups);
check(files.length === 1 && r.backup === files[0], 'one backup, named in the answer');
const b = JSON.parse(fs.readFileSync(path.join(deps.backups, files[0]), 'utf8'));
check(b.device === 'windows-settings' && b.data.appsDark.value === 1 && b.data.windowsDark.value === null && b.data.hiddenFiles.value === 2, 'the backup holds every value as it was before (null = none)');
check(announced === 1, 'Windows told the setting changed');

r = await wq.set('appsDark', true);
check(r.ok && /already on/.test(r.text) && calls.filter((c) => c[1] === 'add').length === 1, 'already on: nothing written');
check(fs.readdirSync(deps.backups).length === 1, 'already on: no new backup');

reset();
r = await wq.set('hiddenFiles', true);
check(reg[A].Hidden === 1 && r.switches.find((x) => x.id === 'hiddenFiles').on === true, 'show hidden files: Hidden 1');
r = await wq.set('hiddenFiles', false);
check(reg[A].Hidden === 2, 'hide hidden files: Hidden 2 (not 0)');
check(reg[A].ShowSuperHidden === 0, 'protected system files are never shown');
r = await wq.set('fileExtensions', true);
check(reg[A].HideFileExt === 0, 'show extensions: HideFileExt 0');
r = await wq.set('windowsDark', false);
check(reg[P].SystemUsesLightTheme === 1 && /not set → off/.test(r.text), 'a value that was not set: created, said as "not set"');

// ---- failures ----
reset(); ignoreWrite = true;
err = null; try { await wq.set('transparency', false); } catch (e) { err = e.message; }
check(/read back 1, not 0/.test(err || ''), `a write whose read-back differs fails (${err})`);
reset(); refuseWrite = true;
err = null; try { await wq.set('transparency', false); } catch (e) { err = e.message; }
check(/Windows refused/.test(err || '') && /Access is denied/.test(err), 'reg refused: said');
for (const [id, v, what] of [['toString', true, 'a prototype name'], ['ShowSuperHidden', true, 'a value not on the list'], ['appsDark', 'yes', 'on that is not a boolean'], ['appsDark', 1, 'on as a number']]) {
  reset();
  err = null; try { await wq.set(id, v); } catch (e) { err = e.message; }
  check(err && !calls.some((c) => c[1] === 'add'), `refused, nothing written: ${what}`);
}
reset();
const two = await Promise.allSettled([wq.set('appsDark', true), wq.set('transparency', false)]);
check(two.filter((x) => x.status === 'rejected').length === 1 && /still being made/.test(two.find((x) => x.status === 'rejected').reason.message), 'one change at a time');

// every write: HKCU only, a REG_DWORD, one of the five values
const names = new Set(Object.values(wq.SWITCHES).map((x) => `${x.key}|${x.name}`));
check(Object.values(wq.SWITCHES).every((x) => x.key.startsWith('HKCU\\')), 'every switch is per-user (no administrator)');
check(names.size === 5, 'five distinct values');

// ---- pages: a fixed list ----
let started = [];
deps.start = (cmd, args) => started.push([cmd, ...args]);
check((await wq.open('volume-mixer')).ok && started[0][0] === 'explorer.exe' && started[0][1] === 'ms-settings:apps-volume', 'a page: explorer.exe ms-settings:<page>');
started = [];
check((await wq.open('device-manager')).ok && started[0].join(' ') === 'control.exe hdwwiz.cpl', 'Device Manager: its control panel (Windows prompts when needed)');
started = [];
check((await wq.open('device-manager')).ok && started[0].join(' ') === 'control.exe hdwwiz.cpl' && focused > 0, 'Device Manager: opened through control.exe and brought to front');
deps.start = async () => { throw new Error('The requested operation requires elevation.'); };
err = null; try { await wq.open('sound'); } catch (e) { err = e.message; }
check(/Windows did not open Sound \(The requested operation requires elevation/.test(err || ''), `a program Windows would not start: said, not ok (${err})`);
deps.start = (cmd, args) => { started.push([cmd, ...args]); };
for (const bad of ['', 'toString', '__proto__', 'ms-settings:sound', 'cmd.exe', '../x']) {
  started = []; err = null; try { await wq.open(bad); } catch (e) { err = e.message; }
  check(err === 'unknown settings page' && !started.length, `not on the list, nothing started: "${bad}"`);
}
check(wq.PAGES.every((p) => (p.run[0] === 'explorer.exe' && p.run[1].length === 1 && /^ms-settings:[a-z-]+$/.test(p.run[1][0]))
  || (p.run[0] === 'control.exe' && p.run[1].length === 1 && /^[a-z]+\.cpl$/.test(p.run[1][0]))
  || (p.id === 'task-manager' && p.run[0] === 'cmd.exe' && p.run[1].join(' ') === '/d /c start "" taskmgr.exe')), 'every page is a Settings page, a control panel, or Task Manager');
check(new Set(wq.PAGES.map((p) => p.id)).size === wq.PAGES.length, 'page ids are unique');
s = await wq.state();
check(s.pages.length === wq.PAGES.length && s.pages.every((p) => p.id && p.group && p.title && p.hint && !('run' in p)), 'the page list sent to the window carries no commands');

// the demo card's pages are real ones, word for word
const cardSrc = fs.readFileSync(new URL('../public/ui/windows-card.js', import.meta.url), 'utf8');
const demoPages = [...cardSrc.slice(cardSrc.indexOf('const DEMO_PAGES'), cardSrc.indexOf('.map(', cardSrc.indexOf('const DEMO_PAGES'))).matchAll(/\['([\w-]+)', '([^']+)', '([^']+)', (?:'([^']*)'|"([^"]*)")\]/g)];
check(demoPages.length >= 10, `demo pages found (${demoPages.length})`);
for (const [, id, group, title, h1, h2] of demoPages) {
  const p = wq.PAGES.find((x) => x.id === id);
  check(p && p.group === group && p.title === title && p.hint === (h1 ?? h2), `demo page matches the real list: ${id}`);
}

// ---- the routes ----
const answer = async (method, p, body) => {
  let out = null;
  await wq.handle({ method }, null, new URL(`http://x${p}`), { send: (_r, code, j) => { out = { code, j }; }, readBody: async () => body, backups: deps.backups });
  return out;
};
reset();
let a = await answer('GET', '/api/windows-quick');
check(a.code === 200 && a.j.ok && a.j.switches.length === 5, 'GET /api/windows-quick');
a = await answer('POST', '/api/windows-quick/set', { id: 'fileExtensions', on: true });
check(a.code === 200 && a.j.ok && reg[A].HideFileExt === 0, 'POST /api/windows-quick/set');
a = await answer('POST', '/api/windows-quick/set', { id: 'nope', on: true });
check(a.code === 400 && a.j.ok === false && /unknown/.test(a.j.why), 'POST set: an unknown id is a 400 with why');
started = [];
a = await answer('POST', '/api/windows-quick/open', { id: 'sound' });
check(a.code === 200 && started.length === 1, 'POST /api/windows-quick/open');
a = await answer('POST', '/api/windows-quick/open', { id: 'calc' });
check(a.code === 400 && started.length === 1, 'POST open: refused off the list');
check(wq.handles('/api/windows-quick') && wq.handles('/api/windows-quick/set') && !wq.handles('/api/windows'), 'handles only its own routes');

// the card is on the PC page and the server routes it
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const fans = fs.readFileSync(path.join(here, '..', 'public', 'pages', 'fans.js'), 'utf8');
check(/import \{ windowsCard \} from '\.\.\/ui\/windows-card\.js'/.test(fans) && /windowsCard\(rerender\)/.test(fans), 'the PC page shows the Windows settings card');
const server = fs.readFileSync(path.join(here, '..', 'server.js'), 'utf8');
check(/require\('\.\/helpers\/windows-quick'\)\.handles\(url\.pathname\)/.test(server), 'server.js routes /api/windows-quick');

fs.rmSync(root, { recursive: true, force: true });
if (fails.length) { console.log(`windows-quick: ${fails.length} failed`); for (const f of fails) console.log('  FAIL', f); process.exit(1); }
console.log('windows-quick: all checks passed');
