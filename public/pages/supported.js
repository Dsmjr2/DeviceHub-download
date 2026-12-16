// Supported devices (22 Oct 2026; docs/handoff/supported-devices.md): which devices DeviceHub runs and what each one
// gets, in plain words, without Claude. Not in the sidebar: reached from Settings > DeviceHub > Supported devices
// (Show) and from Search (Ctrl+K). The list comes from GET /api/supported-devices (helpers/supported-devices.mjs: the
// device library and each driver's declared settings; no device is opened). What works for any device is written here.
import { h, icon } from '../ui/dom.js';
import { card, row, button } from '../ui/controls.js';
import { topbar } from './common.js';

let data = null, failed = false, loading = false;
let redrawPage = () => {};
async function load() {
  if (loading) return;
  loading = true; failed = false;
  try {
    const r = await fetch('/api/supported-devices');
    const j = r.ok && /json/.test(r.headers.get('content-type') || '') ? await r.json() : null;
    if (j && Array.isArray(j.groups)) data = j; else failed = true;
  } catch { failed = true; }
  loading = false;
  redrawPage();
}

// what works with no driver at all: [what, what it gets]
// (1 Nov 2026) and the whole families a driver takes by protocol, models it does not name included
// (device-library/*/device.json "family"), the pointer card on every mouse, a Bluetooth headset's battery
const ANY = [
  ['Any VIA keyboard', 'Keys, layers, macros, lights.'],
  ['Any Logitech G device', 'Mouse, keyboard or headset on its own channel: battery and settings.'],
  ['Any Corsair mouse or keyboard', 'Battery, polling rate, firmware (read only).'],
  ['Any mouse', "Windows' pointer speed, scroll and double-click."],
  ['Any USB or Bluetooth headset', 'Volume, mic, EQ; battery over Bluetooth.'],
  ['Monitors', 'Brightness, contrast, color, volume.'],
  ['Webcams', 'Picture settings.'],
  ['USB lights', 'Colors.'],
  ['Bluetooth batteries', 'Battery level.'],
];

const DOT = { works: 'good', reads: 'warn', untried: '' };
const list = (xs) => xs.join(', ');
// the first few and "and N more" (16 Dec 2026, the redesign's Tidy pick: short lines); the whole list on hover
const few = (xs, n) => (xs.length > n ? `${xs.slice(0, n).join(', ')} and ${xs.length - n} more` : list(xs));
// a tighter row than Settings' (this page lists about twenty), as Settings' Optional tools row does
const tight = (r) => { r.style.padding = '8px 0'; const d = r.querySelector('.srow-desc'); if (d) d.style.maxWidth = 'none'; return r; };
// one badge style for every state: a neutral pill with the state's dot
const badge = (st) => h('span', { class: `sup-badge ${DOT[st.key] ?? ''}` }, h('i', { 'aria-hidden': 'true' }), st.label);
function driverRow(r) {
  const full = [r.changes.length ? `Changes ${list(r.changes)}.` : '', r.reads.length ? `${r.changes.length ? 'Also reads' : 'Reads'} ${list(r.reads)}.` : ''].filter(Boolean).join(' ');
  const short = r.changes.length ? `Changes ${few(r.changes, 2)}.` : r.reads.length ? `Reads ${few(r.reads, 2)}.` : 'Names the device only.';
  const desc = h('span', { title: full || null }, short);
  return tight(row(h('span', {}, h('b', {}, r.brand), ` ${r.models.short}`), desc, badge(r.status)));
}

// across the top, its rows in three columns (one on a phone)
function anyCard() {
  const rows = [...ANY.map(([what, gets]) => tight(row(what, gets, null))),
    tight(row('Not listed?', 'Make a driver for it.',
      button('Learn a device', () => { location.hash = '#/learn'; }, { kind: 'primary small', ic: 'plug' })))];
  const per = Math.ceil(rows.length / 3);
  return card([icon('check'), h('h2', {}, 'Works with any device')],
    h('div', { class: 'grid three top', style: { columnGap: '28px', rowGap: '0' } }, ...[0, 1, 2].map((c) => h('div', {}, ...rows.slice(c * per, c * per + per)))));
}

function groupCard(g) {
  return card([h('h2', {}, g.title)], ...g.rows.map(driverRow));
}

export default {
  id: 'supported', title: 'Supported devices', icon: 'plug', rail: false, watches: [],
  render({ redraw } = {}) {
    redrawPage = redraw || (() => {});
    if (!data && !failed && !loading) load();
    // the driver cards in three columns that keep their own heights (one on a phone): the biggest card first, each into
    // the shortest column (a row counted as 3, a heading as 1), then each column in the usual order (mice first)
    const cols = [[], [], []], size = [0, 0, 0];
    if (data) {
      const order = data.groups.map((g, n) => ({ g, n, w: 1 + g.rows.length * 3 })).sort((x, y) => y.w - x.w || x.n - y.n);
      for (const x of order) { const i = size.indexOf(Math.min(...size)); cols[i].push(x); size[i] += x.w; }
      cols.forEach((col, i) => { cols[i] = col.sort((x, y) => x.n - y.n).map((x) => groupCard(x.g)); });
    } else {
      cols[0].push(card([h('h2', {}, 'Device drivers')],
        h('p', { class: 'faint', style: { margin: 0 } }, failed ? 'List not loaded. Restart DeviceHub.' : 'Loading…'),
        failed ? h('div', { class: 'actions', style: { marginTop: '10px' } }, button('Try again', () => { failed = false; load(); redrawPage(); }, { kind: 'ghost small', ic: 'refresh' })) : null));
    }
    // the three statuses, said once at the bottom instead of on every row (11 Nov 2026 polish: it sat under the title)
    const legend = h('p', { class: 'faint', style: { margin: '16px 0 0' } },
      h('b', {}, 'Works'), ': out of the box. ', h('b', {}, 'Reads now'), ': changes settings after Turn on settings. ',
      h('b', {}, 'Not tried yet'), ': untested; install from Setup.');
    return h('div', {},
      topbar('Supported devices', button('Back', () => { location.hash = '#/settings'; }, { kind: 'ghost small' })),
      h('div', { style: { marginBottom: '16px' } }, anyCard()),
      h('div', { class: 'grid three top' }, ...cols.filter((c) => c.length).map((c) => h('div', { class: 'stack' }, ...c))),
      legend);
  },
};
