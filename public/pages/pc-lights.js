// The Lighting page's PC part (20 Oct 2026, Shawn: "a new area for lighting that has gpu, cpu, motherboard, case
// lights too ... for my pc or anyone else who uses the app"). Two cards:
// - This PC: each part (CPU, graphics card, motherboard, RAM, case and fans) with whether it has lights and how they
//   are reached, from the read-only PC map (helpers/pc-map.js) and the brand guide (public/core/brands.js); then any
//   USB device DeviceHub does not run yet, with what the guide says about its maker.
// - PC lights: the lights OpenRGB controls (helpers/openrgb.js), when OpenRGB runs with its SDK server. DeviceHub
//   never writes to the motherboard's SMBus itself.
import { h } from '../ui/dom.js';
import { card, button, skeleton, isOff, OFF } from '../ui/controls.js';
import { groupLights, applyLocal, liveWriter, collapse } from '../core/light-groups.js';
import { env } from '../core/env.js';
import { isDemo } from '../core/devices.js';
import { toast } from '../ui/overlay.js';
import { brandForUsb, ROUTE } from '../core/brands.js';
import { boardLights } from '../ui/board-lights.js';
import { findLights, showingAll } from '../ui/find-lights.js';

// demo: the friend's PC from support request 15 (26 Oct 2026): a Gigabyte B450 whose case fans sit on its ARGB header,
// four Corsair Vengeance RGB Pro sticks and an MSI RTX 3060 Gaming X
const DEMO_PC = {
  cpu: 'AMD Ryzen 7 5800X3D', gpus: [{ name: 'NVIDIA GeForce RTX 3060', maker: 'MSI' }], board: { maker: 'Gigabyte Technology Co., Ltd.', model: 'B450 AORUS PRO WIFI-CF' },
  ram: [1, 2, 3, 4].map(() => ({ part: 'CMW16GX4M2C3200C16', gb: 8, maker: 'Corsair', lights: 'yes' })),
  usb: [{ id: '1b1c:0a6b', vid: '1b1c', name: 'CORSAIR HS80 RGB Wireless Gaming Headset', runs: 'Headset page' }, { id: '046d:c547', vid: '046d', name: 'USB Receiver', runs: null }],
  lampArrays: 0, smbus: ['AMD SMBus'],
};
// demo: OpenRGB running with that PC's lights, as the server names them (colors change on the page only; nothing is sent)
const DEMO_ZONES = ['Top logo', '???', 'Bottom logo', 'Case Rear', 'Case', '???', '???', 'Fan header (ARGB) 1', 'Fan header (ARGB) 2', '???'];
const DEMO_ORGB = () => ({ running: true, protocol: 3, bundled: false, board: { setUp: true }, controllers: [
  ...[0, 1, 2, 3].map((i) => ({ index: i, name: 'Corsair Vengeance RGB Pro DDR4', vendor: 'Corsair', type: 'ram', zones: [{ name: 'DRAM', leds: 10, color: '#ff6a1a' }], leds: 10, mode: 'Direct', color: '#ff6a1a', same: true })),
  { index: 4, name: 'B450 AORUS PRO WIFI-CF', vendor: 'Gigabyte', type: 'motherboard', zones: DEMO_ZONES.map((name) => ({ name, leds: 1, color: '#3a7bff' })), leds: DEMO_ZONES.length, mode: 'Direct', color: '#3a7bff', same: true },
  { index: 5, name: 'MSI GeForce RTX 3060 Gaming X LHR', vendor: 'MSI', type: 'gpu', zones: [{ name: 'GPU', leds: 1, color: '#ffffff' }], leds: 1, mode: 'Direct', color: '#ffffff', same: true }] });
const DEMO_BT = [{ name: 'Xbox Wireless Controller', le: true, connected: true, battery: 80 }, { name: 'AirPods Pro', le: false, connected: false, battery: null }];
// demo: why fans may be missing (helpers/lights-diagnose.js answers the real one)
const DEMO_DIAG = { board: 'Gigabyte B450 AORUS PRO WIFI-CF', openrgb: { state: 'running', usbOnly: false }, found: [], verdict: { kind: 'usb', line: 'on USB: shows after Find lights' },
  seen: [{ id: '048d:8297', name: 'Gigabyte RGB Fusion 2 USB', kind: 'board', found: true }], problems: [] };
const st = { bt: null, pc: null, orgb: null, diag: null, loading: false, error: null, include: true };
let redraw = () => {};
const refreshPc = () => redraw();

export async function loadPc(fresh = false, after) {
  if (isDemo()) { const first = !st.pc; st.pc = DEMO_PC; if (!st.orgb) st.orgb = DEMO_ORGB(); st.diag = DEMO_DIAG; st.bt = DEMO_BT; if (first) redraw(); return; }
  if (st.loading) return; st.loading = true;
  try {
    const [pc, orgb] = await Promise.all([env.api(`/api/pc${fresh ? '?fresh=1' : ''}`), env.api(`/api/openrgb${fresh ? '?fresh=1' : ''}`)]);
    st.pc = pc; st.orgb = orgb; st.error = null;
    // why fans may be missing: the board, the lighting controllers on USB and what Find lights said (read-only)
    env.api('/api/lights/diagnose').then((d) => { st.diag = d; redraw(); }).catch(() => {});
    env.api(`/api/bluetooth${fresh ? '?fresh=1' : ''}`).then((bt) => { st.bt = bt; }).catch(() => {});
  } catch (e) { st.error = e.message; }
  finally { st.loading = false; redraw(); if (after) after(); }
}

// PC lights by what they are (26 Oct 2026, Shawn: "the pc lights are coming up as motherboard lights on my friends pc,
// also when I change one it scrolls back to the top"): Fans, RAM, Graphics card, Board (public/core/light-groups.js).
// Since the 16 Dec 2026 redesign (Shawn's pick: Lighting as a desk map, and fix 6: "one colour picker, and each zone as a
// row with its current colour and a tick box"), each light is one row on the Lighting page's Lights list: its name, the
// colour it shows now and a switch for "apply to this". Nothing is written from a row: Apply to ticked (pages/lighting.js)
// sends the Color card's colour to the ticked lights only, each section's All to its own lights only, through the same
// /api/openrgb/color writes as before. A colour change updates the rows in place: nothing is redrawn and the page keeps
// its scroll and focus. Only a change in what is listed (Find my lights, Look again) rebuilds the PC part, and only it.
const live = { key: null, writes: null, writer: null, failed: false };
let gen = 0;                            // a newer local change wins over an older write's answer
let pickNow = () => '#ff6a1a';
let wrap = null;                        // the PC rows' holder (div.light-pc); null until the Lighting page draws it
let setupWrap = null;                   // the PC lights set-up card's holder (Find lights help, board lights)
let rowEls = new Map();                 // row key -> { el, set } for in-place updates
let shownKeys = '';                     // the listed rows when drawn; another list rebuilds the card
let onPaint = null;                     // the page's desk drawing, repainted with the rows
// the ticks: a section's All row on by itself (as "PC lights" was on the Apply to card before), single lights off;
// kept while the page is open and across visits in this window
const ticks = new Map();
export const pcTicked = (key) => (ticks.has(key) ? ticks.get(key) : key.startsWith('all:'));

const sections = () => groupLights(st.orgb?.controllers || [], { showAll: showingAll() });
const label = (hex) => (isOff(hex) ? 'Off' : hex ? hex.toUpperCase() : 'Several colors');
// an Undo that failed (31 Oct 2026): "Nothing to undo" only when that is why (helpers/openrgb.js restore), else "Not undone"
const undoFailed = (e) => (/nothing changed/i.test(e?.message || '') ? 'Nothing to undo' : 'Not undone');

async function sendWrites(writes, hex, { quiet = false } = {}) {
  const list = st.orgb?.controllers;
  if (!list || !writes.length) return;
  const before = JSON.stringify(list), mine = ++gen;
  applyLocal(list, writes, hex);
  paintRows();
  if (isDemo()) return;
  try {
    let r = null;
    // 31 Oct 2026: each light by its key as well as its number, so a list read before OpenRGB rescanned never colors
    // the light that took its number (helpers/openrgb.js setColor)
    const keyAt = new Map(list.map((c) => [c.index, c.key]));
    for (const w of writes) r = await env.api('/api/openrgb/color', { target: keyAt.get(w.index) ? { index: w.index, key: keyAt.get(w.index) } : w.index, hex, zone: w.zone });
    if (mine === gen && Array.isArray(r?.controllers) && st.orgb) { st.orgb.controllers = r.controllers; paintRows(); }
  } catch (e) {
    if (mine === gen && st.orgb) { st.orgb.controllers = JSON.parse(before); paintRows(); }
    if (!quiet || !live.failed) toast('Not changed', 'bad', { detail: e.message });
    if (quiet) live.failed = true;
    throw e;
  }
}

function setLive(key, writes) {
  live.key = key; live.writes = writes; live.failed = false;
  live.writer = key ? liveWriter((hex) => sendWrites(live.writes, hex, { quiet: true }).catch(() => {}), { every: 100 }) : null;
  paintRows();
}

// the picker moved / was let go (pages/lighting.js): the paint swatches show it, a Live row follows it
export function pcPick(hex, done = false) {
  if (wrap) wrap.style.setProperty('--pick', hex);
  paintRows();
  if (!live.key || !live.writer) return;
  if (!done) { applyLocal(st.orgb?.controllers || [], live.writes, hex); paintRows(); live.writer.push(hex); }
  else live.writer.flush(hex);
}
export const pcStopLive = () => { if (live.key) setLive(null); };

// One light: its name (and what it is), the colour it has now (a small dot, or "Off" in faint text) and its tick. The
// tick writes nothing; Apply to ticked does. A section's All row ticks or unticks its single lights with it.
// the name of each section's all-lights row
const ALL_NAMES = { fans: 'All fans', ram: 'All RAM sticks', board: 'All board lights', gpu: 'All graphics card lights', other: 'All other lights' };
function lightRow(key, title, detail, row, writes, secId) {
  const dot = h('span', { class: 'swatch pcl-current', role: 'img' });
  const offText = h('span', { class: 'pcl-now-off faint' }, 'Off');
  const empty = !(row.leds > 0) && writes.length === 0;
  const tick = empty ? null : tickSwitch(() => pcTicked(key), `Apply to ${title}`, (on) => setTick(key, on, secId));
  const el = h('div', { class: `pcl-row lrow${empty ? ' empty' : ''}`, dataset: { key } },
    h('div', { class: 'pcl-name' }, h('b', { class: 'pcl-title' }, title), detail ? h('small', {}, detail) : null),
    empty ? h('small', { class: 'faint' }, 'No lights on it') : h('div', { class: 'pcl-state' }, dot, offText),
    tick);
  const set = (color) => {
    const off = isOff(color), cur = (color || '').toLowerCase();
    dot.style.setProperty('--s', off ? 'transparent' : color || 'conic-gradient(red, yellow, lime, cyan, blue, magenta, red)');
    dot.hidden = off; offText.hidden = !off;
    dot.setAttribute('aria-label', `${title} now: ${label(color)}`);
    el.classList.toggle('is-off', off);
    el.classList.toggle('match', !!color && !off && cur === pickNow().toLowerCase());
  };
  rowEls.set(key, { el, set, tick });
  return el;
}
// a tick: an All row carries its section's single lights with it; a single light unticked unticks its All row
function setTick(key, on, secId) {
  ticks.set(key, on);
  const sec = sections().find((x) => x.id === secId);
  if (sec && key.startsWith('all:')) for (const r of sec.rows) if (sec.rows.length > 1) ticks.set(r.key, on);
  if (sec && !key.startsWith('all:') && !on) ticks.set(`all:${secId}`, false);
  if (sec && !key.startsWith('all:') && on && sec.rows.every((r) => !(r.leds > 0) || pcTicked(r.key))) ticks.set(`all:${secId}`, true);
  showTicks();
}
// A tick: the switch's look, read from its state each time (so a click on the desk drawing, or on a section's All
// row, moves it in place); it writes nothing to any light.
export function tickSwitch(get, label, onFlip) {
  const el = h('button', { class: `switch${get() ? ' on' : ''}`, role: 'switch', 'aria-checked': String(get()), 'aria-label': label });
  el.append(h('span', { class: 'knob' }));
  el.sync = () => { const on = !!get(); el.classList.toggle('on', on); el.setAttribute('aria-checked', String(on)); };
  el.addEventListener('click', () => { onFlip(!get()); el.sync(); });
  return el;
}
// the switches follow the ticks in place (no redraw)
function showTicks() {
  for (const r of rowEls.values()) r.tick?.sync();
  foldTicked();
  onPaint?.();
}
// a section whose All row is ticked folds its single lights away (All covers them); untick it to pick single ones
function foldTicked() {
  for (const el of wrap?.querySelectorAll('.pcl-sec') || []) el.classList.toggle('folded', pcTicked(`all:${el.dataset.sec}`));
}
// the desk drawing's part for a section: tick or untick its All row (pages/lighting.js)
export function pcTickSection(secId) {
  const key = `all:${secId}`;
  setTick(key, !pcTicked(key), secId);
}
export const pcSections = () => (st.orgb?.running ? sections() : []);
export const pcRunning = () => !!st.orgb?.running;

// every row's color, ring and Live mark, in place; a different list of rows rebuilds the card instead
function paintRows() {
  if (!wrap?.isConnected) return;
  const secs = sections();
  const keys = secs.map((s) => [s.id, ...(s.rows.length > 1 ? s.rows.map((r) => r.key) : [])].join(',')).join('|');
  if (keys !== shownKeys) { refreshPc(); return; }
  for (const s of secs) {
    rowEls.get(`all:${s.id}`)?.set(s.rows.length === 1 ? s.rows[0].color : s.color);
    if (s.rows.length > 1) for (const r of s.rows) rowEls.get(r.key)?.set(r.color);
  }
  onPaint?.();
}

// a zone OpenRGB has no name for ("???", e.g. a fan hub's channel) shows as "Zone N" (31 Oct 2026)
const zoneLabel = (r) => (/^\s*\?+\s*$/.test(r.label || '') && Number.isInteger(r.writes?.[0]?.zone) ? `Zone ${r.writes[0].zone + 1}` : r.label);
function lightSections() {
  rowEls = new Map();
  const secs = sections();
  shownKeys = secs.map((s) => [s.id, ...(s.rows.length > 1 ? s.rows.map((r) => r.key) : [])].join(',')).join('|');
  const out = secs.map((s) => {
    const one = s.rows.length === 1 ? s.rows[0] : null;
    const names = [...new Set(s.rows.map((r) => r.detail).filter(Boolean))];
    const common = s.id === 'ram' && names.length === 1 ? names[0] : null;
    // a section's first row sets all its lights, and says so in its name (27 Oct 2026, Shawn: make "All" more obvious)
    const allName = ALL_NAMES[s.id] || `All ${s.title.toLowerCase()}`;
    const head = lightRow(`all:${s.id}`, one ? s.title : allName, one ? [one.label !== s.title ? one.label : null, one.detail].filter(Boolean).join(' · ') || null : common, one || { leds: s.all.length }, s.all, s.id);
    head.classList.add('pcl-head');
    return h('div', { class: 'pcl-sec', dataset: { sec: s.id } },
      head,
      s.rows.length > 1 ? h('div', { class: 'pcl-rows' }, ...s.rows.map((r) => lightRow(r.key, zoneLabel(r), common ? null : r.detail, r, r.leds > 0 ? r.writes : [], s.id))) : null,
      s.hidden ? h('small', { class: 'faint pcl-note' }, `${s.hidden} more part${s.hidden === 1 ? "" : "s"}: ${ALL_NAMES[s.id] || 'All'} colors ${s.hidden === 1 ? "it" : "them"} too.`) : null);
  });
  queueMicrotask(() => { paintRows(); foldTicked(); });
  return out;
}

// one color on every OpenRGB light (used by "Apply to all" when PC lights are included)
export async function applyPc(hex) {
  if (!st.include || !st.orgb?.running || !st.orgb.controllers.length) return null;
  pcStopLive();
  if (isDemo()) { applyLocal(st.orgb.controllers, st.orgb.controllers.map((c) => ({ index: c.index, zone: null })), hex); paintRows(); return `PC lights (${st.orgb.controllers.length})`; }
  const r = await env.api('/api/openrgb/color', { target: 'all', hex });
  gen++;
  if (Array.isArray(r?.controllers)) { st.orgb.controllers = r.controllers; paintRows(); } else loadPc(true);
  return `PC lights (${r.changed.length})`;
}
// Apply to ticked: the picked colour on the ticked PC lights only. Every section's All ticked is the whole PC, one write
// for all of it (as Apply to all did); otherwise each ticked section's All writes, or each ticked single light's own.
export async function applyPcTicked(hex) {
  if (!st.include || !st.orgb?.running || !st.orgb.controllers.length) return null;
  const secs = sections();
  if (secs.length && secs.every((x) => pcTicked(`all:${x.id}`))) return applyPc(hex);
  const writes = [];
  for (const x of secs) {
    if (pcTicked(`all:${x.id}`)) writes.push(...x.all);
    else if (x.rows.length > 1) for (const r of x.rows) if (r.leds > 0 && pcTicked(r.key)) writes.push(...r.writes);
  }
  const list = collapse(writes.filter((w, i) => writes.findIndex((v) => v.index === w.index && v.zone === w.zone) === i), st.orgb.controllers);
  if (!list.length) return null;
  pcStopLive();
  await sendWrites(list, hex);
  return `PC lights (${list.length})`;
}
export const pcAnyTicked = () => sections().some((x) => pcTicked(`all:${x.id}`) || x.rows.some((r) => r.leds > 0 && pcTicked(r.key)));
export const pcAvailable = () => !!st.orgb?.running && st.orgb.controllers.length > 0;
export const pcIncluded = () => st.include && pcAvailable();
export const setPcIncluded = (on) => { st.include = on; };


// A ready prompt for Claude Code (or any AI coding assistant) to add a device DeviceHub does not run yet, filled in from the brand guide.
export function devicePrompt(u) {
  const b = u.brand || {};
  const routes = (b.transport || []).map((t) => ROUTE[t] || t).join(', ');
  const known = (b.openProjects || []).map((p) => `${p.name}${p.note ? ` (${p.note})` : ''}`).join('; ');
  return [
    'Read CLAUDE.md first and follow its rules exactly.',
    `Add this device to DeviceHub: ${u.name ? `the device Windows names ${JSON.stringify(String(u.name).slice(0, 80))}` : 'a USB device'} (USB ${u.id})${b.name ? `, made by ${b.name}` : ''}${b.category ? ` (${b.category})` : ''}.`,
    b.name ? `docs/BRANDS.md says: maker's app ${b.vendorApp || 'unknown'}; it talks over ${routes || 'unknown'}; open projects that know it: ${known || 'none'}; risk ${b.risk || 'unknown'}${b.riskWhy ? `: ${b.riskWhy}` : ''}.${b.notes ? ` ${b.notes}` : ''}` : null,
    `Start with step 1 of "Adding your own devices": find it on this PC, read-only (powershell -File helpers/hid-caps.ps1 -Vid ${u.vid}), and tell me what you found. Then tell me whether its protocol is already known or has to be learned, and what you need from me.`,
    'Ask me before installing or downloading anything, and never flash firmware.',
  ].filter(Boolean).join('\n');
}
// plugged-in devices from a known brand that DeviceHub does not run yet (also on the first-run screen)
export const otherDevices = () => (st.pc?.usb || []).filter((u) => !u.runs).map((u) => ({ ...u, brand: brandForUsb(u.vid) })).filter((u) => u.brand);
export const pcLoaded = () => !!st.pc || !!st.error;   // read, or tried and failed (never retried by itself)
export async function copyPrompt(u) {
  try { await navigator.clipboard.writeText(devicePrompt(u)); toast('Prompt copied', 'good', { detail: 'Paste into Claude Code in the DeviceHub folder.' }); }
  catch { toast('Could not copy', 'bad'); }
}


// Board, fan and RAM lights (22 Oct 2026, Shawn: "I want the app to be able to set it up"): one button sets up PawnIO
// and runs the OpenRGB inside DeviceHub as administrator (helpers/board-lights.mjs, ui/board-lights.js), and Remove
// board lights takes it away. DeviceHub never writes to the board or RAM itself: OpenRGB does, as the person chose.
function boardSection() {
  return h('div', { class: 'pc-guide' },
    h('h3', {}, 'Board, fan and RAM lights'),
    boardLights({ redraw, onDone: (r) => { if (r?.ok) loadPc(true); } }));
}

// What was found and why fan lights may be missing (helpers/lights-diagnose.js), in place: no pop-ups or tooltips.
// the Result row's title per verdict (23 Oct 2026, Shawn: "no lighting controller found doesnt really make sense" when
// the board's lights were listed)
const VERDICT_TITLE = { reached: 'Board lights found', smbus: "On the board's SMBus", none: 'No lighting controller found' };
function fanHelp() {
  const d = st.diag;
  if (!d || d.isolated) return null;
  if (d.verdict?.kind === 'reached' && !d.problems?.length && !(d.seen || []).some((c) => c.found === false)) return null;
  const row = (label, what, how) => h('div', { class: 'pc-part' }, h('div', { class: 'pc-part-head' }, h('span', { class: 'muted' }, label), h('b', {}, what)), how ? h('small', { class: 'faint' }, how) : null);
  const seenHow = (c) => (c.found === true ? null : c.found === false ? 'Plugged in, not listed by OpenRGB.' : 'Shows after Find lights.');
  return h('div', { class: 'pc-guide' },
    h('h3', {}, 'Board lights'),
    h('div', { class: 'pc-parts' },
      row('Board', d.board || 'Not read', null),
      ...(d.seen || []).map((c) => row(c.kind === 'hub' ? 'Fan hub' : 'Lighting chip', `${c.name} (USB ${c.id})`, seenHow(c))),
      d.verdict && d.verdict.kind !== 'usb' && d.verdict.kind !== 'reached' ? row('Result', VERDICT_TITLE[d.verdict.kind] || 'Checked', d.verdict.line[0].toUpperCase() + d.verdict.line.slice(1) + '.') : null),
    ...(d.problems || []).map((p) => h('div', { class: 'gh-note', style: { margin: '8px 0 0' } }, h('b', {}, `${p.problem}. `), `${p.why} `, h('span', {}, `Fix: ${p.fix}`))));
}

// The PC's part of the Lights list: each light as a row (lightSections), then Find my lights and Undo; or, while OpenRGB
// does not run, one row that says so with Find lights.
function pcLights() {
  const o = st.orgb;
  if (!o) return h('div', { class: 'pcl' }, skeleton([66, 48]));
  // the OpenRGB shipped inside DeviceHub (helpers/openrgb.js): started hidden, USB lights only, when this asks for it
  const b = o.bundle;
  if (!o.running) {
    return h('div', { class: 'pcl' },
      h('div', { class: 'lrow pcl-row' },
        h('div', { class: 'pcl-name' }, h('b', {}, 'PC lights'),
          h('small', {}, b?.canStart ? 'Find lights looks for USB lights.' : 'Needs OpenRGB 1.1+ (openrgb.org) with its SDK server on.'),
          o.reason && o.reason !== 'not running' && !st.diag?.problems?.length ? h('small', { class: 'faint' }, o.reason) : null),
        button(b?.canStart ? 'Find lights' : 'Look again', () => loadPc(true), { kind: 'small', ic: 'refresh' })));
  }
  return h('div', { class: 'pcl-part' },
    o.controllers.length ? h('div', { class: 'pcl' }, ...lightSections()) : h('p', { class: 'faint' }, 'No PC lights found.'),
    // Find my lights: one color per zone, the person names what lit (ui/find-lights.js); Undo and Look again beside it
    h('div', { class: 'ld-pc-actions' }, findLights(o, redraw),
    h('div', { class: 'actions' },
      button('Undo', async () => { pcStopLive(); if (isDemo()) { st.orgb = DEMO_ORGB(); redraw(); return; } try { await env.api('/api/openrgb/restore', {}); } catch (e) { toast(undoFailed(e), 'bad', { detail: e.message }); } loadPc(true); }, { kind: 'small', ic: 'undo', title: 'Put the PC lights back as they were' }),
      button('Look again', () => loadPc(true), { kind: 'ghost small', ic: 'refresh' }))),
    // what it reaches, once at the bottom (3 Nov 2026, Shawn: no labels around titles)
    o.bundled ? h('p', { class: 'faint pcl-note' }, `PC lights: USB lights only${o.readOnly ? '; read-only' : ''}.`) : null);
}

// The set-up card beside the colour: why fan lights may be missing, and Add board, fan and RAM lights (the person's
// click only). Nothing to say: no card.
function pcSetup() {
  const o = st.orgb;
  if (!o) return null;
  const parts = !o.running ? [fanHelp(), boardSection()]
    // the built-in OpenRGB reaches USB lights only: the way to the board and RAM stays one click away
    : [fanHelp(), o.bundled || o.board?.setUp || o.board?.legacy ? boardSection() : null];
  return parts.some(Boolean) ? card(null, ...parts) : null;
}

// The PC's rows, inside the Lighting page's Lights card, and its set-up card (pcSetupCard). Both redraw only themselves
// (Find my lights, Look again, a light found or lost), keeping the focused control; onState tells the page when
// OpenRGB came or went, onPaint when a light's colour or tick changed (the desk drawing follows).
export function pcLightsCard({ pick, onState, paint } = {}) {
  if (pick) pickNow = pick;
  onPaint = paint || null;
  wrap = h('div', { class: 'light-pc', style: { '--pick': pickNow() } });
  setupWrap = h('div', { class: 'light-pc-setup' });
  let had = pcAvailable();
  redraw = () => {
    if (!wrap?.isConnected) return;
    const old = wrap.firstElementChild, scroll = old?.scrollTop || 0;
    const focus = wrap.parentElement?.parentElement?.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim() : null;
    wrap.replaceChildren(pcLights());
    const setup = pcSetup(); setupWrap.replaceChildren(...(setup ? [setup] : []));
    if (wrap.firstElementChild) wrap.firstElementChild.scrollTop = scroll;
    if (focus) [...wrap.querySelectorAll('button, input'), ...setupWrap.querySelectorAll('button, input')].find((x) => (x.getAttribute('aria-label') || x.textContent.trim()) === focus)?.focus({ preventScroll: true });
    if (pcAvailable() !== had) { had = pcAvailable(); onState?.(); }
    onPaint?.();
  };
  wrap.append(pcLights());
  const setup = pcSetup(); if (setup) setupWrap.append(setup);
  if (!st.pc && !st.loading) queueMicrotask(() => loadPc());
  return wrap;
}
export const pcSetupCard = () => setupWrap;
