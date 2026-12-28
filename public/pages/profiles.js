// Profiles (redesigned 22 Oct 2026, docs/handoff/profiles-redesign.md): one card per profile that says in plain words
// when it is used and what it sets, with "Use now" and "Save my current settings here". Every question is asked inside
// the card (no pop-ups); only "Use now" keeps its preview, the same as Apply before. The data format is unchanged:
// profiles.json holds { name, color, games, devices, monitors?, added?, savedAt }, and settings.json's defaultProfile is
// the "When no game is running" profile (core/profile-use.js maps the choice onto both).
import { h, icon, dateTime } from '../ui/dom.js';
import { button, pill, card, row, toggle } from '../ui/controls.js';
import { dropdown } from '../ui/dropdown.js';
import { auto, saveSettings, runningWindows, onAuto, gameTitle } from '../core/autoswitch.js';
import { devices, isDemo } from '../core/devices.js';
import { topbar } from './common.js';
import { readProfiles, changeProfiles, capture, captureAdded, diff, apply, keyLabel, showValue, showAdded, PROFILE_KEYS, MONITOR_KEYS, PROFILE_COLORS, loadMonitors, monitorList, captureMonitors, findMonitor } from '../core/profiles.js';
import { USES, useOf, planUse, namedGames } from '../core/profile-use.js';
import { LIFT_OFF } from '../devices/pulsar.js';
import { EFFECTS } from '../devices/keycodes.js';
import { modal, toast } from '../ui/overlay.js';
import { makerImportCard } from '../ui/maker-import.js';   // (29 Oct 2026) G HUB mouse setups as profiles
import { gameModeCard } from './game-mode-card.js';
import { saveSetup } from '../core/setup.js';   // (11 Nov 2026) Move to another PC: the setup file, from here too
import { loadSetupFile, reviewSetup } from './backups.js';   // (27 Oct 2026) per-game switches put back when the game quits
import { fieldOf, toEdit, fromEdit, startValue, addable, parseRef, getAt, setAt, removeAt, countSettings } from '../core/profile-edit.js';

let list = null;
let rerender = () => {};
let lastUsed = null;    // the profile last applied from this window (Use, the command palette): one of the "in use" hints
let deferred = false;   // a redraw waiting for the person to finish typing in a box
// the list is read again when the page shows (it may have changed: a setup file loaded, another PC or window), and a
// failed read keeps the last one and says so, never "No profiles yet" (27 Dec 2026)
let readAt = 0, readError = '';
const refreshList = async (quiet = false) => {
  readAt = Date.now();
  const before = JSON.stringify([list, readError]);
  try { list = await readProfiles(); readError = ''; }
  catch (e) { readError = e?.message || 'DeviceHub did not answer'; setTimeout(() => { if (readError && location.hash === '#/profiles') refreshList(true); }, 3000); }
  if (quiet !== true || JSON.stringify([list, readError]) !== before) { if (quiet === true && typing()) deferred = true; else rerender(); }
};
// a profile that is gone by the time it is saved is said, not dropped quietly
const swap = (now, name, next) => { if (!now.some((x) => x.name === name)) throw new Error(`"${name}" is no longer there`); return now.map((x) => (x.name === name ? next(x) : x)); };
// a box being typed in is not redrawn under the person's fingers: a redraw from outside (a device value, auto-switch)
// waits until the box loses focus
const typing = () => !!document.activeElement?.matches?.('#main .page input.text');
onAuto(() => { if (typing()) deferred = true; else rerender(); });

// What the page is in the middle of, kept here so a redraw (a device value changing) does not lose it.
const ui = {
  confirm: null,        // { name, what: 'save' | 'delete' }: the question shown inside that card
  note: {},             // name -> { text, kind }: one short line under a card's buttons after something happened
  picker: null,         // the profile whose "Add a game" list is open
  showAll: new Set(),   // profiles whose whole "What it sets" list is open (a long one shows its first lines)
  pickerApps: null,     // programs with a window open (null while being read)
  pickerText: '',
  pending: new Set(),   // picked "When these games start" with no game added yet
  remembered: {},       // name -> named games seen this session (so "any game" and back keeps the list)
  adding: null,         // the new-profile steps: { step: 'name', name, error } | { step: 'pick', name, snap, mons, added, off, error }
  focusNew: false,
  editing: null,        // { name, draft, raw: { ref: typed text }, errors: { ref: why }, error }: the card being edited
  selected: null,       // the profile whose details show on the right (16 Dec 2026: list and details, the Glance look)
};

// when the box loses focus: redraw now, unless focus went to a control on the page (its own action redraws)
const afterTyping = () => setTimeout(() => {
  if (!deferred) return;
  const a = document.activeElement;
  if (a?.closest?.('#main .page') && a.matches('button, select, input')) return;
  rerender();
}, 0);

// ---------- plain words for each setting, as the device pages say them ----------
const num = (v) => (typeof v === 'number' ? v.toLocaleString('en-US') : String(v));
const onOff = (v) => (v ? 'on' : 'off');
const pct255 = (v) => `${v >= 250 ? 100 : Math.round((v / 255) * 100)}%`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const PLAIN = {
  mouse: {
    pollingRate: ['Polling rate', (v) => `${num(v)} Hz`], dpiStage: ['Active DPI stage', (v) => `stage ${v}`], liftOff: ['Lift-off distance', (v) => LIFT_OFF[v] || String(v)],
    debounce: ['Debounce', (v) => `${v} ms`], motionSync: ['Motion sync', onOff], angleSnap: ['Angle snapping', onOff], ripple: ['Ripple control', onOff],
  },
  keyboard: { brightness: ['Brightness', pct255], effect: ['Effect', (v) => cap(EFFECTS[v]) || `#${v}`], speed: ['Effect speed', pct255], hue: ['Color hue', String], saturation: ['Color saturation', String] },
  headset: { 'vol:playback': ['Volume', (v) => `${v}%`], 'vol:recording': ['Mic level', (v) => `${v}%`], 'mute:recording': ['Mic', (v) => (v ? 'muted' : 'on')], led: ['Headset color', String] },
};
function plain(id, key, v) {
  const m = PLAIN[id]?.[key];
  if (m) return [m[0], v == null ? '—' : m[1](v)];
  if (id === 'mouse' && /^dpi\d$/.test(key)) return [`DPI stage ${Number(key.slice(3)) + 1}`, v == null ? '—' : `${num(v)} DPI`];
  return [keyLabel(id, key), showValue(id, key, v)];
}
const devName = (id) => devices[id]?.adapter?.kind || cap(id);
const addedSetting = (id, key) => (devices[id]?.adapter?.plugin ? (devices[id].adapter.settings || []).find((s) => s.key === key) : null);

// Every line of "What it sets": { dev, label, text, now } where now says how the device differs right now.
function setsLines(p, rows) {
  const at = new Map(rows.map((r) => [`${r.id === 'monitor' ? r.savedId : r.id}|${r.key}`, r]));
  const out = [];
  for (const [id, vals] of Object.entries(p.devices || {})) {
    if (!PROFILE_KEYS[id]) continue;
    for (const [k, v] of Object.entries(vals || {})) {
      if (!Object.hasOwn(PROFILE_KEYS[id], k)) continue;   // the same keys diff() and apply() use
      const [label, text] = plain(id, k, v);
      const r = at.get(`${id}|${k}`);
      const now = !r ? null : r.ready ? `now ${plain(id, k, r.from)[1]}` : devices[id]?.status === 'asleep' ? 'asleep now' : 'not connected now';
      out.push({ dev: devName(id), label, text, now });
    }
  }
  const mons = monitorList();
  for (const [mid, vals] of Object.entries(p.monitors || {})) {
    for (const k of Object.keys(MONITOR_KEYS)) {
      if (vals?.[k] == null) continue;
      const r = at.get(`${mid}|${k}`);
      const now = r ? `now ${showValue('monitor', k, r.from)}` : mons && !findMonitor(mid) ? 'not found' : null;
      out.push({ dev: vals.name || 'Monitor', label: keyLabel('monitor', k), text: showValue('monitor', k, vals[k]), now });
    }
  }
  for (const [id, entry] of Object.entries(p.added || {})) {
    const d = devices[id];
    const here = !!d?.adapter?.plugin && d.status === 'connected';
    for (const [k, v] of Object.entries(entry?.values || {})) {
      const s = addedSetting(id, k);
      const r = at.get(`${id}|${k}`);
      const now = !here ? 'not connected now' : r?.blocked ? `skipped: ${r.blocked}` : r ? `now ${r.fromText}` : null;
      out.push({ dev: d?.adapter?.title || entry?.title || id, label: s?.label || k, text: showAdded(s, v), now });
    }
  }
  return out;
}

// ---------- Use now (Apply, unchanged: the preview, then one confirmed write at a time) ----------
export async function applyWithPreview(p) {
  if (p.monitors) await loadMonitors(true);
  const rows = diff(p);
  if (!rows.length) { lastUsed = p.name; rerender(); return; }
  // an added device's rows carry their own words (title, label, values); a setting it will skip says why
  const body = h('div', { class: 'diff' }, ...rows.map((r) => (r.added ? h('div', {},
    h('span', { class: 'dev' }, r.title), h('span', {}, r.label), h('s', {}, r.fromText), icon('arrow', 'ic faint'), r.ready ? h('b', {}, r.toText) : h('span', { class: 'faint' }, `skipped: ${r.blocked}`)) : h('div', {},
    h('span', { class: 'dev' }, r.id === 'monitor' ? r.monitorName : devices[r.id].adapter.kind), h('span', {}, keyLabel(r.id, r.key)), h('s', {}, showValue(r.id, r.key, r.from)), icon('arrow', 'ic faint'), r.ready ? h('b', {}, showValue(r.id, r.key, r.to)) : h('span', { class: 'faint' }, 'not connected')))));
  const changes = rows.filter((r) => !r.blocked).length;
  const ok = await modal(`Apply "${p.name}"?`, h('div', {}, h('p', { style: { marginTop: 0 } }, `${changes} change${changes === 1 ? '' : 's'}.`), body),
    [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Apply', value: true, kind: 'primary' }]);
  if (!ok) return;
  const t = toast(`Applying "${p.name}"…`, 'busy', { ms: 0 });
  const r = await apply(p);
  lastUsed = p.name;
  // no pop-up for a plain success: the page marks it In use (16 Dec 2026 redesign); a failure or a skip still says so
  if (!r.failed && !r.skipped) { t.close(); rerender(); return; }
  t.update(`"${p.name}" applied`, r.failed ? 'bad' : 'info', `${r.done} changed${r.failed ? `, ${r.failed} failed` : ''}${r.skipped ? `, ${r.skipped} skipped` : ''}`);
  rerender();
}

// ---------- saving ----------
// what the connected devices are set to now; null when nothing is connected that a profile can keep
async function captureNow() {
  const snap = capture();
  const added = captureAdded();
  await loadMonitors(true);
  const mons = captureMonitors();
  if (!Object.keys(snap).length && !Object.keys(mons).length && !Object.keys(added).length) return null;
  return { snap, mons, added };
}
const NOTHING = 'Connect a device first.';
const say = (name, text, kind = '') => { ui.note = { [name]: { text, kind } }; };
// a save the server refused is said on that profile's card (9 Nov 2026: a refused save, delete or game change said
// nothing, since the buttons keep a failed action quiet, and the card looked as if it had worked)
const notSaved = async (name, e) => { say(name, `Not saved: ${e?.message || 'DeviceHub did not answer'}.`, 'bad'); await refreshList(); };

// "Save my current settings here" (Update before): the same capture; the profile keeps its name, color, games and
// place in the list, and an added device that is not plugged in now keeps what the profile had for it.
async function saveHere(p) {
  const now = await captureNow();
  ui.confirm = null;
  if (!now) { say(p.name, NOTHING, 'bad'); rerender(); return; }
  const keep = { ...(p.added || {}), ...now.added };
  const next = (x) => {
    // a device or monitor not connected now keeps what the profile had for it (31 Oct 2026: saving with the headset off
    // removed the headset from the profile, and another PC's monitors went too)
    const o = { ...x, games: x.games || [], devices: { ...(x.devices || {}), ...now.snap }, savedAt: new Date().toISOString() };
    const mons = { ...(x.monitors || {}), ...now.mons };
    delete o.monitors; delete o.added;
    if (Object.keys(mons).length) o.monitors = mons;
    if (Object.keys(keep).length) o.added = keep;
    return o;
  };
  try { await changeProfiles((now) => swap(now, p.name, next)); } catch (e) { await notSaved(p.name, e); return; }
  say(p.name, 'Saved.');
  await refreshList();
}

async function deleteProfile(p) {
  ui.confirm = null; ui.note = {}; ui.pending.delete(p.name);
  if (ui.picker === p.name) ui.picker = null;
  try {
    // the setting that names it first: refused, and nothing is deleted yet
    const wasDefault = auto.settings.defaultProfile === p.name;
    if (wasDefault) await saveSettings({ defaultProfile: '' });
    try { await changeProfiles((now) => now.filter((x) => x.name !== p.name)); } catch (e) { if (wasDefault) await saveSettings({ defaultProfile: p.name }).catch(() => {}); throw e; }
  } catch (e) { say(p.name, `Not deleted: ${e?.message || 'DeviceHub did not answer'}.`, 'bad'); }
  await refreshList();
}

const setGames = async (p, change) => {   // change: the games saved now -> the new list
  try { await changeProfiles((now) => swap(now, p.name, (x) => ({ ...x, games: change(namedGames(x)) }))); } catch (e) { await notSaved(p.name, e); return; }
  await refreshList();
};

// ---------- When to use it ----------
async function setUse(p, choice) {
  ui.note = {}; ui.confirm = null;
  const named = namedGames(p);
  if (named.length) ui.remembered[p.name] = named;
  const plan = planUse(p, choice, auto.settings.defaultProfile, ui.remembered[p.name] || []);
  if (choice === 'named' && !plan.games.length) { ui.pending.add(p.name); openPicker(p); } else ui.pending.delete(p.name);
  if (choice !== 'named' && ui.picker === p.name) ui.picker = null;
  try {
    if (JSON.stringify(plan.games) !== JSON.stringify(p.games || [])) await changeProfiles((now) => swap(now, p.name, (x) => ({ ...x, games: plan.games })));
    if (plan.defaultProfile !== undefined && plan.defaultProfile !== auto.settings.defaultProfile) await saveSettings({ defaultProfile: plan.defaultProfile });
  } catch (e) { await notSaved(p.name, e); return; }
  await refreshList();
}

async function openPicker(p) {
  ui.picker = p.name; ui.pickerApps = null; ui.pickerText = '';
  rerender();
  const apps = (await runningWindows()).filter((a) => !/^(DeviceHub|explorer|ApplicationFrameHost|TextInputHost|SystemSettings)/i.test(a.exe) && !/DeviceHub/.test(a.title));
  if (ui.picker === p.name) { ui.pickerApps = apps; rerender(); }
}
async function addGame(p, exe) {
  exe = String(exe || '').trim();
  if (!exe) return;
  const name = /\.exe$/i.test(exe) ? exe : `${exe}.exe`;
  ui.picker = null; ui.pickerText = ''; ui.pending.delete(p.name);
  await setGames(p, (now) => [...new Set([...now, name])]);
}
async function removeGame(p, g) {
  const left = namedGames(p).filter((x) => x !== g);
  if (!left.length) ui.pending.add(p.name);   // the choice stays "When these games start" until another is picked
  await setGames(p, (now) => now.filter((x) => x !== g));
}

function gamePicker(p) {
  const games = namedGames(p);
  const open = ui.picker === p.name;
  const box = h('input', { class: 'text mono', value: ui.pickerText, placeholder: 'or type its .exe name', 'aria-label': 'program name',
    oninput: (e) => { ui.pickerText = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') addGame(p, e.target.value); if (e.key === 'Escape') { ui.picker = null; rerender(); } },
    onblur: afterTyping });
  return h('div', { class: 'prof-games' },
    h('div', { class: 'facts' },
      ...games.map((g) => h('button', { class: 'pill accent', style: { cursor: 'pointer', background: 'none' }, 'aria-label': `Remove ${gameTitle(g)}`, onclick: () => removeGame(p, g) }, gameTitle(g), ' ×')),
      open ? null : h('button', { class: 'pill', style: { cursor: 'pointer', background: 'none' }, onclick: () => openPicker(p) }, '+ Add a game')),
    open ? h('div', { class: 'prof-pick' },
      h('div', { class: 'prof-label' }, 'Open programs'),
      ui.pickerApps == null ? h('div', { class: 'faint' }, 'Looking…')
        : ui.pickerApps.length ? h('div', { class: 'files prof-apps' }, ...ui.pickerApps.map((a) => h('button', { class: 'file prof-app', onclick: () => addGame(p, a.exe) }, h('div', {}, a.title, h('small', {}, a.exe)), icon('plus'))))
          : h('div', { class: 'faint' }, 'No game open. Start it, or type its name below.'),
      box,
      h('div', { class: 'actions' }, button('Add', () => addGame(p, ui.pickerText), { kind: 'primary small' }), button('Cancel', () => { ui.picker = null; rerender(); }, { kind: 'ghost small' }))) : null);
}

// ---------- the list and the details (16 Dec 2026, Shawn's pick "B · Glance") ----------
// The list on the left: each profile's name, when it turns on, and one "In use" mark. The chosen one's details on the
// right: what it sets per device, Use, Save current, Edit, Delete. Every question is still asked inside the page.
const startNew = () => { ui.adding = { step: 'name', name: '', error: '' }; ui.focusNew = true; ui.note = {}; ui.editing = null; rerender(); };
function autoSwitch() {
  const on = !!auto.settings.autoSwitch;
  return h('label', { class: 'prof-auto' }, h('span', {}, 'Switch when games start'),
    toggle({ value: on, label: 'Switch profiles when games start', onCommit: async (v) => { await saveSettings({ autoSwitch: v }); rerender(); } }));
}

function confirmBox(text, yes, yesKind, onYes) {
  return h('div', { class: 'prof-confirm' }, h('p', {}, text),
    h('div', { class: 'actions' }, button(yes, onYes, { kind: `${yesKind} small` }), button('Cancel', () => { ui.confirm = null; rerender(); }, { kind: 'ghost small' })));
}

const isHex = (s) => /^#[0-9a-f]{6}$/i.test(String(s || '').trim());
const valNode = (text) => isHex(text)
  ? h('span', { class: 'prof-color-val' }, h('i', { class: 'prof-swatch', style: { background: text } }), text.toUpperCase())
  : h('b', {}, text);
const lineEl = (l) => h('div', { class: 'prof-line' },
  h('span', { class: 'prof-line-k' }, l.label),
  h('span', { class: 'prof-line-v' }, valNode(l.text), l.now && !/^now #/i.test(l.now) ? h('span', { class: 'prof-now' }, `(${l.now})`) : null));

// one profile is "in use", never two (fix 8 of the 16 Dec 2026 review: Desktop and Rob Run were both marked Active).
// The profile auto-switch put on for a running game wins; otherwise, of the profiles the devices match now, the one
// applied last from this window, then the "no game is running" profile, then the first.
function inUseName(profiles) {
  if (!profiles?.length) return null;
  if (auto.active && profiles.some((p) => p.name === auto.active)) return auto.active;
  const matching = profiles.filter((p) => !diff(p).some((r) => !r.blocked));
  const names = matching.map((p) => p.name);
  return [lastUsed, auto.settings.defaultProfile].find((n) => n && names.includes(n)) || names[0] || null;
}

// "When Rob Run starts", "When any game starts": the choice in plain words, for the list
function whenText(p, use) {
  if (use === 'named') {
    const g = namedGames(p).map(gameTitle);
    return !g.length ? 'When these games start' : g.length === 1 ? `When ${g[0]} starts` : g.length === 2 ? `When ${g[0]} or ${g[1]} starts` : `When ${g.length} games start`;
  }
  return USES.find((u) => u.value === use)?.label || '';
}

function listItem(p, inUse, chosen) {
  const use = useOf(p, auto.settings.defaultProfile, ui.pending.has(p.name));
  const pick = () => { ui.selected = p.name; ui.confirm = null; ui.adding = null; if (ui.editing && ui.editing.name !== p.name) ui.editing = null; rerender(); };
  return h('button', { class: `prof-item${chosen ? ' on' : ''}`, 'aria-pressed': String(chosen), 'aria-label': `${p.name}${inUse ? ', in use' : ''}`, onclick: pick },
    h('span', { class: 'prof-item-top' }, h('b', {}, p.name), inUse ? pill('In use', 'good') : null),
    h('span', { class: 'prof-item-when' }, whenText(p, use)));
}

// a device's value in a few words: what that profile sets on it ("1,000 DPI · 1,000 Hz")
function deviceWords(p, id, lines) {
  const d = p.devices?.[id] || {};
  const pick = [];
  if (id === 'mouse') {
    const dpi = d[`dpi${(d.dpiStage || 1) - 1}`];
    if (dpi) pick.push(`${num(dpi)} DPI`);
    if (d.pollingRate) pick.push(`${num(d.pollingRate)} Hz`);
  } else if (id === 'headset') {
    if (d['vol:playback'] != null) pick.push(`Volume ${d['vol:playback']}%`);
    if (d.led) pick.push(d.led === 'off' || d.led === '#000000' ? 'Lights off' : d.led);
  } else if (id === 'keyboard') {
    if (d.effect != null) pick.push(d.effect === 0 ? 'Lights off' : cap(EFFECTS[d.effect]) || `Effect #${d.effect}`);
    if (d.brightness != null && d.effect !== 0) pick.push(pct255(d.brightness));
  }
  if (!pick.length) for (const l of lines.slice(0, 2)) pick.push(`${l.label} ${l.text}`);
  return h('span', { class: 'prof-dev-vals' }, ...pick.map((x, i) => [i ? ' · ' : null, isHex(x) ? h('i', { class: 'prof-swatch', style: { background: x }, title: x }) : x]).flat().filter(Boolean));
}

// Mouse, Keyboard, Headset and Monitors always (what it saves, or "not saved"); an added device when the profile has it
function setsRows(p, lines) {
  const rowsOut = [];
  const notSaved = h('span', { class: 'prof-dev-vals faint' }, 'not saved');
  for (const id of ['mouse', 'keyboard', 'headset']) {
    const mine = p.devices?.[id] && Object.keys(p.devices[id]).length ? lines.filter((l) => l.dev === devName(id)) : [];
    rowsOut.push(row(cap(id), null, mine.length ? deviceWords(p, id, mine) : notSaved.cloneNode(true)));
  }
  const monNames = Object.values(p.monitors || {}).map((m) => m?.name || 'Monitor');
  const monLines = lines.filter((l) => monNames.includes(l.dev));
  rowsOut.push(row('Monitors', null, monLines.length
    ? h('span', { class: 'prof-dev-vals' }, monLines.slice(0, 2).map((l) => `${monNames.length > 1 ? `${l.dev}: ` : ''}${l.label} ${l.text}`).join(' · ') + (monLines.length > 2 ? ' …' : ''))
    : notSaved.cloneNode(true)));
  for (const [id, entry] of Object.entries(p.added || {})) {
    const title = devices[id]?.adapter?.title || entry?.title || id;
    const mine = lines.filter((l) => l.dev === title);
    if (mine.length) rowsOut.push(row(title, null, h('span', { class: 'prof-dev-vals' }, mine.slice(0, 2).map((l) => `${l.label} ${l.text}`).join(' · '))));
  }
  return rowsOut;
}

function detailsList(p, lines) {
  if (!lines.length) return null;
  const open = ui.showAll.has(p.name);
  const groups = [...new Set(lines.map((l) => l.dev))];
  const toggleAll = () => { if (open) ui.showAll.delete(p.name); else ui.showAll.add(p.name); rerender(); };
  return h('div', { class: 'prof-sets' },
    h('div', { class: 'prof-sum' },
      h('span', { class: 'faint' }, `${lines.length} saved ${lines.length === 1 ? 'setting' : 'settings'}`),
      h('button', { class: 'prof-link', 'aria-expanded': String(open), 'aria-label': `Show what ${p.name} sets`, onclick: toggleAll }, open ? 'Hide details' : 'Details')),
    open ? h('div', { class: 'prof-details' }, ...groups.map((dev) => h('div', { class: 'prof-detail-group' },
      h('div', { class: 'prof-detail-head' }, dev),
      ...lines.filter((l) => l.dev === dev).map(lineEl)))) : null);
}

// an extra line under the choice only when the choice alone does not tell the whole story
function useNote(p, use, s) {
  const games = use === 'any' || use === 'named';
  if (games && s.defaultProfile && p.name === s.defaultProfile) return 'Also when no game runs.';
  if (games && !s.autoSwitch) return 'Turn on switching at the top.';
  return null;
}

const labelled = (el, text) => { el.setAttribute('aria-label', text); return el; };

function profileCard(p, inUse) {
  if (ui.editing?.name === p.name) return editCard(p);
  const s = auto.settings;
  const rows = diff(p);
  const readyChanges = rows.filter((r) => !r.blocked);
  const use = useOf(p, s.defaultProfile, ui.pending.has(p.name));
  const lines = setsLines(p, rows);
  const asking = ui.confirm?.name === p.name ? ui.confirm.what : null;
  const note = ui.note[p.name];
  const extra = useNote(p, use, s);
  const saved = p.savedAt && !Number.isNaN(Date.parse(p.savedAt)) ? `Updated ${new Date(p.savedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.` : '';
  const ask = (what) => { ui.confirm = { name: p.name, what }; ui.note = {}; rerender(); };
  const differs = !inUse && readyChanges.length ? `${readyChanges.length} ${readyChanges.length === 1 ? 'setting differs' : 'settings differ'} from your current settings.` : '';
  return h('div', { class: 'profile prof-detail' },
    h('div', { class: 'prof-head' },
      h('h2', {}, p.name),
      h('div', { class: 'actions' },
        inUse ? null : button('Use', () => { ui.note = {}; return applyWithPreview(p); }, { kind: 'primary small' }),
        button('Save current', () => ask('save'), { kind: 'small', title: 'Update this profile with your current device settings' }),
        button('Edit', () => startEdit(p), { kind: 'small', title: 'Change, remove or add settings' }))),
    asking === 'save' ? confirmBox('Overwrite this profile with your current device settings?', 'Save current', 'primary', () => saveHere(p))
      : asking === 'delete' ? confirmBox(`Delete "${p.name}"?`, 'Delete', 'danger', () => deleteProfile(p)) : null,
    note ? h('div', { class: `prof-note${note.kind ? ` ${note.kind}` : ''}`, role: 'status' }, note.text) : null,
    h('div', { class: 'prof-rows' },
      row('Turns on', null, dropdown({ label: `When to use ${p.name}`, value: use, options: USES, onChange: (v) => setUse(p, v) })),
      extra ? h('div', { class: 'prof-note prof-use-note' }, extra) : null,
      use === 'named' ? gamePicker(p) : null,
      ...setsRows(p, lines)),
    detailsList(p, lines),
    h('div', { class: 'prof-foot' },
      h('span', { class: 'faint' }, [saved, differs].filter(Boolean).join(' ')),
      labelled(button('Delete', () => ask('delete'), { kind: 'ghost small danger', ic: 'trash' }), `Delete ${p.name}`)));
}

// ---------- Edit: change, take out or add a setting (28 Oct 2026) ----------
// Only the profile is saved (read back after); no device is written until Apply profile.
const startEdit = (p) => {
  ui.editing = { name: p.name, draft: structuredClone({ name: p.name, devices: p.devices || {}, monitors: p.monitors, added: p.added }), raw: {}, errors: {}, error: '' };
  if (!ui.editing.draft.monitors) delete ui.editing.draft.monitors;
  if (!ui.editing.draft.added) delete ui.editing.draft.added;
  ui.confirm = null; ui.note = {}; ui.adding = null;
  if (!monitorList() && !isDemo()) loadMonitors(false).then(() => rerender());
  rerender();
};
const stopEdit = () => { ui.editing = null; rerender(); };

// the field for one place in the draft, with what that place's device calls the setting
function placeOf(ref, draft) {
  const { t, id, key } = parseRef(ref);
  const cur = getAt(draft, ref);
  if (t === 'a') {
    const s = addedSetting(id, key) || null;
    return { label: s?.label || key, field: fieldOf(id, key, { setting: s, current: cur }), setting: s, dev: id, key };
  }
  const dev = t === 'm' ? 'monitor' : id;
  return { label: t === 'd' ? plain(id, key, cur)[0] : keyLabel('monitor', key), field: fieldOf(dev, key, { current: cur }), dev, key };
}

const editGroups = (d) => {
  const out = [];   // [{ group, refs }]
  for (const [id, vals] of Object.entries(d.devices || {})) if (PROFILE_KEYS[id]) out.push({ group: devName(id), refs: Object.keys(vals).filter((k) => Object.hasOwn(PROFILE_KEYS[id], k)).map((k) => `d|${id}|${k}`) });
  for (const [mid, vals] of Object.entries(d.monitors || {})) out.push({ group: vals?.name || 'Monitor', refs: Object.keys(MONITOR_KEYS).filter((k) => vals?.[k] != null).map((k) => `m|${mid}|${k}`) });
  for (const [id, e] of Object.entries(d.added || {})) out.push({ group: devices[id]?.adapter?.title || e?.title || id, refs: Object.keys(e?.values || {}).map((k) => `a|${id}|${k}`) });
  return out.filter((g) => g.refs.length);
};

function editSet(ref, value) {
  const e = ui.editing;
  e.draft = setAt(e.draft, ref, value);
  delete e.raw[ref]; delete e.errors[ref]; e.error = '';
}

function editControl(ref, pl, cur) {
  const e = ui.editing, f = pl.field;
  const name = `${pl.label} in ${e.name}`;
  if (!f) return h('span', { class: 'prof-edit-fixed', title: 'Set this on the device page, then Save current' }, pl.setting ? showAdded(pl.setting, cur) : showValue(pl.dev, pl.key, cur));
  if (f.kind === 'toggle') return toggle({ value: !!cur, label: name, onCommit: (v) => { editSet(ref, v); } });
  if (f.kind === 'color') return h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(String(cur || '')) ? String(cur).toLowerCase() : '#ffffff', 'aria-label': name, oninput: (ev) => editSet(ref, ev.target.value.toLowerCase()) });
  if (f.kind === 'choice') {
    const idx = f.options.findIndex((o) => JSON.stringify(o.value) === JSON.stringify(cur));
    return dropdown({ label: name, value: idx < 0 ? null : idx, options: f.options.map((o, i) => ({ value: i, label: o.label })), onChange: (v) => { editSet(ref, f.options[Number(v)].value); rerender(); } });
  }
  const shown = Object.hasOwn(e.raw, ref) ? e.raw[ref] : String(toEdit(f, cur) ?? '');
  return h('input', { class: 'text mono', type: 'text', inputmode: 'numeric', value: shown, 'aria-label': `${name}${f.unit ? ` (${f.unit})` : ''}`, placeholder: `${f.min}-${f.max}`,
    oninput: (ev) => { e.raw[ref] = ev.target.value; delete e.errors[ref]; },
    onkeydown: (ev) => { if (ev.key === 'Enter') saveEdit(); if (ev.key === 'Escape') stopEdit(); },
    onblur: afterTyping });
}

function editRow(ref) {
  const e = ui.editing;
  const pl = placeOf(ref, e.draft);
  const cur = getAt(e.draft, ref);
  const unit = pl.field?.kind === 'number' && pl.field.unit ? ` (${pl.field.unit})` : '';
  return h('div', { class: 'prof-edit-row' },
    h('span', {}, pl.label + unit),
    editControl(ref, pl, cur),
    h('button', { class: 'prof-edit-x', 'aria-label': `Remove ${pl.label} from ${e.name}`, title: 'Remove from this profile', onclick: () => { e.draft = removeAt(e.draft, ref); delete e.raw[ref]; delete e.errors[ref]; rerender(); } }, '×'),
    e.errors[ref] ? h('div', { class: 'err', role: 'status' }, `${pl.label}: ${e.errors[ref]}.`) : null);
}

function addPicker() {
  const e = ui.editing;
  const more = addable(e.draft, { monitors: monitorList() || [], groupName: devName });
  if (!more.length) return null;
  return h('div', { class: 'prof-use' },
    h('div', { class: 'prof-label' }, 'Add a setting'),
    dropdown({ label: `Add a setting to ${e.name}`, value: null, placeholder: 'Pick a setting…', options: more.map((m) => ({ value: m.ref, label: `${m.group}: ${m.label}` })),
      onChange: (ref) => {
        const { t, id, key } = parseRef(ref);
        const dev = t === 'm' ? 'monitor' : id;
        const f = fieldOf(dev, key);
        const live = t === 'm' ? (monitorList() || []).find((m) => m.id === id)?.[key]?.value : devices[id]?.status === 'connected' ? devices[id].values?.[key] : undefined;
        const monitorName = t === 'm' ? (monitorList() || []).find((m) => m.id === id)?.name : undefined;
        e.draft = setAt(e.draft, ref, startValue(f, live), { monitorName });
        e.error = '';
        rerender();
      } }));
}

async function saveEdit() {
  const e = ui.editing;
  if (!e) return;
  // the boxes being typed in: each one checked; nothing is saved while one is wrong
  for (const [ref, text] of Object.entries(e.raw)) {
    const r = fromEdit(placeOf(ref, e.draft).field, text);
    if (r.ok) { e.draft = setAt(e.draft, ref, r.value); delete e.raw[ref]; delete e.errors[ref]; } else e.errors[ref] = r.error;
  }
  const name = String(e.draft.name || '').trim().slice(0, 100);
  e.error = !name ? 'Type a name.'
    : name.toLowerCase() !== e.name.toLowerCase() && (list || []).some((x) => x.name.toLowerCase() === name.toLowerCase()) ? `"${name}" exists. Pick another name.`
      : Object.keys(e.errors).length ? 'Fix the fields marked in red.'
        : !countSettings(e.draft) ? 'Keep at least one setting, or delete the profile.' : '';
  if (e.error) { rerender(); return; }
  const old = (list || []).find((x) => x.name === e.name);
  if (!old) { ui.editing = null; await refreshList(); return; }
  // on the profile as it is saved now, not as this window last read it: a game another window added stays (28 Dec 2026)
  let next = null;
  const edited = (now) => {
    if (name.toLowerCase() !== e.name.toLowerCase() && now.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new Error(`"${name}" exists`);
    return swap(now, e.name, (x) => {
      next = { ...x, name, devices: e.draft.devices || {}, savedAt: new Date().toISOString() };
      delete next.monitors; delete next.added;
      if (e.draft.monitors && Object.keys(e.draft.monitors).length) next.monitors = e.draft.monitors;
      if (e.draft.added && Object.keys(e.draft.added).length) next.added = e.draft.added;
      return next;
    });
  };
  // a refused save keeps the card open with its edits, and says why
  try { await changeProfiles(edited); } catch (x) { e.error = `Not saved: ${x?.message || 'DeviceHub did not answer'}.`; rerender(); return; }
  let late = '';
  if (name !== e.name && auto.settings.defaultProfile === e.name) { try { await saveSettings({ defaultProfile: name }); } catch { late = ' Not kept as the profile for when no game is running: choose it again under When to use it.'; } }
  const back = (await readProfiles().catch(() => [])).find((x) => x.name === name);   // read back what was saved
  ui.editing = null; ui.selected = name;
  if (JSON.stringify(back) === JSON.stringify(next)) say(name, `Saved. Apply profile to use it now.${late}`, late ? 'bad' : undefined);
  else say(name, 'The saved profile did not read back the same. Open Edit and check it.', 'bad');
  await refreshList();
}

function editCard(p) {
  const e = ui.editing;
  const groups = editGroups(e.draft);
  return h('div', { class: 'profile', style: { '--pc': p.color } },
    h('h3', {}, `Edit ${p.name}`),
    h('div', {},
      h('div', { class: 'prof-label' }, 'Name'),
      h('input', { class: 'text', value: e.draft.name, maxlength: 100, 'aria-label': `Name of ${e.name}`,
        oninput: (ev) => { e.draft.name = ev.target.value; }, onkeydown: (ev) => { if (ev.key === 'Enter') saveEdit(); if (ev.key === 'Escape') stopEdit(); }, onblur: afterTyping })),
    h('div', { class: 'prof-edit' },
      groups.length ? groups.map((g) => h('div', { class: 'prof-edit-group' }, h('div', { class: 'prof-detail-head' }, g.group), ...g.refs.map(editRow)))
        : h('div', { class: 'faint' }, 'No settings yet. Add one below.')),
    addPicker(),
    h('div', { class: 'prof-when' }, 'Saving changes only the profile. Apply profile sets the devices.'),
    e.error ? h('div', { class: 'prof-note bad', role: 'status' }, e.error) : null,
    h('div', { class: 'actions' }, button('Save', () => saveEdit(), { kind: 'primary small' }), button('Cancel', stopEdit, { kind: 'ghost small' })));
}

// ---------- New profile from my current settings ----------
const flowKeys = (now) => {
  const out = [];   // [{ group, items: [{ key, label, text }] }]
  for (const [id, vals] of Object.entries(now.snap)) out.push({ group: devName(id), items: Object.entries(vals).map(([k, v]) => { const [label, text] = plain(id, k, v); return { key: `d|${id}|${k}`, label, text }; }) });
  for (const [mid, vals] of Object.entries(now.mons)) out.push({ group: vals.name || 'Monitor', items: Object.keys(MONITOR_KEYS).filter((k) => vals[k] != null).map((k) => ({ key: `m|${mid}|${k}`, label: keyLabel('monitor', k), text: showValue('monitor', k, vals[k]) })) });
  for (const [id, entry] of Object.entries(now.added)) out.push({ group: entry.title || id, items: Object.entries(entry.values).map(([k, v]) => { const s = addedSetting(id, k); return { key: `a|${id}|${k}`, label: s?.label || k, text: showAdded(s, v) }; }) });
  return out.filter((g) => g.items.length);
};

async function flowNext() {
  const a = ui.adding;
  const name = (a.name || '').trim().slice(0, 100);
  if (!name) { a.error = 'Type a name first.'; rerender(); return; }
  if ((list || []).some((p) => p.name.toLowerCase() === name.toLowerCase())) { a.error = `"${name}" exists. Pick another name.`; rerender(); return; }
  const now = await captureNow();
  if (!now) { a.error = NOTHING; rerender(); return; }
  ui.adding = { step: 'pick', name, ...now, off: new Set(), error: '' };
  rerender();
}

async function flowSave() {
  const a = ui.adding;
  const on = (k) => !a.off.has(k);
  const pickVals = (vals, prefix) => Object.fromEntries(Object.entries(vals).filter(([k]) => on(`${prefix}|${k}`)));
  const devs = {}, mons = {}, added = {};
  for (const [id, vals] of Object.entries(a.snap)) { const v = pickVals(vals, `d|${id}`); if (Object.keys(v).length) devs[id] = v; }
  for (const [mid, vals] of Object.entries(a.mons)) {
    const v = Object.fromEntries(Object.keys(MONITOR_KEYS).filter((k) => vals[k] != null && on(`m|${mid}|${k}`)).map((k) => [k, vals[k]]));
    if (Object.keys(v).length) mons[mid] = { name: vals.name, ...v };
  }
  for (const [id, entry] of Object.entries(a.added)) { const v = pickVals(entry.values, `a|${id}`); if (Object.keys(v).length) added[id] = { title: entry.title, values: v }; }
  if (!Object.keys(devs).length && !Object.keys(mons).length && !Object.keys(added).length) { a.error = 'Tick at least one setting.'; rerender(); return; }
  // a refused save keeps the ticks on screen, and says why
  try { await changeProfiles((now) => { if (now.some((p) => p.name.toLowerCase() === a.name.toLowerCase())) throw new Error(`"${a.name}" exists`); return [...now, { name: a.name, color: PROFILE_COLORS[now.length % PROFILE_COLORS.length], games: [], devices: devs, ...(Object.keys(mons).length ? { monitors: mons } : {}), ...(Object.keys(added).length ? { added } : {}), savedAt: new Date().toISOString() }]; }); }
  catch (e) { a.error = `Not saved: ${e?.message || 'DeviceHub did not answer'}.`; rerender(); return; }
  ui.adding = null; ui.selected = a.name;
  say(a.name, 'Saved. Pick when to use it.');
  await refreshList();
}

// one device's settings with a box each, and one box for the whole device (ticks or unticks them all)
function flowGroup(a, g) {
  const boxes = [];
  const all = h('input', { type: 'checkbox', 'aria-label': `Keep every ${g.group} setting` });
  const paintAll = () => {
    const off = g.items.filter((it) => a.off.has(it.key)).length;
    all.checked = off === 0; all.indeterminate = off > 0 && off < g.items.length;
  };
  all.addEventListener('change', () => {
    for (const [i, it] of g.items.entries()) { if (all.checked) a.off.delete(it.key); else a.off.add(it.key); boxes[i].checked = all.checked; }
    paintAll();
  });
  const items = g.items.map((it) => {
    const box = h('input', { type: 'checkbox', checked: a.off.has(it.key) ? null : true, onchange: (e) => { if (e.target.checked) a.off.delete(it.key); else a.off.add(it.key); paintAll(); } });
    boxes.push(box);
    return h('label', { class: 'prof-check' }, box, h('span', {}, `${it.label}: `, h('b', {}, it.text)));
  });
  paintAll();
  return h('div', { class: 'prof-group' }, h('label', { class: 'prof-check prof-check-all' }, all, h('b', {}, g.group)), h('div', { class: 'prof-group-items' }, ...items));
}

function newTile() {
  const a = ui.adding;
  const cancel = () => { ui.adding = null; rerender(); };
  if (!a) return null;   // started from the top card's New profile button
  const err = a.error ? h('div', { class: 'prof-note bad', role: 'status' }, a.error) : null;
  if (a.step === 'name') {
    return h('div', { class: 'profile prof-flow' }, h('h3', {}, 'New profile'),
      h('div', { class: 'prof-label' }, 'Name'),
      h('input', { class: 'text', value: a.name, placeholder: 'e.g. Valorant or Work', maxlength: 100, 'aria-label': 'Profile name', dataset: { newname: '1' },
        oninput: (e) => { a.name = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') flowNext(); if (e.key === 'Escape') cancel(); },
        onblur: afterTyping }),
      err,
      h('div', { class: 'actions' }, button('Next', () => flowNext(), { kind: 'primary small' }), button('Cancel', cancel, { kind: 'ghost small' })));
  }
  return h('div', { class: 'profile prof-flow' }, h('h3', {}, `New profile: ${a.name}`),
    h('div', { class: 'prof-when' }, 'Clear the settings to leave out.'),
    ...flowKeys(a).map((g) => flowGroup(a, g)),
    err,
    h('div', { class: 'actions' }, button('Save', () => flowSave(), { kind: 'primary small' }), button('Cancel', cancel, { kind: 'ghost small' })));
}

// Move to another PC (11 Nov 2026, Shawn: "take all of my local keybindings and controls and get them on my laptop",
// "specifically for game settings"): the setup file (core/setup.js) holds the profiles, Game mode's games, every
// device's settings with the keyboard's keys and macros, and sound. Loading lists every change, grouped, each group
// on a switch (pages/backups.js), and writes nothing before Yes. Another PC's OneDrive copy is offered here too.
let moveOd = null, moveAsked = false, moveNote = '', moveGames = null;
function moveCard() {
  if (isDemo()) return null;
  if (!moveAsked) {
    moveAsked = true;
    fetch('/api/onedrive').then((r) => (r.ok ? r.json() : null)).then((j) => { moveOd = j; rerender(); }).catch(() => {});
    fetch('/api/game-settings/backup').then((r) => (r.ok ? r.json() : null)).then((j) => { moveGames = j; rerender(); }).catch(() => {});
  }
  const putBackGames = async () => {
    moveNote = 'Restoring game settings…'; rerender();
    try {
      const r = await fetch('/api/game-settings/put-back', { method: 'POST' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `error ${r.status}`);
      moveNote = j.failed ? `${j.done} restored, ${j.failed} not (see Activity).` : `Restored: ${j.games.join(', ')}.`;
    } catch (e) { moveNote = `Not restored: ${e.message}.`; }
    moveAsked = false; rerender();
  };
  const save = async () => {
    moveNote = 'Saving…'; rerender();
    try { const r = await saveSetup(); moveNote = `Saved in Downloads.${r.skipped.length ? ` Not connected, so not in it: ${r.skipped.join(', ')}.` : ''}`; }
    catch (e) { moveNote = `Not saved: ${e.message}.`; }
    rerender();
  };
  const bring = async (pc) => {
    try {
      const r = await fetch(`/api/onedrive/read?pc=${encodeURIComponent(pc)}`);
      if (!r.ok) throw new Error(`error ${r.status}`);
      reviewSetup(await r.json(), `on ${pc}`, pc);
    } catch (e) { moveNote = `Not read: ${e.message}.`; rerender(); }
  };
  const others = (moveOd?.on && moveOd.others) || [];
  return card([h('h2', {}, 'Move to another PC')],
    row('Setup file', 'Profiles, game settings, keys, macros and sound.', h('div', { class: 'srow-ctl' },
      button('Save', save, { kind: 'ghost small' }), button('Load…', loadSetupFile, { kind: 'ghost small' }))),
    ...others.slice(0, 3).map((o) => row(`From ${o.pc}`, 'Its OneDrive copy. You pick what to bring.', button('Review', () => bring(o.pc), { kind: 'ghost small' }))),
    moveGames ? row('Game settings', `Loaded ${dateTime(moveGames.at)}: ${moveGames.games.join(', ')}.`, button('Restore', putBackGames, { kind: 'ghost small' })) : null,
    moveNote ? h('div', { class: 'faint', role: 'status', style: { marginTop: '8px' } }, moveNote) : null);
}

export default {
  id: 'profiles', title: 'Profiles', icon: 'profiles', accent: 'var(--signal)',
  watches: ['mouse', 'headset', 'keyboard', 'auto'],  // what differs follows the devices; activity lines do not redraw it (21 Oct 2026)
  keepAlive() { if (!typing()) return false; deferred = true; return true; },
  render() {
    rerender = () => {
      const el = document.querySelector('#main .page');
      if (!el || location.hash !== '#/profiles') return;
      deferred = false;
      // the control that had focus gets it back (found by its name), so Enter in a box keeps the place
      const was = el.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
      const next = Object.assign(this.render(), { className: 'page no-anim' });
      el.replaceWith(next);
      if (was) [...next.querySelectorAll('[aria-label]')].find((x) => x.getAttribute('aria-label') === was)?.focus();
    };
    if (Date.now() - readAt > (list ? 5000 : 3000)) refreshList(true);
    if (!monitorList() && !isDemo()) loadMonitors(false).then(() => rerender());
    if (ui.focusNew) { ui.focusNew = false; setTimeout(() => document.querySelector('#main [data-newname]')?.focus(), 0); }

    const profilesNow = list || [];
    const inUse = inUseName(profilesNow);
    if (!profilesNow.some((p) => p.name === ui.selected)) ui.selected = inUse || profilesNow[0]?.name || null;
    const chosen = profilesNow.find((p) => p.name === ui.selected);
    const right = ui.adding ? newTile()
      : chosen ? profileCard(chosen, chosen.name === inUse)
        : list ? h('div', { class: 'profile prof-detail prof-empty' }, h('h2', {}, 'No profiles yet'), h('p', { class: 'faint' }, 'Save what your devices are set to now, and use it again later.'),
          h('div', { class: 'actions' }, button('New profile', startNew, { kind: 'primary small', ic: 'plus' })))
          : readError ? h('div', { class: 'profile prof-detail prof-empty' }, h('h2', {}, 'Profiles not loaded'), h('p', { class: 'faint', role: 'status' }, `${readError}. Trying again.`)) : null;
    return h('div', { class: 'prof-page' },
      topbar('Profiles', autoSwitch()),
      h('div', { class: 'prof-glance' },
        h('nav', { class: 'profile prof-list', 'aria-label': 'Profiles' },
          ...profilesNow.map((p) => listItem(p, p.name === inUse, !ui.adding && p.name === ui.selected)),
          h('div', { class: 'prof-new' }, button('New profile', startNew, { kind: 'ghost small', ic: 'plus' }))),
        right),
      h('div', { class: 'prof-more' },
        gameModeCard(() => rerender()),
        makerImportCard(() => refreshList()),
        moveCard()));
  },
};
