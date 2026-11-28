// Windows settings, one card on the PC page (26 Nov 2026; helpers/windows-quick.js, /api/windows-quick): the switches
// people otherwise look for in Personalization and File Explorer's options, each backed up and read back, then the
// Windows pages people hunt for, one click each, with a search (it also finds a page by what it holds: "wallpaper"). Windows' own page stays where it is; this only opens it.
import { h } from './dom.js';
import { card, row, toggle, button } from './controls.js';
import { isDemo } from '../core/devices.js';

// demo: some of helpers/windows-quick.js PAGES, word for word (tests/windows-quick.mjs checks they match)
const DEMO_PAGES = [['sound', 'Sound', 'Sound', 'Output and input device, volume'], ['volume-mixer', 'Sound', 'Volume mixer', "Each app's volume and device"],
  ['display', 'Display', 'Display', 'Scale, resolution, arrangement'], ['nightlight', 'Display', 'Night light', 'Warmer colours in the evening'],
  ['background', 'Display', 'Background', 'Wallpaper and slideshow'], ['taskbar', 'Display', 'Taskbar', 'Icons, alignment, hiding'],
  ['bluetooth', 'Devices', 'Bluetooth & devices', 'Pair and remove devices'], ['mouse', 'Devices', 'Mouse', 'Buttons, scrolling, pointer'],
  ['device-manager', 'Devices', 'Device Manager', 'Drivers and hardware problems'], ['notifications', 'System', 'Notifications', 'Do not disturb, which apps may notify'],
  ['storage', 'System', 'Storage', 'Free up space, Storage Sense'], ['windows-update', 'System', 'Windows Update', 'Updates and restarts'],
  ['default-apps', 'Apps', 'Default apps', 'Which app opens each file and link'], ['game-mode', 'Apps', 'Game Mode', "Windows' own game setting"], ['microphone-privacy', 'Network & privacy', 'Microphone access', 'Which apps may use the microphone']]
  .map(([id, group, title, hint]) => ({ id, group, title, hint }));
const DEMO = { ok: true, pages: DEMO_PAGES, switches: [
  { id: 'appsDark', title: 'Dark mode for apps', desc: 'Settings, File Explorer and the apps that follow Windows.', on: true },
  { id: 'windowsDark', title: 'Dark mode for Windows', desc: 'The taskbar, Start and notifications.', on: true },
  { id: 'transparency', title: 'Transparency effects', desc: 'See-through taskbar, Start and windows. Off is a little lighter on older PCs.', on: true },
  { id: 'fileExtensions', title: 'Show file name extensions', desc: 'report.pdf instead of report, in File Explorer.', on: false },
  { id: 'hiddenFiles', title: 'Show hidden files', desc: 'Hidden files and folders such as AppData, in File Explorer.', on: false }] };
let st = null, stAt = 0, waiting = null, note = null, busy = false, query = '', redrawNow = () => {}, gen = 0, noteAt = 0;

async function load(redraw) {
  if (waiting) { waiting.add(redraw); return; }
  waiting = new Set([redraw]);
  const mine = gen;
  let got; try { got = await (await fetch('/api/windows-quick')).json(); } catch { got = { ok: false, why: 'DeviceHub did not answer' }; }
  // a read that began before a change was made is older than the change's own answer: dropped
  if (mine === gen && !busy) { st = got; stAt = Date.now(); }
  if (note && !busy && Date.now() - noteAt > 15000) note = null;   // a result line stays 15 s, then goes
  const all = waiting; waiting = null;
  for (const r of all) r();
}
async function setOne(id, on, redraw) {
  if (busy) return;
  busy = true; gen++; note = 'Changing…'; redraw();
  if (isDemo()) {
    const s = st.switches.find((x) => x.id === id);
    noteAt = Date.now(); note = `Demo: Windows is not changed. ${s.title}: ${s.on ? 'on' : 'off'} → ${on ? 'on' : 'off'}`; s.on = on;
    busy = false; redraw(); return;
  }
  try {
    const r = await fetch('/api/windows-quick/set', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, on }) });
    const j = await r.json();
    if (!j?.ok) throw new Error(j?.why || r.statusText);
    st = j; note = j.text || null; noteAt = stAt = Date.now();
  } catch (e) { note = `Not changed: ${e.message}`; noteAt = Date.now(); stAt = 0; }   // read Windows again on the next redraw
  busy = false;
  redraw();
}
async function openPage(id) {
  noteAt = Date.now();
  if (isDemo()) note = 'Demo: nothing is opened.';
  else try {
    const r = await fetch('/api/windows-quick/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    const j = await r.json().catch(() => null);
    if (!j?.ok) throw new Error(j?.why || r.statusText);
    return;
  } catch (e) { note = `Not opened: ${e.message}`; }
  redrawNow();
}

const matches = (p, q) => !q || `${p.title} ${p.hint} ${p.group}`.toLowerCase().includes(q);
function pageList() {
  const q = query.trim().toLowerCase();
  const shown = (st.pages || []).filter((p) => matches(p, q));
  if (!shown.length) return h('p', { class: 'faint win-pages', style: { margin: '8px 0 0' } }, 'No Windows page matches that.');
  const groups = [...new Set(shown.map((p) => p.group))];
  return h('div', { class: 'win-pages' }, ...groups.map((g) => h('div', { style: { margin: '10px 0 0' } },
    h('div', { class: 'faint', style: { fontSize: '12px', textTransform: 'uppercase', letterSpacing: '.04em', margin: '0 0 6px' } }, g),
    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } }, ...shown.filter((p) => p.group === g).map((p) => button(p.title, () => openPage(p.id)))))));
}

export function windowsCard(redraw) {
  redrawNow = redraw;
  if (isDemo()) st = st || structuredClone(DEMO);
  else if (!st || (Date.now() - stAt > 15000 && !busy)) load(redraw);
  const head = [h('h2', {}, 'Windows settings')];
  if (!st) return card(head, h('p', { class: 'faint' }, 'Reading…'));
  if (!st.ok) return card(head, h('p', { class: 'faint' }, `Not read: ${st.why}`));
  // the PC page redraws itself every second (its live readings): a search being typed keeps its focus and caret
  const a = document.activeElement, typing = a?.matches?.('[data-windows-search]') ? [a.selectionStart, a.selectionEnd] : null;
  const search = h('input', { class: 'text', type: 'search', placeholder: 'Find a Windows setting…', 'aria-label': 'Find a Windows settings page', value: query, 'data-windows-search': '',
    oninput: (e) => { query = e.target.value; e.target.closest('[data-windows-card]')?.querySelector('.win-pages')?.replaceWith(pageList()); } });
  if (typing) queueMicrotask(() => { if (search.isConnected) { search.focus(); try { search.setSelectionRange(...typing); } catch {} } });
  const c = card(head,
    ...(st.switches || []).map((s) => row(s.title, s.on == null ? `${s.desc} Not set on this PC yet.` : s.desc,
      toggle({ value: !!s.on, label: s.on == null ? `${s.title} (not set on this PC yet)` : s.title, disabled: busy, onCommit: (v) => setOne(s.id, v, redraw) }))),
    note ? h('p', { class: 'faint', style: { margin: '6px 0 0' } }, note) : null,
    h('h3', { style: { margin: '16px 0 6px', fontSize: '14px' } }, 'Open in Windows'),
    search,
    pageList());
  c.dataset.windowsCard = '';
  return c;
}
