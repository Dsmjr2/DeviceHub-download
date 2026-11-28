// Windows settings on the PC page (26 Nov 2026; the request: "settings that people would need to go to different screens
// on windows"). Two parts, both on one card (public/ui/windows-card.js):
//   - a few switches people otherwise dig through Personalization > Colors and File Explorer's options for: dark mode for
//     apps, dark mode for Windows, transparency effects, file name extensions, hidden files. Each is one per-user
//     (HKCU) DWORD, written with the person's own rights (reg.exe, no administrator), the values backed up to backups\
//     before the write and read back after; a read-back that differs is reported as failed. Windows is then told the
//     setting changed (WM_SETTINGCHANGE "ImmersiveColorSet" and Explorer's refresh) so it shows at once.
//   - the Windows Settings and Control Panel pages people hunt for, one click each, from the fixed list PAGES below
//     (nothing else is ever started; the same way helpers/pc-check.js PC_SETTINGS opens its pages).
// Routes (wired in server.js):
//   GET  /api/windows-quick        { ok, switches: [{ id, title, desc, on }], pages: [{ id, group, title, hint }] }
//   POST /api/windows-quick/set    { id, on }: one switch, backed up, written, read back
//   POST /api/windows-quick/open   { id }: one page from PAGES
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PERSONALIZE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
const ADVANCED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced';
// on/off: the DWORD each state writes; def: what Windows does with no value (null = it depends on the Windows version,
// so the switch shows as not known until it is set)
const SWITCHES = {
  appsDark: { key: PERSONALIZE, name: 'AppsUseLightTheme', on: 0, off: 1, def: false, title: 'Dark mode for apps', desc: 'Settings, File Explorer and the apps that follow Windows.' },
  windowsDark: { key: PERSONALIZE, name: 'SystemUsesLightTheme', on: 0, off: 1, def: null, title: 'Dark mode for Windows', desc: 'The taskbar, Start and notifications.' },
  transparency: { key: PERSONALIZE, name: 'EnableTransparency', on: 1, off: 0, def: true, title: 'Transparency effects', desc: 'See-through taskbar, Start and windows. Off is a little lighter on older PCs.' },
  fileExtensions: { key: ADVANCED, name: 'HideFileExt', on: 0, off: 1, def: false, title: 'Show file name extensions', desc: 'report.pdf instead of report, in File Explorer.' },
  hiddenFiles: { key: ADVANCED, name: 'Hidden', on: 1, off: 2, def: false, title: 'Show hidden files', desc: 'Hidden files and folders such as AppData, in File Explorer.' },
};
const ms = (page) => ['explorer.exe', [`ms-settings:${page}`]];
// [id, group, title, hint, command]; the group order is the order shown
const PAGES = [
  ['sound', 'Sound', 'Sound', 'Output and input device, volume', ms('sound')],
  ['volume-mixer', 'Sound', 'Volume mixer', 'Each app\'s volume and device', ms('apps-volume')],
  ['sound-devices', 'Sound', 'Sound control panel', 'Playback and recording devices, the classic panel', ['control.exe', ['mmsys.cpl']]],
  ['display', 'Display', 'Display', 'Scale, resolution, arrangement', ms('display')],
  ['nightlight', 'Display', 'Night light', 'Warmer colours in the evening', ms('nightlight')],
  ['graphics', 'Display', 'Graphics', 'Which graphics card each app uses', ms('display-advancedgraphics')],
  ['background', 'Display', 'Background', 'Wallpaper and slideshow', ms('personalization-background')],
  ['taskbar', 'Display', 'Taskbar', 'Icons, alignment, hiding', ms('taskbar')],
  ['bluetooth', 'Devices', 'Bluetooth & devices', 'Pair and remove devices', ms('bluetooth')],
  ['mouse', 'Devices', 'Mouse', 'Buttons, scrolling, pointer', ms('mousetouchpad')],
  ['keyboard', 'Devices', 'Typing and keyboard', 'Languages, layouts, text suggestions', ms('typing')],
  ['printers', 'Devices', 'Printers & scanners', 'Add or remove a printer', ms('printers')],
  ['device-manager', 'Devices', 'Device Manager', 'Drivers and hardware problems', ['control.exe', ['hdwwiz.cpl']]],
  ['notifications', 'System', 'Notifications', 'Do not disturb, which apps may notify', ms('notifications')],
  ['power', 'System', 'Power', 'Power mode, sleep and screen off', ms('powersleep')],
  ['storage', 'System', 'Storage', 'Free up space, Storage Sense', ms('storagesense')],
  ['clipboard', 'System', 'Clipboard', 'Clipboard history (Win+V)', ms('clipboard')],
  ['date-time', 'System', 'Date & time', 'Time zone and clock sync', ms('dateandtime')],
  ['windows-update', 'System', 'Windows Update', 'Updates and restarts', ms('windowsupdate')],
  // Task Manager asks for administrator rights where the person has them: started directly it fails (740), so it goes
  // through cmd's start (ShellExecute), which shows Windows' own prompt when one is needed
  ['task-manager', 'System', 'Task Manager', 'What is running, start-up apps', ['cmd.exe', ['/d', '/c', 'start', '""', 'taskmgr.exe']]],
  ['apps', 'Apps', 'Installed apps', 'Uninstall or change an app', ms('appsfeatures')],
  ['default-apps', 'Apps', 'Default apps', 'Which app opens each file and link', ms('defaultapps')],
  ['game-mode', 'Apps', 'Game Mode', 'Windows\' own game setting', ms('gaming-gamemode')],
  ['game-bar', 'Apps', 'Game Bar', 'Win+G overlay and its shortcuts', ms('gaming-gamebar')],
  ['network', 'Network & privacy', 'Network & internet', 'Wi-Fi, Ethernet, VPN', ms('network-status')],
  ['microphone-privacy', 'Network & privacy', 'Microphone access', 'Which apps may use the microphone', ms('privacy-microphone')],
  ['camera-privacy', 'Network & privacy', 'Camera access', 'Which apps may use the camera', ms('privacy-webcam')],
].map(([id, group, title, hint, run]) => ({ id, group, title, hint, run }));
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ---- the parts that touch Windows, swappable for tests (tests/windows-quick.mjs) ----
const deps = {
  backups: path.join(__dirname, '..', 'backups'),
  now: () => new Date(),
  // reg.exe with the person's own rights: { code, out }
  run: (cmd, args) => new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 15000 }, (err, out, errOut) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${out || ''}${errOut || ''}` }))),
  // resolves once the program started, rejects when Windows would not start it (said on the card)
  start: (cmd, args) => new Promise((resolve, reject) => { const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: cmd === 'cmd.exe' }); c.on('error', reject); c.on('spawn', () => { c.unref(); resolve(); }); }),
  // tells running apps the theme changed and Explorer to redraw (best effort: the value is already saved)
  announce: () => new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ANNOUNCE], { windowsHide: true, timeout: 20000 }, () => resolve())),
};
const ANNOUNCE = "Add-Type -Namespace DH -Name Win -MemberDefinition '[DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr h, uint m, System.UIntPtr w, string l, uint f, uint t, out System.UIntPtr r); [DllImport(\"shell32.dll\")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);'; $r = [System.UIntPtr]::Zero; [void][DH.Win]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'ImmersiveColorSet', 2, 3000, [ref]$r); [void][DH.Win]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'ShellState', 2, 3000, [ref]$r); [DH.Win]::SHChangeNotify(0x08000000, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero)";

// reg query <key> output -> { name: number } for its DWORD values; a key that is not there reads as no values
function parseQuery(out) {
  const values = {};
  for (const line of String(out || '').split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+REG_DWORD\s+0x([0-9a-f]+)\s*$/i.exec(line);
    if (m) values[m[1]] = parseInt(m[2], 16);
  }
  return values;
}
async function readKey(key) {
  const r = await deps.run('reg.exe', ['query', key]);
  if (r.code === 0) return parseQuery(r.out);
  if (/unable to find/i.test(r.out)) return {};
  throw new Error(`Windows' settings could not be read (${r.out.trim().split(/\r?\n/)[0] || `reg exit ${r.code}`})`);
}
// every switch: its raw value and on (true, false, or null when Windows has none and its default is not known)
async function readAll() {
  const keys = {};
  for (const k of new Set(Object.values(SWITCHES).map((s) => s.key))) keys[k] = await readKey(k);
  const out = {};
  for (const [id, s] of Object.entries(SWITCHES)) {
    const raw = own(keys[s.key], s.name) ? keys[s.key][s.name] : null;
    // a value that is neither (set by another tool) reads as not known; a click then sets it plainly
    out[id] = { raw, on: raw == null ? s.def : raw === s.on ? true : raw === s.off ? false : null };
  }
  return out;
}

const pagesOut = () => PAGES.map(({ id, group, title, hint }) => ({ id, group, title, hint }));
async function state() {
  const v = await readAll();
  return { ok: true, switches: Object.entries(SWITCHES).map(([id, s]) => ({ id, title: s.title, desc: s.desc, on: v[id].on })), pages: pagesOut() };
}

let busy = false;
async function set(id, on) {
  if (!own(SWITCHES, id)) throw new Error('unknown Windows setting');
  if (typeof on !== 'boolean') throw new Error('on must be true or false');
  if (busy) throw new Error('another change is still being made');
  busy = true;
  try {
    const s = SWITCHES[id];
    const before = await readAll();
    const want = on ? s.on : s.off;
    if (before[id].raw === want) return { ...(await state()), text: `${s.title}: already ${on ? 'on' : 'off'}` };
    // the backup first: every switch's value as Windows had it (null = no value)
    fs.mkdirSync(deps.backups, { recursive: true });
    const backup = path.join(deps.backups, `windows-settings-${deps.now().toISOString().replace(/[:.]/g, '-')}.json`);
    const data = Object.fromEntries(Object.entries(SWITCHES).map(([k, x]) => [k, { key: x.key, name: x.name, value: before[k].raw }]));
    fs.writeFileSync(backup, JSON.stringify({ device: 'windows-settings', takenAt: deps.now(), why: `before ${id}`, data }, null, 2));
    const w = await deps.run('reg.exe', ['add', s.key, '/v', s.name, '/t', 'REG_DWORD', '/d', String(want), '/f']);
    if (w.code !== 0) throw new Error(`Windows refused the change (${w.out.trim().split(/\r?\n/)[0] || `reg exit ${w.code}`})`);
    const after = await readAll();
    if (after[id].raw !== want) throw new Error(`read back ${after[id].raw == null ? 'nothing' : after[id].raw}, not ${want}`);
    deps.announce().catch(() => {});   // not awaited: a window slow to answer it must not hold the click
    const was = before[id].on == null ? 'not set' : before[id].on ? 'on' : 'off';
    return { ...(await state()), text: `${s.title}: ${was} → ${on ? 'on' : 'off'}`, backup: path.basename(backup) };
  } finally { busy = false; }
}

async function open(id) {
  const p = PAGES.find((x) => x.id === id);
  if (!p) throw new Error('unknown settings page');
  try { await deps.start(p.run[0], p.run[1]); } catch (e) { throw new Error(`Windows did not open ${p.title} (${e.message})`); }
  return { ok: true };
}

const handles = (p) => p === '/api/windows-quick' || p.startsWith('/api/windows-quick/');
async function handle(req, res, url, { send, readBody, backups, log = () => {} }) {
  const p = url.pathname;
  if (backups) deps.backups = backups;
  try {
    if (p === '/api/windows-quick' && req.method === 'GET') return send(res, 200, await state());
    if (p === '/api/windows-quick/set' && req.method === 'POST') {
      const { id, on } = await readBody(req);
      const r = await set(String(id || ''), on);
      log(`[windows] ${r.text}${r.backup ? ` (backup ${r.backup})` : ''}`);
      return send(res, 200, r);
    }
    if (p === '/api/windows-quick/open' && req.method === 'POST') {
      const { id } = await readBody(req);
      return send(res, 200, await open(String(id || '')));
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) { return send(res, 400, { ok: false, why: e.message, error: e.message }); }
}

module.exports = { handle, handles, state, set, open, SWITCHES, PAGES, _test: { deps, parseQuery, readAll } };
