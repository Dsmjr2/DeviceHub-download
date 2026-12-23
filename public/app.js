// DeviceHub shell: navigation, routing, shortcuts and the command palette.
import { h, icon, $, dateTime } from './ui/dom.js';
import { setCommands, openPalette, toast } from './ui/overlay.js';
import { paintLive } from './ui/live-art.js';
import { devices, register, connect, onChange, startPolling, markMissing, setDemo, isBusy, useRemote, shownDevices } from './core/devices.js';
import { env } from './core/env.js';
import { setGlow, loadArtStyle } from './core/theme.js';
import { artDefs, setKeyboardLayout } from './ui/art.js';
import mouse from './devices/mouse-adapter.js';
import headset from './devices/headset-adapter.js';
import keyboard from './devices/keyboard-adapter.js';
import { demoAdapters } from './devices/demo.js';
import { useDemoHistory } from './ui/battery-chart.js';
import { useDemoEstimate } from './ui/controls.js';
import { dropdownOpen } from './ui/dropdown.js';
import { commands } from './core/commands.js';
import { startAutoSwitch, loadSettings, auto } from './core/autoswitch.js';
import { firstStart } from './core/first-run.js';
import { everyVisible, isHidden } from './core/visible-timer.js';
import { startEvents, onEvent, streamUp } from './core/events.js';
import { startIdleClose, unsavedWatcher } from './core/idle-close.js';
import { displayWaiting } from './ui/display-settings.js';
import { offerInstall } from './ui/install-app.js';   // Install as a Chrome app (Settings > Startup; ?install)
import { defaultTokens, orderTokens, moveToken, isGroup, loadOrder, savedOrder, saveOrder, onOrderChange } from './core/rail-order.js';

// Demo mode: ?demo on the local server, or always in the shareable build (index sets window.DEVICEHUB_DEMO).
const DEMO = new URLSearchParams(location.search).has('demo') || window.DEVICEHUB_DEMO === true;
env.toast = toast;
setDemo(DEMO);
// Normally the server's background agent owns the devices and this window is its client (no permission prompts,
// works with the window closed). Without an agent, the window connects through the browser's WebHID itself.
let AGENT = false;
if (!DEMO) { try { AGENT = (await (await fetch('/api/agent-config')).json()).agent; } catch {} }
let REMOTE = false;
if (AGENT) {
  // The agent owns the devices; while it starts up, wait for it (up to 30 s) rather than opening them here too.
  for (let i = 0; i < 30 && !(REMOTE = await useRemote()); i++) await new Promise((r) => setTimeout(r, 1000));
}
// Without an agent (DEVICEHUB_AGENT=0 or an older server) the window connects through WebHID itself.
const LOCAL = !DEMO && !AGENT;
// the window's one live stream (core/events.js; already open when the agent answered): DeviceHub says what changed, so
// the window polls nothing it can be told (27 Oct 2026). Demo mode has none and keeps its version check.
if (!DEMO) startEvents();
const adapters = DEMO ? demoAdapters() : [mouse, headset, keyboard];
if (!REMOTE) adapters.forEach(register);
// demo mode's pretend added device (?demo&added, public/devices/demo.js): its graph readings and time left are its own
if (DEMO) for (const a of adapters) if (a.demoHistory) { useDemoHistory(a.id, a.demoHistory); if (a.demoEstimate) useDemoEstimate(a.id, a.demoEstimate); }

// Each page's code loads the first time the page is opened (27 Oct 2026: the window opens faster and holds less; it
// loaded all fourteen pages, and everything they use, before drawing the first). The sidebar and Search need only the
// id, title and icon, listed here (tests/lazy-pages.mjs checks they match each page's own); device and rail as on the page.
const page = (id, title, icon, load, more = {}) => ({ id, title, icon, load, ...more });
const PAGES = [
  page('overview', 'Overview', 'overview', () => import('./pages/overview.js')),
  page('setup', 'Setup', 'check', () => import('./pages/setup.js')),
  page('mouse', 'Mouse', 'mouse', () => import('./pages/mouse.js'), { device: 'mouse' }),
  page('headset', 'Headset', 'headset', () => import('./pages/headset.js'), { device: 'headset' }),
  page('keyboard', 'Keyboard', 'keyboard', () => import('./pages/keyboard.js'), { device: 'keyboard' }),
  page('fans', 'PC', 'fan', () => import('./pages/fans.js')),
  page('lighting', 'Lighting', 'lighting', () => import('./pages/lighting.js')),
  page('monitors', 'Monitors', 'monitor', () => import('./pages/monitors.js')),
  page('wallpapers', 'Wallpapers', 'wallpapers', () => import('./pages/wallpapers.js')),
  page('profiles', 'Profiles', 'profiles', () => import('./pages/profiles.js')),
  page('backups', 'Backups', 'backups', () => import('./pages/backups.js'), { rail: false }),
  page('settings', 'Settings', 'settings', () => import('./pages/settings.js')),
  page('learn', 'Learn a device', 'plug', () => import('./pages/learn.js')),
  page('supported', 'Supported devices', 'plug', () => import('./pages/supported.js'), { rail: false }),
  // only on a PC with a battery (29 Oct 2026; pages/laptop.js): battery health and power modes. Last, so Alt+1 to Alt+8
  // keep their pages; the sidebar shows it at the end of Desk.
  page('laptop', 'Laptop', 'bolt', () => import('./pages/laptop.js'), { laptopOnly: true }),
];
// a page's code (p.code, its default export), loaded once; a load that failed (DeviceHub restarting) is tried again
// the next time the page is opened
function loadPage(p) {
  p.loading ??= p.load().then((m) => { p.code = m.default; if (m.setupNeeds) useSetup(m); }, (e) => { p.loading = null; throw e; });
  return p.loading;
}
// devices added on this PC (my-devices/, 21 Oct 2026): a page each, after the built-in devices
// A device whose driver arrives after the window opened (installed from the library, loaded a moment late, plugged in)
// gets its page and sidebar entry then (23 Oct 2026, a friend's HyperX headset: its tile did nothing, as no page had
// been made for it, and a click fell back to the Overview)
// its title and icon by the same rule as pages/my-device.js devicePage, which is loaded when the page is first opened
const KIND_ICON = { mouse: 'mouse', headset: 'headset', keyboard: 'keyboard' };
function ensureDevicePages() {
  if (!(REMOTE || DEMO)) return false;
  let added = false;
  for (const d of Object.values(devices)) {
    if (!d.adapter?.plugin || PAGES.some((p) => p.id === d.id)) continue;
    const id = d.id;
    PAGES.splice(PAGES.findIndex((p) => p.id === 'fans'), 0, page(id, d.adapter.title, KIND_ICON[String(d.adapter.kind || '').toLowerCase()] || 'plug',
      () => import('./pages/my-device.js').then((m) => ({ default: m.devicePage(id) })), { device: id }));
    added = true;
  }
  return added;
}
ensureDevicePages();
let current = null;

// ---------- hover tilt ----------
// while the pointer is over a device tile or a device page's picture, the drawing leans gently toward it (style.css);
// coalesced to once per display frame so 1000Hz–8000Hz gaming mice never cause layout thrashing.
let tilted = null, tiltRaf = 0, lastMoveEvent = null;
document.addEventListener('pointermove', (e) => {
  lastMoveEvent = e;
  if (tiltRaf) return;
  tiltRaf = requestAnimationFrame(() => {
    tiltRaf = 0;
    const ev = lastMoveEvent;
    if (!ev) return;
    const host = ev.target?.closest?.('.bay, .hero-art');
    const art = host?.querySelector('.art.mark');
    if (tilted && tilted !== art) { tilted.style.removeProperty('--tx'); tilted.style.removeProperty('--ty'); }
    tilted = art || null;
    if (!art) return;
    const r = host.getBoundingClientRect();
    art.style.setProperty('--tx', ((ev.clientX - r.left) / r.width - .5).toFixed(3));
    art.style.setProperty('--ty', ((ev.clientY - r.top) / r.height - .5).toFixed(3));
  });
}, { passive: true });

// ---------- rail ----------
const SETUP = ['fans', 'laptop', 'lighting', 'monitors', 'wallpapers'];
// the Laptop page shows in the sidebar only on a PC with a battery (told on the live stream's hello and power events;
// ?demo&laptop shows it in demo mode)
let isLaptop = DEMO && new URLSearchParams(location.search).has('laptop');
const seeBattery = (p) => { if (!DEMO && p?.hasBattery && !isLaptop) { isLaptop = true; buildRail(); } };
const shown = (p) => !p.laptopOnly || isLaptop;
// a device page only for a device this PC has, as in the sidebar (1 Nov 2026, a new-setup audit: Search and Alt+3 opened
// the Pulsar mouse page, "Close the Pulsar app first", on a PC with no such mouse)
const reachable = (p) => shown(p) && (!p.device || shownDevices().some((d) => d.id === p.device));
// The sidebar's entries in the person's own order (17 Nov 2026, Shawn: "make the tabs on the left side easily draggable
// so I can change the layout"; public/core/rail-order.js): Overview and Setup, then Devices, Desk and App as usual
// (20 Oct 2026, seven entries were one long list; "Desk" took Wallpapers on 22 Oct), each entry where it was dragged.
const GROUP_NAMES = { '#devices': 'Devices', '#desk': 'Desk', '#app': 'App' };
function railTokens() {
  return orderTokens(savedOrder(), defaultTokens({
    top: ['overview', 'setup'],
    devices: PAGES.filter((p) => p.device).map((p) => p.id),
    desk: PAGES.filter((p) => SETUP.includes(p.id) && shown(p)).map((p) => p.id),
    // rail: false = reached from another page only (Supported devices: Settings and Search; Learn a device is listed here too, 22 Oct 2026)
    app: PAGES.filter((p) => !p.device && p.id !== 'overview' && p.id !== 'setup' && p.rail !== false && !SETUP.includes(p.id)).map((p) => p.id),
  }));
}
function buildRail() {
  const rail = $('#rail');
  // its name for a screen reader too (31 Oct 2026: on a narrow window only the icon shows); draggable: the order is the
  // person's (railDrag below)
  const navBtn = (p) => h('button', { class: 'nav', dataset: { page: p.id }, 'aria-label': p.title, draggable: 'true', onclick: () => go(p.id) },
    icon(p.icon), h('span', {}, p.title), p.device ? h('span', { class: 'dot', dataset: { dev: p.device } }) : null,
    p.id === 'setup' ? h('span', { class: 'nav-count', hidden: true }) : null,
    p.id === 'backups' ? h('span', { class: 'nav-shield', title: 'Checking backups…' }, icon('shield')) : null);
  if (!document.querySelector('.art-defs')) document.body.prepend(artDefs());
  rail.replaceChildren(
    h('div', { class: 'brand' }, h('img', { class: 'brand-mark', src: '/icon-64.png', alt: '' }), h('div', {}, 'DeviceHub', DEMO ? h('small', {}, 'Demo mode') : null)),
    // Setup right under the Overview by default (22 Oct 2026, Shawn: "I want the setup to all be on one page")
    ...railTokens().map((t) => (isGroup(t) ? h('div', { class: 'nav-label', dataset: { group: t } }, GROUP_NAMES[t]) : navBtn(PAGES.find((p) => p.id === t)))),
    h('div', { class: 'rail-foot' },
      h('button', { class: 'cmd-hint', onclick: openPalette }, icon('search'), h('span', {}, 'Search'))),
  );
  buildTabbar(navBtn);
  paintRail();
}

// Phone width (16 Dec 2026 redesign, fix 9: the top icon rail cut its last icon off): five named tabs along the bottom.
// Devices and More open a short sheet with the sidebar's own entries (same buttons, same order); the rail stays for
// wider windows. Shown by CSS below 820px only.
const TAB_PC = ['fans', 'laptop', 'lighting', 'monitors', 'wallpapers'];
function buildTabbar(navBtn) {
  let bar = $('#tabbar');
  if (!bar) { bar = h('nav', { id: 'tabbar', class: 'tabbar', 'aria-label': 'Main' }); document.body.append(bar); }
  const tokens = railTokens().filter((t) => !isGroup(t));
  const devs = tokens.filter((t) => PAGES.find((p) => p.id === t)?.device);
  const more = tokens.filter((t) => !devs.includes(t) && !['overview', 'fans', 'profiles'].includes(t));
  const sheet = (ids) => {
    $('#tab-sheet')?.close?.();
    const close = () => { $('#tab-sheet')?.remove(); document.removeEventListener('keydown', esc); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    const box = h('div', { id: 'tab-sheet', class: 'tab-sheet', onclick: (e) => { if (e.target === box || e.target.closest('.nav')) close(); } },
      h('div', { class: 'tab-sheet-box', role: 'menu' }, ...ids.map((id) => PAGES.find((p) => p.id === id)).filter((p) => p && shown(p)).map(navBtn)));
    box.close = close;
    document.body.append(box);
    document.addEventListener('keydown', esc);
    paintRail();
    box.querySelector('.nav:not([hidden])')?.focus();
  };
  const tab = (key, label, ic, run) => h('button', { class: 'tab', dataset: { tab: key }, onclick: run }, icon(ic), h('span', {}, label));
  bar.replaceChildren(
    tab('overview', 'Overview', 'overview', () => go('overview')),
    tab('devices', 'Devices', 'mouse', () => (devs.length === 1 ? go(devs[0]) : sheet(devs))),
    tab('fans', 'PC', 'fan', () => go('fans')),
    tab('profiles', 'Profiles', 'profiles', () => go('profiles')),
    tab('more', 'More', 'settings', () => sheet(more)));
  bar.dataset.devs = devs.join(' ');
  bar.dataset.more = more.join(' ');
}
function paintTabbar() {
  const bar = $('#tabbar');
  if (!bar) return;
  const id = current?.id || 'overview';
  const key = ['overview', 'fans', 'profiles'].includes(id) ? id : (bar.dataset.devs || '').split(' ').includes(id) ? 'devices' : 'more';
  bar.querySelectorAll('.tab').forEach((t) => { const on = t.dataset.tab === key; t.classList.toggle('active', on); if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
}

// The shield on Backups: green when DeviceHub made a backup in the last 10 minutes (every change makes one), grey
// otherwise; hovering it says when the last one was. The newest backup's time comes on the live stream (core/events.js:
// hello, then backup whenever a file lands in the backups folder; 27 Oct 2026, it was read every 30 s), and it turns
// grey by itself when that time is 10 minutes old.
const FRESH_MS = 10 * 60 * 1000;
let lastBackupAt = null, staleTimer = null;
const setLastBackup = (at) => { lastBackupAt = at ? new Date(at).getTime() || null : null; paintShield(); };
function paintShield() {
  clearTimeout(staleTimer);
  const fresh = lastBackupAt && Date.now() - lastBackupAt < FRESH_MS;
  if (fresh) staleTimer = setTimeout(paintShield, lastBackupAt + FRESH_MS - Date.now() + 50);
  const el = document.querySelector('.nav-shield');
  if (!el) return;
  el.classList.toggle('fresh', !!fresh);
  el.ariaLabel = lastBackupAt ? `Last backup ${dateTime(lastBackupAt)}` : 'No backups yet';
}
onEvent('hello', (x) => setLastBackup(x.backupAt));
onEvent('backup', (x) => setLastBackup(x.at));

// Setup in the sidebar only while something needs the person, with how many (23 Oct 2026, Shawn: "put the set up area
// in settings when its fully set up ... I need the app to recognize when it is and isnt fully set up"); fully set up, it
// is a row in Settings (and in Search), and comes back here by itself when a new device or a problem needs the person.
// Shown while it is still working that out, and while it is the page open.
// While it is still working that out (the first second or so after the window opens) the last answer stands, kept in
// this window's storage, so Setup does not show and then disappear (Shawn, 23 Oct 2026: "setup shows and then
// dissappears for me, it should be more fluid"); it slides in or out when the answer changes.
let setupLast = (() => { try { const v = localStorage.getItem('setup.needs'); return v == null ? null : Number(v); } catch { return null; } })();
function paintSetupNav() {
  const nav = document.querySelector('.nav[data-page="setup"]');
  if (!nav) return;
  const now = setupCode ? setupCode.setupNeeds() : null;
  if (now != null && now !== setupLast) { setupLast = now; try { localStorage.setItem('setup.needs', String(now)); } catch {} }
  const n = now ?? setupLast;
  // not known yet (the first 45 s, with no last answer in this window's storage) hides it, unless it is the page open
  // (27 Oct 2026, Shawn: "why is the setup area showing on my system": a new window showed it for 45 s); a first start
  // opens Setup itself
  const hide = n == null ? !location.hash.startsWith('#/setup') : n === 0;
  if (nav.hidden !== hide) {
    if (!nav.dataset.painted) nav.hidden = hide;   // the first paint: no animation
    else if (hide) { nav.classList.add('nav-out'); setTimeout(() => { if (nav.classList.contains('nav-out')) { nav.hidden = true; nav.classList.remove('nav-out'); } }, 220); }
    else { nav.classList.remove('nav-out'); nav.hidden = false; nav.classList.add('nav-in'); setTimeout(() => nav.classList.remove('nav-in'), 260); }
  }
  nav.dataset.painted = '1';
  const c = nav.querySelector('.nav-count');
  if (c) { c.hidden = !n; c.textContent = n ? String(n) : ''; }
}
// The Setup check lives with the Setup page (pages/setup.js) and reads nothing in the window's first 45 s, so its code
// loads then (27 Oct 2026, pages load when first opened), or sooner when Setup is opened; until then the last answer stands
let setupCode = null;
function useSetup(m) {
  if (setupCode) return;
  setupCode = m;
  m.watchSetup(paintSetupNav);
  paintSetupNav();
}
setTimeout(() => loadPage(PAGES.find((p) => p.id === 'setup')).catch(() => {}), Math.max(0, 46000 - performance.now()));
// what is learning right now (pages/learn.js, loaded when it is first used, says so on env): nothing before then
const learnBusy = () => !!env.learnBusy?.();
const learnThis = async (...a) => (await import('./pages/learn.js')).learnThis(...a);
// A device plugged in while DeviceHub runs (helpers/plug-watch.mjs, 23 Oct 2026, Shawn: "connect and wait"): its
// library driver was installed (Open its page), or DeviceHub can learn it (Learn it for me, one click from here)
env.onNewDevice = (x) => {
  if (x.installed) {
    const detail = x.installed.proven ? 'Connected and ready to customize.' : 'Open to verify and customize.';
    toast(`${x.name} is ready`, 'good', { detail, ms: 15000,
      action: x.installed.id ? { label: 'Open', run: () => { location.hash = `#/${x.installed.id}`; } } : null });
  } else if (x.learn && !x.brand) {
    // a brand DeviceHub does not know (1 Nov 2026, helpers/plug-watch.mjs): no app of its own to drive, so Learn a device
    // opens with it picked, for the person to choose its settings
    toast(`New: ${x.name}`, 'info', { ms: 20000, detail: 'DeviceHub can learn its settings from its own app.',
      action: { label: 'Learn this device', run: async () => { await learnThis(x.vid, x.pid); location.hash = '#/learn'; } } });
  } else if (x.learn) {
    toast(`New: ${x.name}`, 'info', { ms: 20000,
      action: { label: 'Learn this device', run: async () => { await learnThis(x.vid, x.pid, { start: true }); location.hash = '#/learn'; } } });
  }
};
// the Setup check's background look (setupNeeds: ~7 reads) every 5 minutes, only while the window is shown
everyVisible(paintSetupNav, 5 * 60000);
// a heading with nothing shown under it is hidden (no devices at all: no "Devices"; a group emptied by dragging)
function emptyLabels() {
  let label = null, any = false;
  const close = () => { if (label) label.hidden = !any; };
  for (const el of document.querySelectorAll('#rail > .nav, #rail > .nav-label')) {
    if (el.classList.contains('nav-label')) { close(); label = el; any = false; } else if (!el.hidden) any = true;
  }
  close();
}
// Dragging an entry (17 Nov 2026): a thin line shows where it lands; dropped under another heading, it joins that group.
// Alt+Up and Alt+Down move the focused entry one place. Saved at once (settings.json navOrder); Settings > Appearance
// puts the usual order back.
const railTokensNow = () => [...document.querySelectorAll('#rail > .nav[data-page], #rail > .nav-label[data-group]')].map((el) => el.dataset.page || el.dataset.group);
async function moveTo(id, index) {
  const next = moveToken(railTokensNow(), id, index);
  // saveOrder tells onOrderChange, which draws the rail again (below)
  try { await saveOrder(next, DEMO); } catch (e) { toast('Order not saved', 'bad', { detail: e.message }); }
}
function railDrag() {
  const rail = $('#rail');
  let dragId = null, target = null;
  const line = h('div', { class: 'rail-drop', 'aria-hidden': 'true' });
  // where a drop at this point goes: before the first shown entry or heading past the pointer (none: at the end)
  const spot = (e) => {
    const across = getComputedStyle(rail).flexDirection === 'row';
    const items = [...rail.querySelectorAll(':scope > .nav[data-page], :scope > .nav-label[data-group]')].filter((el) => !el.hidden && el.offsetParent !== null && el.dataset.page !== dragId);
    const before = items.find((el) => { const r = el.getBoundingClientRect(); return across ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2; }) || null;
    return { before, last: items[items.length - 1], across };
  };
  const show = ({ before, last, across }) => {
    const ref = before || last;
    if (!ref) return;
    const rr = rail.getBoundingClientRect(), r = ref.getBoundingClientRect();
    line.classList.toggle('across', across);
    if (across) { line.style.left = `${(before ? r.left : r.right) - rr.left + rail.scrollLeft - 1}px`; line.style.top = `${r.top - rr.top}px`; line.style.height = `${r.height}px`; }
    else { line.style.top = `${(before ? r.top : r.bottom) - rr.top + rail.scrollTop - 1}px`; line.style.left = ''; line.style.height = ''; }
    if (!line.isConnected) rail.append(line);
  };
  const end = () => { dragId = null; target = null; line.remove(); rail.querySelector('.nav.dragging')?.classList.remove('dragging'); };
  rail.addEventListener('dragstart', (e) => {
    const b = e.target.closest?.('.nav[data-page]');
    if (!b) return;
    dragId = b.dataset.page;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    requestAnimationFrame(() => b.classList.add('dragging'));
  });
  rail.addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    target = spot(e);
    show(target);
  });
  rail.addEventListener('drop', (e) => {
    if (!dragId) return;
    e.preventDefault();
    const id = dragId, at = target || spot(e);
    const rest = railTokensNow().filter((t) => t !== id);
    const index = at.before ? rest.indexOf(at.before.dataset.page || at.before.dataset.group) : rest.length;
    end();
    if (index >= 0) moveTo(id, index);
  });
  rail.addEventListener('dragend', end);
  rail.addEventListener('keydown', (e) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const b = e.target.closest?.('.nav[data-page]');
    if (!b) return;
    e.preventDefault();
    const id = b.dataset.page, tokens = railTokensNow(), i = tokens.indexOf(id);
    const visible = (t) => isGroup(t) || !document.querySelector(`#rail > .nav[data-page="${t}"]`)?.hidden;
    let index = null;
    if (e.key === 'ArrowUp') { for (let j = i - 1; j >= 0; j--) if (visible(tokens[j])) { index = j; break; } }
    else { for (let j = i + 1; j < tokens.length; j++) if (visible(tokens[j])) { index = j; break; } }
    if (index == null) return;
    moveTo(id, index).then(() => document.querySelector(`#rail > .nav[data-page="${id}"]`)?.focus());
  });
}
function paintRail() {
  paintSetupNav();
  paintShield();
  const setupHidden = document.querySelector('.nav[data-page="setup"]')?.hidden;
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.page === current?.id || (current?.id === 'setup' && setupHidden && b.dataset.page === 'settings')));
  // a device this PC does not have gets no sidebar entry (core/devices.js shownDevices)
  const shown = new Set(shownDevices().map((d) => d.id));
  document.querySelectorAll('.nav .dot[data-dev]').forEach((dot) => { dot.closest('.nav').hidden = !shown.has(dot.dataset.dev); });
  emptyLabels();
  paintTabbar();
  // green connected; off, asleep or not plugged in grey; red only for an error (16 Dec 2026 redesign, fix 3: a headset
  // that is simply switched off is not a fault). The class still names the state; the colours are in style.css.
  document.querySelectorAll('.nav .dot').forEach((dot) => {
    const d = devices[dot.dataset.dev], st = d?.status || 'idle';
    dot.className = `dot ${st === 'connected' && d.id === 'headset' && d.values && d.values.headsetOn === false ? 'off' : st}`;
  });
}

// ---------- routing ----------
function go(id) {
  if (location.hash !== `#/${id}`) location.hash = `#/${id}`;
  else render(true);
}

let pending = false;
let seq = 0; // render counter: a late swap from an older render never replaces a newer page
let loadFresh = false; // a fresh draw asked for while the page's code was loading
function render(fresh) {
  const id = location.hash.replace(/^#\//, '') || 'overview';
  if (ensureDevicePages()) buildRail();
  const page = PAGES.find((p) => p.id === id) || PAGES[0];
  // first time this page is opened: its code loads, then it draws (the page on screen stays until then); a newer render
  // meanwhile wins
  if (!page.code) {
    loadFresh = loadFresh || !!fresh;
    const mySeq = ++seq;
    loadPage(page).then(() => { if (seq !== mySeq) return; const f = loadFresh; loadFresh = false; render(f); },
      (e) => { if (seq === mySeq) toast(`${page.title} did not open`, 'bad', { detail: e?.message || 'Try again.' }); });
    return;
  }
  const code = page.code;
  const changed = page !== current;
  current = page;
  const main = $('#main');
  const scroll = main.scrollTop;
  // the device's color tints only its drawing (--page-tone); controls keep the one calm accent (19 Oct 2026)
  document.documentElement.style.setProperty('--page-tone', code.accent || 'var(--signal)');
  document.documentElement.toggleAttribute('data-device-page', !!code.device);
  document.documentElement.dataset.page = page.id;  // which page is open (style.css: the Mouse page's arrow cursor)
  const el = code.render({ go, fresh: !!fresh, redraw: () => { if (current === page) render(false); } });
  el.classList.add('page');
  if (!changed && !fresh) el.classList.add('no-anim');
  const mySeq = ++seq;
  let swapped = false;
  // keyboard focus survives a redraw of the same page (20 Oct 2026: device pages redraw as readings arrive, which sent a
  // Tab user back to the top every few seconds): the same control gets focus again, found by its name, else its place
  const FOCUSABLE = 'button, input, select, textarea, summary, a[href], [tabindex]:not([tabindex="-1"])';
  const was = !changed && main.contains(document.activeElement) ? document.activeElement : null;
  const wasKey = was && { tag: was.tagName, name: was.getAttribute('aria-label') || was.textContent.trim().slice(0, 60), index: [...main.querySelectorAll(FOCUSABLE)].indexOf(was) };
  const swap = () => {
    if (seq !== mySeq || swapped) return; swapped = true;
    main.replaceChildren(el); main.scrollTop = changed ? 0 : scroll;
    if (wasKey) {
      const all = [...main.querySelectorAll(FOCUSABLE)];
      const same = all.filter((x) => x.tagName === wasKey.tag && (x.getAttribute('aria-label') || x.textContent.trim().slice(0, 60)) === wasKey.name);
      const target = same.length === 1 ? same[0] : same.length ? same.reduce((a, b) => (Math.abs(all.indexOf(b) - wasKey.index) < Math.abs(all.indexOf(a) - wasKey.index) ? b : a)) : all[wasKey.index];
      target?.focus({ preventScroll: true });
    }
  };
  // Pages switch instantly (19 Oct 2026): a cross-fade or fade-in drops the frosted glass while it runs, which showed
  // as a flash on every page change.
  swap();
  paintRail();
  // a window being closed keeps its one-time title until it is gone (core/idle-close.js, helpers/close-app-window.ps1)
  // (30 Nov 2026, Shawn: "remove the top left title, the app already has the large name") one zero-width space: Chrome
  // draws no text in the title bar; the helper's BRAND names the window "DeviceHub" for Windows (winbrand.rs BLANK).
  // Only in DeviceHub's app window: a normal browser tab (the install page, a test) keeps a readable title.
  const appWindow = window.matchMedia?.('(display-mode: standalone)').matches || window.toolbar?.visible === false;
  if (!document.title.startsWith('DeviceHub closing ')) document.title = appWindow ? '​' : page.id === 'overview' ? 'DeviceHub' : `${page.title} · DeviceHub`;
}

// A slider being dragged is never redrawn under the pointer (21 Oct 2026: a reading arriving mid-drag rebuilt the
// page and the slider jumped back): the redraw waits for the release.
let holding = false, heldRender = false;
document.addEventListener('pointerdown', (e) => { if (e.target.closest?.('#main input[type=range]')) holding = true; }, true);
const letGo = () => { if (!holding || dropdownOpen()) return; holding = false; if (heldRender) { heldRender = false; setTimeout(() => render(false), 0); } };
// an open dropdown list (ui/dropdown.js) holds redraws the same way, so a reading never pulls the control out from under it
addEventListener('dropdown-open', () => { holding = true; });
addEventListener('dropdown-closed', letGo);
document.addEventListener('pointerup', letGo, true);
document.addEventListener('pointercancel', letGo, true);

// Re-render the visible page when a device it shows changes (coalesced to one per frame). While the window is hidden
// (minimized, behind a game) nothing is redrawn: a redraw can read (the Overview's Bluetooth batteries, the Setup
// check), so the window waits and redraws once when it is shown again (26 Oct 2026, idle CPU).
let changedWhileHidden = false;
document.addEventListener('visibilitychange', () => { if (!isHidden() && changedWhileHidden) { changedWhileHidden = false; pageChanged('*'); } });
onChange((id) => { if (isHidden()) { changedWhileHidden = true; return; } pageChanged(id); });
function pageChanged(id) {
  if (ensureDevicePages()) buildRail();
  paintLive();
  // another VIA keyboard: its drawing from its own layout (ui/art.js)
  if (id === 'keyboard') setKeyboardLayout(devices.keyboard?.adapter?.session?.layout);
  paintRail();
  const code = current?.code;
  if (!code || (code.watches && !code.watches.includes(id) && id !== '*')) return;
  if (code.keepAlive?.(id)) return;
  if (pending) return;
  pending = true;
  setTimeout(() => { pending = false; if (holding) heldRender = true; else render(false); }, 16); // not rAF: it never fires while the window is hidden
}

window.addEventListener('hashchange', () => render(true));
// the Live battery's readings go on every drawing the moment it appears anywhere in the page (21 Oct 2026: the Overview
// swaps a card's drawing in place, and the new one showed no level)
new MutationObserver((list) => { if (list.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && (n.matches?.('.art') || n.querySelector?.('.art'))))) paintLive(); }).observe($('#main'), { childList: true, subtree: true });
window.addEventListener('keydown', (e) => {
  // Alt+1 to 8: the sidebar's entries as shown, in order (a hidden device page is skipped, not opened)
  if (e.altKey && /^[1-8]$/.test(e.key)) {
    e.preventDefault();
    const nth = [...document.querySelectorAll('#rail .nav[data-page]')].filter((n) => !n.hidden && n.offsetParent !== null)[Number(e.key) - 1];
    if (nth) go(nth.dataset.page);
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }  // Search, from anywhere
});

await loadArtStyle();  // the chosen drawing style and theme (Settings > Appearance)
setCommands((q) => commands(q, { go, pages: PAGES.filter(reachable) }));   // the Laptop page only on a laptop, device pages only for devices here
await loadOrder(DEMO);   // the sidebar's saved order (core/rail-order.js), before its first drawing
onOrderChange(() => buildRail());
railDrag();
buildRail();
setGlow();
// the first time the window opens on this PC: Setup instead of the Overview (core/first-run.js; never on a PC with
// devices seen before or saved profiles). ?demo&first shows it in demo mode.
// a window opened again after it was closed for not being in use (core/idle-close.js): back on the page it was on
if (!DEMO && !location.hash) { try { const r = await (await fetch('/api/window/resume', { cache: 'no-store' })).json(); if (r?.page) history.replaceState(null, '', r.page); } catch {} }
if ((await firstStart({ demo: DEMO, ready: REMOTE || LOCAL, search: location.search, hash: location.hash, devices: Object.values(devices) })).setup) history.replaceState(null, '', '#/setup');
if (!DEMO) offerInstall();
render(true);

// a device change that failed has its own message; it is not an unhandled error as well (core/devices.js marks it shown)
addEventListener('unhandledrejection', (e) => { if (e.reason && e.reason.shown) e.preventDefault(); });

// Close the window after 5 minutes minimized or hidden, when nothing is running (core/idle-close.js; Settings > Startup)
if (!DEMO) {
  const unsaved = unsavedWatcher();
  const idle = startIdleClose({ state: () => ({ busy: isBusy() || !!env.setupBusy?.(), dropdown: dropdownOpen(), learn: learnBusy(), displayKeep: displayWaiting(), unsaved: unsaved() }) });
  // the PC going to sleep closes the window at once (29 Oct 2026, Shawn: "so it doesnt use more resources when my pc is
  // asleep"); on waking, a window nobody is using closes too, in case sleep came before the close finished
  onEvent('sleep', () => { idle.tick('sleep'); });
  onEvent('woke', () => { setTimeout(() => idle.tick('woke'), 5000); });
}

if (REMOTE) {
  loadSettings(); // for the Profiles page; the agent runs auto-switch itself
  env.onRemoteAuto = (a) => { if (a?.settings) Object.assign(auto.settings, a.settings); }; // e.g. toggled from the tray
} else if (AGENT) {
  toast('DeviceHub not responding', 'bad', { detail: 'Quit from the tray icon, then reopen.', ms: 0 });
} else {
  // Reconnect devices this browser already allowed (never shows a prompt), then keep battery fresh.
  if (LOCAL && !('hid' in navigator)) toast('WebHID not available', 'bad', { detail: 'Open DeviceHub in Chrome or Edge.', ms: 0 });
  for (const a of adapters) connect(a.id, false);
  startPolling();
  startAutoSwitch();
}
async function reloadWhenUp() {
  let ok = 0;
  for (let i = 0; i < 60 && ok < 2; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    try { ok = (await fetch('/api/version', { cache: 'no-store' })).ok ? ok + 1 : 0; } catch { ok = 0; }
  }
  location.reload();
}
// Lighter glass on battery: while the battery saver is saving, html[data-saving] drops the panes' blur (style.css).
// Told on the live stream (hello, then power when the saver turns on or off; 27 Oct 2026, it was asked every 30 s).
const paintSaving = (p) => document.documentElement.toggleAttribute('data-saving', !!p?.saving);
onEvent('hello', (p) => { paintSaving(p); seeBattery(p); });
onEvent('power', (p) => { paintSaving(p); seeBattery(p); });

// Pause infinite CSS animations while minimized or behind a game
const syncVisibility = () => {
  const hid = document.hidden;
  document.documentElement.toggleAttribute('data-hidden', hid);
  if (!hid) paintShield();
};
document.addEventListener('visibilitychange', syncVisibility);
syncVisibility();

// Reload by itself when DeviceHub's files are updated (only while nothing is being changed on a device, and, as
// before, once the window is shown). The version comes on the live stream: hello on every (re)open, so a restart with
// new files is seen when it reconnects, and version when a file in public/ changes (27 Oct 2026: it was asked every
// 20 s). Asked every 20 s only while the stream is not open (demo mode, DeviceHub restarting).
let version = null, newVersion = null, reloading = false;
function sawVersion(v) {
  if (!v) return;
  if (!version) version = v;
  else if (v !== version) newVersion = v;
  reloadIfNew();
}
function reloadIfNew() {
  if (!newVersion || reloading || isHidden() || isBusy()) return;
  // new files: reload, but only once DeviceHub answers steadily (19 Oct 2026: a reload during its restart left the
  // window blank)
  reloading = true; toast('DeviceHub updated', 'info', { detail: 'Reloading…' }); reloadWhenUp();
}
onEvent('hello', (x) => sawVersion(x.version));
onEvent('version', (x) => sawVersion(x.version));
document.addEventListener('visibilitychange', reloadIfNew);
everyVisible(async () => {
  if (streamUp()) return reloadIfNew();   // no request: a reload that waited for a device change goes now
  try { sawVersion((await (await fetch('/api/version')).json()).version); } catch {}
}, 20000);
// A new version is ready (24 Oct 2026, Shawn: "I do want you to provide a pop up that says there is an update"): DeviceHub
// checks at start (server.js, helpers/update-notice.mjs); the window asks once per version each time it opens, Update or
// Later. Update runs the same path as Settings' Update button.
// The notice comes on the live stream (hello, or notice the moment the check finds one). Asked at once (1 Nov 2026,
// Shawn: "appear on app startup as a pop up no matter what"; it used to wait 130 s), a few seconds later only while a
// device change runs.
if (!DEMO) {
  let asked = null, later = null;
  const ask = async (n) => {
    if (!n || asked === n.version) return;
    if (isBusy()) { clearTimeout(later); later = setTimeout(() => ask(n), 3000); return; }
    asked = n.version;
    const { modal } = await import('./ui/overlay.js');
    // "DeviceHub 1.5 is ready" and what's new, up to 5 short lines (27 Oct 2026; an older release has only the text)
    const body = n.notes?.length ? h('div', {}, h('p', {}, n.text), h('p', { class: 'muted' }, "What's new:"), h('ul', { class: 'whats-new' }, ...n.notes.map((x) => h('li', {}, x)))) : n.text;
    const go = await modal('Update ready', body, [{ label: 'Later', value: false, kind: 'ghost' }, { label: 'Update', value: true, kind: 'primary' }]);
    // a zip copy with changed files: the text promises a copy of them, so Update asks for that (15 Nov 2026 bug hunt)
    if (go) { location.hash = '#/settings'; (await import('./pages/settings.js')).runSelfUpdate({ overwrite: !!n.blocked, version: n.version || undefined }); }
  };
  onEvent('hello', (x) => ask(x.notice));
  onEvent('notice', (x) => ask(x.notice));
}
// One click, always (24 Oct 2026, Shawn: "why is it making click the buttons twice to update or publish"): a page that
// redraws (Settings does whenever one of its checks answers) replaces the button between the press and the release, and
// the browser then drops the click. When the pressed button is gone by the release, the release clicks the button that
// took its place: the same label, under the pointer.
{
  let pressed = null;
  const labelOf = (b) => (b?.textContent || '').replace(/\s+/g, ' ').trim();
  document.addEventListener('pointerdown', (e) => {
    const b = e.target?.closest?.('button');
    pressed = b && !b.disabled && e.button === 0 ? { b, label: labelOf(b) } : null;
  }, true);
  document.addEventListener('pointerup', (e) => {
    const p = pressed; pressed = null;
    if (!p || p.b.isConnected || e.button !== 0) return;
    const now = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('button');
    if (now && !now.disabled && labelOf(now) === p.label) now.click();
  }, true);
}
if ('serviceWorker' in navigator && !DEMO) navigator.serviceWorker.register('/sw.js').catch(() => {});
if (LOCAL) {
  navigator.hid?.addEventListener('connect', () => { for (const d of Object.values(devices)) if (d.status !== 'connected') connect(d.id, false); });
  navigator.hid?.addEventListener('disconnect', (e) => {
    for (const d of Object.values(devices)) if (d.adapter.owns?.(e.device)) { markMissing(d.id); toast(`${d.adapter.title} disconnected`, 'bad'); }
  });
}
