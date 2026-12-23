// Overview: one bay per device, the PC's readings, quick buttons and the activity feed.
import { h, icon, fmt, dateTime } from '../ui/dom.js';
import { tileOrder, dpiInUse } from '../core/tile-order.js';
import { env } from '../core/env.js';
import { button, card, loadBatteryEstimates, skeleton } from '../ui/controls.js';
import { devices, activity, connect, write, isDemo, isRemote, shownDevices, noDevicesYet, stillLooking } from '../core/devices.js';
import { artOf, genericArtFor } from '../ui/art.js';
import { everyVisible } from '../core/visible-timer.js';
import { closeAfterScreensOff } from '../core/idle-close.js';
import { gameModeLine } from './game-mode-card.js';   // (27 Oct 2026) "Valorant mode on" under Profiles
import { prettyExe } from '../core/autoswitch.js';
import { EFFECTS } from '../devices/keycodes.js';
import { meter, micState, dots, signal, colorDot } from '../ui/gauges.js';
import { toast } from '../ui/overlay.js';
import { LIFT_OFF } from '../devices/pulsar.js';
import { loadPc, otherDevices, pcLoaded, copyPrompt } from './pc-lights.js';
import { getHelp } from '../ui/get-help.js';
import { genericDongle } from '../core/generic-dongle.js';
import { deviceRows, countNeeds, summaryLine } from '../core/setup-list.js';
// Learn a device and Backups load only when used from here (27 Oct 2026: the Overview, the first page, loaded both)
const learnThis = async (...a) => (await import('./learn.js')).learnThis(...a);
const reviewSetup = async (...a) => (await import('./backups.js')).reviewSetup(...a);

// The keyboard's lighting effect by name ("Solid" for effect 1), not its number.
const effectName = (n) => { const e = EFFECTS[n]; if (e == null) return n ?? '—'; const t = e === 'solid color' ? 'solid' : e.split(' ')[0]; return t[0].toUpperCase() + t.slice(1); };
// The headset's EQ preset (iCUE's preset file: the first slot that holds a known preset, measured 19 Oct 2026 as
// slot 2 = "Custom Preset 1"). Read once per minute at most.
let eq = null, eqAt = 0;
function eqName(redraw) {
  if (!isDemo() && Date.now() - eqAt > 60000) {
    eqAt = Date.now();
    fetch('/api/eq').then((r) => r.json()).then((j) => { eq = j; redraw(); }).catch(() => {});
  }
  if (isDemo()) return 'Custom Preset 1';
  const names = Object.fromEntries((eq?.presets || []).map((p) => [p.id, p.name]));
  if (eq?.engine === 'eqapo') return names[eq.activeId] || '—';
  const slot = (eq?.slots || []).find((x) => names[x.id]);
  return slot ? names[slot.id] : '—';
}

const COLORS = { mouse: 'var(--c-mouse)', headset: 'var(--c-headset)', keyboard: 'var(--c-keyboard)' };
const colorFor = (dOrId) => {
  const d = typeof dOrId === 'string' ? devices[dOrId] : dOrId;
  if (!d) return COLORS[dOrId] || 'var(--signal)';
  if (COLORS[d.id]) return COLORS[d.id];
  const k = String(d.adapter?.kind || '').toLowerCase();
  return k.includes('mouse') ? COLORS.mouse : k.includes('headset') ? COLORS.headset : k.includes('keyboard') ? COLORS.keyboard : 'var(--signal)';
};

function pluginReadouts(d) {
  const v = { ...(d.values || {}) }, settings = d.adapter?.settings || [];
  // no DPI of its own, but stages and the one in use: that stage's DPI is the mouse's DPI now
  if (v.dpi == null) { const x = dpiInUse(v); if (x != null) v.dpi = x; }
  const ordered = tileOrder(d.adapter?.kind || '', v.dpi != null && !settings.some((s) => s.key === 'dpi') ? [{ key: 'dpi', label: 'DPI', type: 'slider' }, ...settings] : settings);
  const out = [];
  for (const s of ordered) {
    const val = v[s.key];
    if (val == null || val === '') continue;
    if (/polling|reportrate/i.test(s.key) && Number.isFinite(Number(val))) out.push([s.label || 'Polling', signal({ hz: Number(val) })]);
    else if (/brightness/i.test(s.key) && Number.isFinite(Number(val)) && s.max > 0) {
      const pct = Math.round((Number(val) / s.max) * 100);
      out.push([s.label || 'Brightness', meter({ ic: 'lighting', pct, value: `${pct}%` })]);
    } else if (s.type === 'toggle') out.push([s.label || s.key, val ? 'On' : 'Off']);
    else if (s.type === 'choice') {
      const opt = (s.options || []).find((o) => o.value === val);
      out.push([s.label || s.key, String(opt ? opt.label : val)]);
    } else if (typeof val === 'number' || typeof val === 'string') {
      out.push([s.label || s.key, `${Number.isFinite(val) && /dpi/i.test(s.key) ? fmt(val) : val}${s.unit && /^[A-Za-z]/.test(s.unit) ? ` ${s.unit}` : s.unit || ''}`]);
    }
    if (out.length >= 3) break;
  }
  if (!out.length && d.info?.Model) out.push(['Model', String(d.info.Model).replace(/\s*\([^)]*\)\s*/g, ' ').trim()]);
  return out.slice(0, 3);
}

// the mic as the Headset page shows it: the HS80's own mute, or for any other headset Windows' mute (a generic
// headset's tile read "Mic —" while its page said On)
export const micOn = (d) => d?.values?.['prop:micEnabled'] ?? (d?.adapter?.mode === 'generic' && typeof d.values?.['mute:recording'] === 'boolean' ? !d.values['mute:recording'] : undefined);
function readouts(d, redraw) {
  const v = d.values;
  if (d.status !== 'connected') return [];
  // receiver plugged in but the headset off: nothing to show, its values are only the last ones it had
  if (d.id === 'headset' && !v.headsetOn) return [];
  // values as small gauges in the battery's style (ui/gauges.js); the EQ name and lift-off stay words
  if (d.id === 'mouse') return [['DPI', dots({ n: v.dpiStage, of: v.stageCount || 4, value: fmt(v[`dpi${(v.dpiStage || 1) - 1}`]) })], ['Polling', signal({ hz: v.pollingRate })], ['Lift-off', LIFT_OFF[v.liftOff] || '—']];
  if (d.id === 'headset') return [['Volume', meter({ ic: 'volume', pct: v['vol:playback'], value: v['vol:playback'] != null ? `${v['vol:playback']}%` : '—' })], ['Mic', micState({ on: micOn(d) })], ['EQ', eqName(redraw)]];
  if (d.id === 'keyboard') {
    const layers = d.adapter.session?.info.layers;
    const pctB = v.brightness != null ? (v.brightness >= 250 ? 100 : Math.round((v.brightness / 255) * 100)) : null;
    const color = v.hue != null ? `hsl(${Math.round((v.hue / 255) * 360)} ${Math.round(((v.saturation ?? 255) / 255) * 100)}% 55%)` : null;
    return [['Layers', dots({ of: layers || 1, value: layers ?? '—' })], ['Backlight', meter({ ic: 'lighting', pct: pctB, value: pctB != null ? `${pctB}%` : '—' })], ['Effect', colorDot({ color, value: effectName(v.effect) })]];
  }
  if (d.adapter?.plugin) return pluginReadouts(d);
  return [];
}

// A PC with none of the supported devices (yet): the shared library sets known ones up by itself; Learn a device for
// the rest (ADD-YOUR-DEVICES.md).
// While the window has just opened it only says it is looking, so a PC that has them never flashes this.
let lookTimer = null;
function firstRun(go, redraw) {
  // the first seconds: the three device tiles as faint generic drawings with a light sweeping over them, marked Looking, and
  // shimmering lines where their readings will be (21 Oct 2026, Shawn: a splash that shows the tiles loading)
  if (stillLooking()) {
    // one redraw when the looking ends, not one per redraw while it lasts (31 Oct 2026)
    if (!lookTimer) lookTimer = setTimeout(() => { lookTimer = null; redraw(); }, 12500);
    return h('div', { class: 'bays', style: { '--bays': 3 } }, ...[['mouse', 'Mouse'], ['headset', 'Headset'], ['keyboard', 'Keyboard']].map(([id, kind]) =>
      h('div', { class: 'bay ghost', 'aria-label': `Looking for the ${kind.toLowerCase()}` },
        h('div', { class: 'bay-top' }, h('span', { class: 'bay-kind' }, kind), h('span', { class: 'ghost-pill' }, h('i'), 'Looking')),
        // a plain outline of the kind of device, not a particular model (Shawn: "generic so anyone with any device just sees it")
        h('div', { class: 'bay-art' }, genericArtFor[id]()),
        h('div', { class: 'bay-head' }, skeleton([62])),
        h('div', { class: 'readouts' }, skeleton([80, 64, 72])))));
  }
  return h('div', { class: 'panel first-run' },
    h('h2', {}, 'No devices set up yet'),
    h('p', {}, 'Known devices appear here by themselves.'),
    null,
    // devices on this PC from a known brand
    (() => {
      if (!pcLoaded()) { loadPc(false, redraw); return null; }
      const found = otherDevices();
      return found.length ? h('div', { class: 'first-found' }, h('h3', {}, 'Found on this PC'),
        ...found.map((u) => {
          // a generic 2.4G receiver: one plain line and Request support instead of Learn it (Learn refuses its chip's id)
          const gd = genericDongle(u);
          return h('div', { class: 'pc-other' }, h('div', { class: 'grow' }, h('b', {}, u.name || (gd ? 'USB receiver' : `${u.brand.name} device`)), h('small', { class: 'faint' }, ` ${u.brand.shared ? u.brand.name : u.brand.name + ' · ' + u.brand.category} · USB ${u.id}`),
            gd ? h('small', { style: { display: 'block' } }, gd.line) : null),
          gd ? getHelp(`request:${u.vid}:${u.pid}`, null, { label: 'Request support', request: { vid: u.vid, pid: u.pid, name: u.name || '' }, kind: 'ghost small' })
            : button('Learn this device', async () => { await learnThis(u.vid, u.pid); go('learn'); }, { kind: 'ghost small', ic: 'plug' }),
          button('Copy prompt', () => copyPrompt(u), { kind: 'ghost small' }));
        })) : null;
    })(),
    h('div', { class: 'actions' },
      // everything to set up, on one page (pages/setup.js)
      button('Open Setup', () => go('setup'), { kind: 'primary small', ic: 'check' }),
      button('Learn a device', () => go('learn'), { kind: 'ghost small', ic: 'plug' }),
      button('Monitors', () => go('monitors'), { kind: 'ghost small', ic: 'monitor' }),
      // DeviceHub's own folder (1 Nov 2026, a new-setup audit: "Open folder" alone did not say which)
      button('Open DeviceHub folder', () => fetch('/api/reveal', { method: 'POST' }), { kind: 'ghost small', ic: 'external', title: 'Where DeviceHub is installed on this PC' })));
}

// The Set up card (22 Oct 2026; helpers/auto-setup.mjs, GET /api/setup): on a PC where DeviceHub installed something
// from the device library or something still needs attention, what was found, what works now, what is optional and
// what still needs a learning session. Shown only when /api/setup says show (never on a PC where everything is built
// in); Dismiss hides it until the summary says something new (kept in setup.json).
// Another PC's setup in OneDrive (helpers/onedrive-setup.mjs): offered once per copy it saves. Review opens the setup
// file's usual confirmation on the Backups page (every change listed, nothing written before Load).
let oneDriveOffer, oneDriveAsked = false;
function oneDriveBanner(redraw, fresh) {
  if (isDemo()) return null;
  if (fresh) oneDriveAsked = false;   // asked again each time the Overview is opened
  if (!oneDriveAsked) { oneDriveAsked = true; fetch('/api/onedrive').then((r) => (r.ok ? r.json() : null)).then((j) => { oneDriveOffer = j?.others?.find((o) => !o.seen) || null; if (oneDriveOffer) redraw(); }).catch(() => {}); }
  const o = oneDriveOffer;
  if (!o) return null;
  const when = dateTime(o.savedAt);
  const notNow = () => { oneDriveOffer = null; redraw(); fetch('/api/onedrive/dismiss', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pc: o.pc }) }).catch(() => {}); };
  const review = async () => {
    try {
      const r = await fetch(`/api/onedrive/read?pc=${encodeURIComponent(o.pc)}`);
      if (!r.ok) throw new Error(`error ${r.status}`);
      await reviewSetup(await r.json(), `on ${o.pc} (${when})`, o.pc);
    } catch (e) { toast('Could not read it', 'bad', { detail: e.message }); }
  };
  return h('div', { class: 'banner info od-offer' }, icon('backups'),
    h('div', { class: 'grow' }, h('b', {}, `Bring your settings from ${o.pc}?`), h('small', {}, `Saved in your OneDrive ${when}. You review every change first.`)),
    h('div', { class: 'actions' }, button('Review', review, { kind: 'primary small' }), button('Not now', notNow, { kind: 'ghost small' })));
}

// "Your device is supported now" (29 Oct 2026; helpers/support-wait.mjs): a device the person pressed Request support for
// now has a library driver. Install is the person's click (the Set up card's own route); Not now forgets it.
let arrivedList = null, arrivedAsked = false;
const arrivedNote = {};
function supportedNow(redraw, fresh) {
  if (isDemo()) return null;
  if (fresh) arrivedAsked = false;
  if (!arrivedAsked) { arrivedAsked = true; fetch('/api/help/supported-now').then((r) => (r.ok ? r.json() : null)).then((j) => { arrivedList = j?.arrived || []; if (arrivedList.length) redraw(); }).catch(() => {}); }
  const x = arrivedList?.[0];
  if (!x) return null;
  const forget = () => fetch('/api/help/supported-now/forget', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.id }) }).catch(() => {});
  const notNow = () => { arrivedList = arrivedList.slice(1); redraw(); forget(); };
  const install = async () => {
    if (arrivedNote[x.id] === 'Installing…') return;   // one press at a time (31 Oct 2026)
    arrivedNote[x.id] = 'Installing…'; redraw();
    try {
      const r = await fetch('/api/library/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: x.entry }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || r.statusText);
      await forget();
      arrivedNote[x.id] = `Installed. ${j.note ? j.note.charAt(0).toUpperCase() + j.note.slice(1) : ''}`.trim();
    } catch (e) { arrivedNote[x.id] = `Not installed: ${e.message}`; }
    redraw();
  };
  const done = /^Installed/.test(arrivedNote[x.id] || '');
  return h('div', { class: 'banner info' }, icon('plug'),
    h('div', { class: 'grow' }, h('b', {}, `Your ${x.name} is supported now`),
      h('small', {}, arrivedNote[x.id] || `DeviceHub now has the driver you requested (${x.product}${x.status === 'untested' ? ', new: not yet tested on a real device' : ''}).`)),
    arrivedNote[x.id] === 'Installing…' ? null : h('div', { class: 'actions' }, done
      ? button('OK', () => { arrivedList = arrivedList.slice(1); redraw(); }, { kind: 'ghost small' })
      : [button('Install', install, { kind: 'primary small' }), button('Not now', notNow, { kind: 'ghost small' })]));
}

let setupInfo = null, setupAsked = false, setupHidden = false;
// Short since 22 Oct 2026 (Shawn: "I want the setup to all be on one page"): one line saying how many things need the
// person, and Open Setup (pages/setup.js has every row and button). Counted the Setup page's way (core/setup-list.js).
function setupCard(redraw) {
  if (isDemo() || setupHidden) return null;
  if (!setupAsked) {
    setupAsked = true;
    fetch('/api/setup').then((r) => (r.ok ? r.json() : null)).then((j) => { setupInfo = j; if (j?.show) redraw(); }).catch(() => {});
  }
  const s = setupInfo;
  if (!s?.show) return null;
  const n = countNeeds(deviceRows(s));
  if (!n) return null;   // all set: no card (22 Oct 2026, docs/handoff/setup-simpler.md)
  const dismiss = () => { setupHidden = true; redraw(); fetch('/api/setup/dismiss', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signature: s.signature }) }).catch(() => {}); };
  return h('div', { class: 'panel setup-card short' },
    h('div', { class: 'su-top' }, icon('plug', 'ic'), h('h2', {}, summaryLine(n)),
      h('span', { class: 'spacer' }),
      button('Open Setup', () => { location.hash = '#/setup'; }, { kind: 'primary small' }),
      button('Hide', dismiss, { kind: 'ghost small' })));
}

// The Overview as a desk map (16 Dec 2026, Shawn's pick "C · Desk map" from the design review): the monitors along the
// back, then the headset, keyboard and mouse where they sit, each with its figures beside it; any added device joins the
// front row. A click on a device opens its page (15 Dec 2026). The figures you glance for lead (fix 1), and a device
// that is off or asleep is grey and dimmed, never red (fix 3).
const SPOT_ORDER = (d) => { const k = String(d.adapter?.kind || d.id).toLowerCase(); return k.includes('headset') ? 0 : k.includes('keyboard') ? 1 : k.includes('mouse') ? 2 : 3; };
function stateOf(d, off) {
  if (off) return ['off', 'Off'];
  if (d.status === 'connected') return ['good', d.battery?.charging ? 'Charging' : 'Connected'];
  if (d.status === 'asleep') return ['off', 'Asleep: move to wake'];
  if (d.status === 'connecting') return ['off', 'Connecting'];
  if (d.status === 'error') return ['bad', d.error || 'Not working'];
  return ['off', d.id === 'headset' ? 'Not plugged in' : isRemote() ? 'Not plugged in' : 'Not connected'];
}
function bigBattery(d) {
  const p = d.battery?.percent;
  if (p == null) return h('div', { class: 'spot-bat none', 'aria-hidden': 'true' }, h('b', {}, '0%'), h('span', { class: 'spot-bar' }));
  const charging = d.battery?.charging || /cable/i.test(d.info?.Control || '');
  const tone = charging ? 'var(--good)' : p <= 10 ? 'var(--bad)' : p <= 20 ? 'var(--warn)' : 'var(--signal)';
  return h('div', { class: 'spot-bat', style: { '--bt': tone }, 'aria-label': `Battery ${p}%${charging ? ', charging' : ''}` },
    h('b', {}, `${p}%`), h('span', { class: 'spot-bar' }, h('i', { style: { width: `${Math.max(3, Math.min(100, p))}%` } })));
}
function spot(d, go, redraw) {
  const a = d.adapter;
  const ro = readouts(d, redraw);
  const off = d.status === 'connected' && d.id === 'headset' && !d.values.headsetOn;
  const muted = d.id === 'headset' && micOn(d) === false;
  const [tone, text] = stateOf(d, off);
  const away = tone === 'off';
  const el = h('div', { class: `spot ${d.status}${away ? ' away' : ''}${muted ? ' mic-muted' : ''}`, 'data-dev': d.id, 'data-shape': `${d.status}|${off}|${ro.length}|${d.battery?.percent != null}`,
    role: 'button', tabindex: 0, 'aria-label': `${a.title}, ${text}`, style: { '--cc': colorFor(d) }, onclick: () => go(d.id),
    onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) go(d.id); } },
    h('div', { class: 'spot-art' }, artOf(d)),
    h('div', { class: 'spot-info' },
      h('h3', { 'aria-level': '2' }, a.title),
      h('span', { class: `spot-state ${tone}` }, h('i'), text),
      bigBattery(d),
      ro.length ? h('div', { class: 'readouts' }, ...ro.map(([k, v]) => h('div', { class: 'readout' }, h('span', {}, k), v instanceof Node ? v : h('b', { title: String(v) }, v)))) : null,
      ['idle', 'missing', 'error'].includes(d.status) && !(isRemote() && d.status !== 'error') ? h('div', { class: 'spot-cta', onclick: (e) => e.stopPropagation() },
        button('Connect', () => connect(d.id, d.id !== 'headset'), { kind: 'small', ic: 'plug' })) : null));
  return el;
}

// The monitors along the back of the desk: their names and brightness from the last reading (GET /api/monitors, read
// only, at most once a minute while the Overview is open). Demo mode shows two pretend screens.
let screens = null, screensAt = 0;
const DEMO_SCREENS = [{ id: 'demo-a', name: 'Main screen', ddc: true, brightness: { value: 61, max: 100 } }, { id: 'demo-b', name: 'Second screen', ddc: true, brightness: { value: 35, max: 100 } }];
function monitorsRow(go, redraw) {
  if (isDemo()) screens = DEMO_SCREENS;
  else if (Date.now() - screensAt > 60000) {
    screensAt = Date.now();
    env.api('/api/monitors').then((x) => { const next = Array.isArray(x) ? x : []; if (JSON.stringify(next) !== JSON.stringify(screens)) { screens = next; if (onOverview()) redraw(); } }).catch(() => {});
  }
  const list = (screens || []).slice(0, 4);
  if (!list.length) return null;
  return h('div', { class: 'desk-screens', style: { '--n': list.length } }, ...list.map((m, i) => {
    const b = m.brightness ? Math.round((m.brightness.value / (m.brightness.max || 100)) * 100) : null;
    const line = m.away ? 'Off' : !m.ddc && !m.builtin ? 'No DDC/CI' : b != null ? `Brightness ${b}%` : '';
    return h('button', { class: `desk-screen${i ? '' : ' main'}${m.away ? ' away' : ''}`, onclick: () => go('monitors'), 'aria-label': `${m.name}${line ? `, ${line}` : ''}` },
      h('span', { class: 'screen-frame' }, h('i', { style: { opacity: b != null && !m.away ? 0.25 + (b / 100) * 0.75 : 0.15 } })),
      h('span', { class: 'screen-stand' }),
      h('b', {}, m.name), line ? h('small', {}, line) : null);
  }));
}

function desk(list, go, redraw) {
  const front = [...list].sort((x, y) => SPOT_ORDER(x) - SPOT_ORDER(y));
  return h('div', { class: 'panel desk', 'aria-label': 'Your desk' },
    monitorsRow(go, redraw),
    h('div', { class: `desk-front${front.length >= 4 ? ' crowded' : ''}${front.length >= 5 ? ' packed' : ''}` }, ...front.map((d) => spot(d, go, redraw))));
}

// A click on a tile opens its page (15 Dec 2026, Shawn: the in-place small view from 11 Nov is gone).

// Live spots: a device change updates its spot in place (numbers, battery, state, mute) without redrawing the page, so
// nothing flickers. A change of shape (connected -> asleep, a battery appearing) rebuilds just that spot. New activity
// only refreshes the latest line and the Activity list.
let ctx = null;
function patchBay(d) {
  const old = document.querySelector(`.page.ov .spot[data-dev="${d.id}"]`);
  if (!old || !ctx) return false;
  const fresh = spot(d, ctx.go, ctx.redraw);
  if (old.dataset.shape !== fresh.dataset.shape) { old.replaceWith(fresh); return true; }
  old.classList.toggle('mic-muted', fresh.classList.contains('mic-muted'));
  old.setAttribute('aria-label', fresh.getAttribute('aria-label'));
  for (const sel of ['.spot-state', '.spot-bat']) { const x = old.querySelector(sel), y = fresh.querySelector(sel); if (x && y && x.outerHTML !== y.outerHTML) x.replaceWith(y); }
  const ra = old.querySelectorAll('.readout'), rb = fresh.querySelectorAll('.readout');
  let changed = false;
  rb.forEach((b, i) => { const a = ra[i]; if (a && a.innerHTML !== b.innerHTML) { a.innerHTML = b.innerHTML; changed = true; } });
  // a shown setting changed: the device acknowledges with a short bounce
  if (changed) { old.classList.remove('ack'); void old.offsetWidth; old.classList.add('ack'); setTimeout(() => old.classList.remove('ack'), 450); }
  return true;
}
function patchFeed() {
  const latest = document.querySelector('.page.ov .desk-latest');
  if (latest) latest.replaceWith(latestLine());
  const old = document.querySelector('.page.ov .ov-activity .feed, .page.ov .ov-activity .feed-empty');
  if (!old) return !!latest;
  const top = old.scrollTop;
  const f = feed();
  old.replaceWith(f);
  f.scrollTop = top;
  return true;
}

// Activity: what actually changed. Connection chatter, internal light / recorder notes and raw internal names are
// left out; repeats are merged; failures always show.
const NOISE = [/ connected$/, /unplugged$/, /asleep/, /light catcher/i, /took over its lights/, /hidden while the headset/, /Wireless (sound|mic) back$/,
  /set to match/, /^Receiver light/, /^Closed (the Pulsar app|iCUE)/, /^[a-z]+:[a-z]+ →/i, /^Mic light catcher/];
const meaningful = (a) => a.kind === 'bad' || !NOISE.some((re) => re.test(a.text || ''));
const SHORT = { mouse: 'Mouse', headset: 'Headset', keyboard: 'Keyboard' };
let titles = {};
fetch('/api/games?titles=1').then((r) => (r.ok ? r.json() : {})).then((t) => { titles = t || {}; patchFeed(); }).catch(() => {});
const title = (exe) => titles[String(exe).toLowerCase()] || prettyExe(exe);
function plain(text) {
  let m;
  if ((m = /^Auto-switch: (.+?) started, applied "(.+?)" \(\d+ changed(?:, (\d+) failed)?\)$/.exec(text))) return `${title(m[1])} started · ${m[2]} profile${m[3] ? ` (${m[3]} failed)` : ''}`;
  if ((m = /^Auto-switch: game closed, applied "(.+?)" \(\d+ changed(?:, (\d+) failed)?\)$/.exec(text))) return `Game closed · ${m[1]} profile${m[2] ? ` (${m[2]} failed)` : ''}`;
  if ((m = /^Settings from (.+?) loaded \((.+)\)$/.exec(text))) return `Synced ${m[2]} settings from ${m[1]}`;
  if ((m = /^Profile "(.+?)": \d+ changed$/.exec(text))) return `${m[1]} profile applied`;
  // '#0 none' style effect numbers read as just the name
  return text.replace(/ \(confirmed\)$/, '').replace(/→ #\d+ (\w)/, (_, c) => `→ ${c.toUpperCase()}`);
}
const when = (d) => {
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return d >= today ? t : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${t}`;
};
function feedItems() {
  const items = [];
  for (let a of activity) {
    if (!meaningful(a)) continue;
    const prev = items[items.length - 1];
    a = { ...a, text: plain(a.text || '') };
    // "X profile applied" right under the auto-switch that applied it says the same thing
    if (prev && / profile applied$/.test(a.text) && prev.text.includes(` · ${a.text.replace(/ applied$/, '')}`)) continue;
    if (prev && prev.text === a.text && prev.device === a.device) { prev.n++; continue; }  // merge repeats
    items.push({ ...a, n: 1 });
    if (items.length >= 60) break;
  }
  return items;
}
// the newest change in one line along the bottom of the desk; a click opens the whole list under it
let showFeed = false;
function latestLine() {
  const a = feedItems()[0];
  const text = a ? `${a.device ? `${SHORT[a.device] || devices[a.device]?.adapter?.title || a.device}: ` : ''}${a.text}` : 'No changes yet';
  return h('button', { class: `desk-latest${a?.kind === 'bad' ? ' bad' : ''}`, 'aria-expanded': String(showFeed), title: 'Activity',
    onclick: () => { showFeed = !showFeed; ctx?.redraw(); } },
    h('span', { class: 'grow' }, a ? h('time', {}, when(a.at)) : null, h('span', {}, text)), h('span', { class: 'desk-latest-more' }, showFeed ? 'Hide activity' : 'All activity'));
}
function feed() {
  const items = feedItems();
  if (!items.length) return h('div', { class: 'feed-empty' }, 'No changes yet.');
  return h('div', { class: 'feed' }, ...items.map((a) => h('div', { class: `feed-item ${a.kind}` },
    h('time', {}, when(a.at)),
    // the device it was about; DeviceHub's own lines say nothing here (16 Dec 2026, fix 7: "DeviceHub" started every line)
    a.device ? h('span', { class: 'feed-dev', style: { '--cc': colorFor(a.device) } }, SHORT[a.device] || devices[a.device]?.adapter?.title || a.device) : h('span', { class: 'feed-dev' }),
    h('span', {}, a.text, a.n > 1 ? h('span', { class: 'faint' }, ` ×${a.n}`) : null))));
}

// The PC's readings under the desk (16 Dec 2026, Shawn: "dont show the profiles here but more informational values"):
// the graphics card's temperature, load, power and memory and the processor's load, clock and temperature, read every
// 5 s while the Overview shows (core/visible-timer.js: nothing while the window is hidden) and stopped when it is left.
// The figures change in place; the page redraws only when a reading appears or goes. A click opens the PC page.
const onOverview = () => location.hash === '#/overview' || location.hash === '' || location.hash === '#/';
const DEMO_VITALS = () => ({ gpu: { tempC: 60 + Math.round(Math.random() * 4), loadPct: 68 + Math.round(Math.random() * 8), powerW: 142, powerLimitW: 200, memUsedMB: 6100, memTotalMB: 12282 },
  cpu: { tempC: 52, loadPct: 14 + Math.round(Math.random() * 6), clockMHz: 4310 } });
let vitals = null, vitalsStop = null, vitalsKeys = '';
const VITALS = [
  ['gpuTemp', 'GPU temp', (v) => v.gpu?.tempC != null ? `${Math.round(v.gpu.tempC)} °C` : null],
  ['gpuLoad', 'GPU load', (v) => v.gpu?.loadPct != null ? `${Math.round(v.gpu.loadPct)}%` : null],
  ['gpuPower', 'GPU power', (v) => v.gpu?.powerW != null ? `${Math.round(v.gpu.powerW)} W` : null],
  ['vram', 'GPU memory', (v) => v.gpu?.memUsedMB != null && v.gpu?.memTotalMB ? `${(v.gpu.memUsedMB / 1024).toFixed(1)} / ${Math.round(v.gpu.memTotalMB / 1024)} GB` : null],
  ['cpuTemp', 'CPU temp', (v) => v.cpu?.tempC != null ? `${Math.round(v.cpu.tempC)} °C` : null],
  ['cpuLoad', 'CPU load', (v) => v.cpu?.loadPct != null ? `${Math.round(v.cpu.loadPct)}%` : null],
  ['cpuClock', 'CPU clock', (v) => v.cpu?.clockMHz ? `${(v.cpu.clockMHz / 1000).toFixed(2)} GHz` : null],
];
const shownVitals = () => (vitals ? VITALS.filter(([, , f]) => f(vitals) != null) : []);
async function readVitals(redraw) {
  if (!onOverview()) { vitalsStop?.(); vitalsStop = null; return; }
  if (isDemo()) vitals = DEMO_VITALS();
  else {
    const [g, t] = await Promise.all([env.api('/api/gpu').catch(() => null), env.api('/api/temps').catch(() => null)]);
    if (!onOverview()) return;   // left while it read
    vitals = { gpu: g?.gpus?.[0]?.idle ? null : g?.gpus?.[0] || null, cpu: t?.cpu || null };
  }
  const keys = shownVitals().map(([k]) => k).join();
  if (keys !== vitalsKeys) { vitalsKeys = keys; return redraw(); }
  for (const [k, , f] of VITALS) { const el = document.querySelector(`.page.ov .vital[data-k="${k}"] b`); if (el) el.textContent = f(vitals); }
}
function vitalsRow(go, redraw) {
  if (!vitalsStop) { vitalsStop = everyVisible(() => readVitals(redraw), 5000); setTimeout(() => readVitals(redraw)); }
  const list = shownVitals();
  if (!list.length) return null;
  return h('div', { class: 'desk-vitals', role: 'group', 'aria-label': 'PC readings' },
    ...list.map(([k, label, f]) => h('button', { class: 'vital', dataset: { k }, title: 'PC page', onclick: () => go('fans') }, h('b', {}, f(vitals)), h('span', {}, label))));
}
// Gaming mode and instant replay recording (3 Nov 2026), read at most every 10 s while the Overview shows (the page
// redraws itself only when one changes): gaming mode is the Gaming mode button (16 Dec 2026), recording a chip that
// opens the PC page and a Save replay button
let pcNow = { gaming: false, recording: null }, pcAt = 0, pcTimer = null;
function pcChips(go, redraw) {
  // the Overview redraws on device changes only: a look of its own every 10 s while it shows (and the window is seen)
  if (!pcTimer && !isDemo()) pcTimer = setInterval(() => { if (!onOverview()) { clearInterval(pcTimer); pcTimer = null; return; } if (!document.hidden) pcChips(go, redraw); }, 10000);
  if (!isDemo() && Date.now() - pcAt > 9000) {
    pcAt = Date.now();
    Promise.all([env.api('/api/gaming-mode').catch(() => null), env.api('/api/replay').catch(() => null)]).then(([g, r]) => {
      const now = { gaming: !!g?.on, recording: r?.phase === 'recording' ? r.game || 'a game' : null };
      if (JSON.stringify(now) !== JSON.stringify(pcNow)) { pcNow = now; if (onOverview()) redraw(); }
    });
  }
  return [pcNow.recording ? h('button', { class: 'pill good', title: 'Instant replay is recording (PC page)', onclick: () => go('fans') }, `Recording ${pcNow.recording}`) : null];
}

// Batteries Windows already knows (22 Oct 2026, Shawn: "work with ANY headset, mouse, keyboard"): any connected Bluetooth
// headset, earbuds, controller or mouse with its level, read-only from Windows (GET /api/bluetooth, at most once a
// minute here). Shown only when there is one; a level Windows kept from before the device disconnected is left out.
let bt = null, btAt = 0;
const DEMO_BT = [{ name: 'Xbox Wireless Controller', connected: true, battery: 80 }, { name: 'AirPods Pro', connected: true, battery: 45 }];
function batteries(redraw) {
  if (isDemo()) bt = DEMO_BT;
  else if (Date.now() - btAt > 60000) { btAt = Date.now(); env.api('/api/bluetooth').then((x) => { bt = Array.isArray(x) ? x : []; redraw(); }).catch(() => {}); }
  const shownWithBat = shownDevices().filter((d) => d.battery?.percent != null).map((d) => String(d.adapter?.title || '').toLowerCase());
  const list = (bt || []).filter((d) => d.connected && d.battery != null && !shownWithBat.some((t) => t && String(d.name || '').toLowerCase().includes(t)));
  if (!list.length) return null;
  return h('div', { class: 'ov-batteries', 'aria-label': 'Bluetooth batteries' },
    h('span', { class: 'ov-bat-label' }, 'Batteries'),
    ...list.map((d) => h('span', { class: `ov-bat${d.battery <= 10 ? ' bad' : d.battery <= 20 ? ' warn' : ''}`, style: { '--pct': Math.max(0, Math.min(100, d.battery)) } },
      h('i', { style: { '--lvl': `${Math.max(4, Math.min(100, d.battery))}%` } }), h('span', {}, d.name), h('b', {}, `${d.battery}%`))));
}

// Quick buttons under the desk (16 Dec 2026, Shawn: "needs more buttons here"): the PC's own switches, the same routes
// as the PC and Monitors pages and Search. A plain success shows on the button itself, never in a pop-up; a failure says
// what failed.
const busy = (b, on) => { b.disabled = on; b.classList.toggle('pending', on); };
const MUTE = 'mute:recording';
// the mic button's state: '' (no button), 'on' or 'muted'; a headset change that alters it redraws the page (keepAlive)
const micButton = () => { const hs = devices.headset; return hs?.status === 'connected' && hs.values?.[MUTE] != null ? (hs.values[MUTE] ? 'muted' : 'on') : ''; };
let micShown = '';
function quickButtons(go, redraw) {
  const muteKey = MUTE, mic = micShown = micButton();
  const canMute = !!mic, muted = mic === 'muted';
  const toggle = (label, on, ic, onclick, title) => h('button', { class: `quick${on ? ' on' : ''}`, 'aria-pressed': String(!!on), title, onclick }, icon(ic), h('span', {}, label));
  const act = (label, ic, onclick, title) => h('button', { class: 'quick', title, onclick }, icon(ic), h('span', {}, label));
  return h('div', { class: 'desk-quick', role: 'group', 'aria-label': 'Quick buttons' },
    toggle('Gaming mode', pcNow.gaming, 'bolt', async (e) => {
      const b = e.currentTarget, want = !pcNow.gaming;
      if (isDemo()) { pcNow = { ...pcNow, gaming: want }; return redraw(); }
      busy(b, true);
      try { const r = await env.api('/api/gaming-mode', { on: want }); if (r?.ok === false) throw new Error(r.why || 'not done'); pcNow = { ...pcNow, gaming: r?.on ?? want }; pcAt = Date.now(); }
      catch (x) { toast(`Gaming mode not turned ${want ? 'on' : 'off'}`, 'bad', { detail: x.message }); }
      finally { busy(b, false); redraw(); }
    }, 'Best performance, no sleep, Wi-Fi scans paused. Turning it off restores your settings.'),
    canMute ? toggle(muted ? 'Mic muted' : 'Mute mic', muted, 'mic', () => write('headset', muteKey, !muted, { label: 'Mic (Windows)', display: muted ? 'on' : 'muted' }).catch(() => {}), 'Mute or unmute the microphone in Windows') : null,
    (screens || []).length ? act('Sleep', 'sleep', async (e) => {
      if (isDemo()) return;
      const b = e.currentTarget; busy(b, true);
      try { await env.api('/api/monitors/sleep', {}); closeAfterScreensOff(); } catch (x) { toast('Sleep failed', 'bad', { detail: x.message }); }
      finally { busy(b, false); }
    }, 'Put monitors to sleep') : null,
    pcNow.recording ? act('Save replay', 'play', async (e) => {
      const b = e.currentTarget, text = b.querySelector('span'); busy(b, true);
      try { const r = await env.api('/api/replay/save', {}); if (r?.ok === false) throw new Error(r.why || 'not saved'); text.textContent = 'Saved'; setTimeout(() => { text.textContent = 'Save replay'; }, 2500); }
      catch (x) { toast('Replay not saved', 'bad', { detail: x.message }); } finally { busy(b, false); }
    }, `Saves the last part of ${pcNow.recording}`) : null,
    act('Lighting', 'lighting', () => go('lighting'), 'Lighting page'),
    act('Monitors', 'monitor', () => go('monitors'), 'Monitors page'));
}

export default {
  id: 'overview', title: 'Overview', icon: 'overview',
  // handled in place (see patchBay): no page redraw for a device or activity change
  keepAlive(id) {
    if (id === 'activity') return patchFeed();
    if (id === 'headset' && micButton() !== micShown) return false;   // the Mute mic button changes: redraw
    return devices[id] ? patchBay(devices[id]) : false;
  },
  render({ go, fresh, redraw }) {
    ctx = { go, redraw };
    loadBatteryEstimates(redraw);
    if (fresh) showFeed = false;
    // only the devices this PC has (core/devices.js shownDevices); all three until one has been seen
    const list = shownDevices();
    return h('div', { class: `ov desk-map${showFeed ? ' with-feed' : ''}` },
      // the page's name for screen readers; the desk is the page's heading on screen (11 Nov 2026 audit: no h1)
      h('h1', { class: 'sr-only' }, 'Overview'),

      isDemo() ? h('div', { class: 'banner info' }, icon('shield'), h('div', { class: 'grow' }, h('b', {}, 'Demo mode'),
        h('small', {}, 'Sample devices. Nothing is changed.'))) : null,
      oneDriveBanner(redraw, fresh),
      supportedNow(redraw, fresh),
      setupCard(redraw),
      noDevicesYet() ? firstRun(go, redraw) : desk(list, go, redraw),
      noDevicesYet() ? null : vitalsRow(go, redraw),
      h('div', { class: 'desk-strip' },
        quickButtons(go, redraw),
        gameModeLine() ? h('span', { class: 'pill accent' }, gameModeLine()) : null,
        ...pcChips(go, redraw),
        h('span', { class: 'spacer' }),
        batteries(redraw)),
      latestLine(),
      showFeed ? Object.assign(card([h('h2', {}, 'Activity')], feed()), { className: 'panel ov-activity' }) : null);
  },
};
