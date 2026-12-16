// Lighting: one color for every device with RGB, drawn as the desk (16 Dec 2026 redesign).
import { h } from '../ui/dom.js';
import { card, slider, button, isOff, OFF } from '../ui/controls.js';
import { devices, write, writeBatch, log, stillLooking, shownDevices } from '../core/devices.js';
import { topbar } from './common.js';
import { setGlow, getGlow } from '../core/theme.js';
import { toast } from '../ui/overlay.js';
import { SWATCHES } from '../core/color.js';
import { pcLightsCard, pcSetupCard, applyPcTicked, pcPick, pcSections, pcRunning, pcTicked, pcTickSection, tickSwitch } from './pc-lights.js';
import { colorPicker } from '../ui/color-picker.js';
import { kbColorKeys } from '../core/kb-lights.js';
import { hexToRgb, rgbToHex } from '../core/color.js';

// off: the Off button was picked (every ticked light goes dark on Apply to ticked); any colour picked clears it
const ui = { hex: getGlow() || '#ff6a1a', brightness: 80, off: false, include: { keyboard: true, headset: true } };

// the chosen color on everything that shows it, in place (no redraw: 26 Oct 2026, Shawn: "when I change one it scrolls
// back to the top")
function preview(hex) {
  document.querySelectorAll('.lighting-preview').forEach((el) => el.style.setProperty('--pick', hex));
  if (!ui.off) document.documentElement.style.setProperty('--glow-a', hex);
  applyLabel();
}
let applyBtn = null;
const applyLabel = () => { const t = applyBtn?.querySelector('span'); if (t) t.textContent = ui.off ? 'Turn off' : 'Apply'; };

export async function applyColor(hex, brightness = ui.brightness) {
  ui.hex = hex; ui.brightness = brightness;
  await applyAll();
}

async function applyAll() {
  // Off: black everywhere (the keyboard: brightness 0, so its colour and effect stay for when it is turned back on)
  const [r, g, b] = ui.off ? [0, 0, 0] : hexToRgb(ui.hex);
  const k = ui.off ? 0 : ui.brightness / 100;
  const done = [], failed = [];
  const t = toast(ui.off ? 'Turning the lights off' : `Applying ${ui.hex.toUpperCase()}`, 'busy', { ms: 0 });
  for (const id of ['keyboard', 'headset']) {
    const d = devices[id];
    if (!ui.include[id] || !d || d.status !== 'connected' || !d.adapter.hasLighting?.()) continue;
    try {
      if (id === 'keyboard') {
        let last = 1; try { last = Number(localStorage.getItem('kb-last-effect')) || 1; } catch {}
        const keys = kbColorKeys({ adapter: d.adapter, values: d.values, rgb: [r, g, b], brightness: ui.brightness, off: ui.off, last });
        const res = await writeBatch(id, keys.map(([key, val]) => ({ key, value: val, label: `Lighting ${key}`, display: val })), 'before lighting');
        if (res.failed) throw new Error(`${res.failed} value(s) not set`);
      } else {
        await write(id, 'led', rgbToHex(r * k, g * k, b * k), { label: 'LED color', display: ui.off ? 'off' : ui.hex, silent: true });
      }
      done.push(d.adapter.title);
    } catch (e) { failed.push(d.adapter.title); log(`lighting failed: ${e.message}`, 'bad', id); }
  }
  // added devices with one color (my-devices and library drivers), each through its own read-back write
  for (const { d, s } of addedColors()) {
    if (ui.include[d.id] === false || d.status !== 'connected' || s.readOnly) continue;
    // a color with zones (logo, wheel, strip): every zone the same color, in one write
    const hex = rgbToHex(r * k, g * k, b * k);
    const value = s.zones ? Object.fromEntries(s.zones.map((z) => [z.value, hex])) : hex;
    try { await write(d.id, s.key, value, { label: s.label, display: ui.off ? 'off' : ui.hex, silent: true }); done.push(d.adapter.title); }
    catch (e) { failed.push(d.adapter.title); log(`lighting failed: ${e.message}`, 'bad', d.id); }
  }
  // the PC's own lights (board, fans, RAM, graphics card) through OpenRGB, when it runs
  try { const pc = await applyPcTicked(rgbToHex(r * k, g * k, b * k)); if (pc) done.push(pc); } catch (e) { failed.push('PC lights'); log(`PC lights failed: ${e.message}`, 'bad'); }
  if (!ui.off) setGlow(ui.hex);
  // a plain success shows on the desk and the rows (no success pop-up); a failure or nothing to light is said
  const res = applyResult(done, failed, ui.off);
  if (res[1] === 'good') { t.close(); paintDesk(); } else t.update(...res);
}

// what Apply to all says (9 Nov 2026: when every write failed it said "No lit devices. Connect a device first." about
// devices that were connected; a failure is named, and a partial one says what did and did not change)
export function applyResult(done, failed, off = false) {
  const set = done.length ? `${off ? 'Lights off on' : 'Lighting set on'} ${done.join(' + ')}` : null;
  if (failed.length) return [set ? `${set}; not on ${failed.join(' + ')}` : `Not set on ${failed.join(' + ')}`, 'bad', 'See Activity for why.'];
  return set ? [set, 'good', undefined] : ['No lit devices', 'bad', 'Connect a device first.'];
}

// the devices this PC has, beyond the built-in three, that take a color (23 Oct 2026, a friend's PC listed Shawn's
// own three devices whatever it had); one with zones too, all set to the picked color (1 Nov 2026; one color first)
function addedColors() {
  return shownDevices().filter((d) => !['mouse', 'keyboard', 'headset'].includes(d.id))
    .map((d) => { const c = (d.adapter.settings || []).filter((x) => x.type === 'color' && (!x.zones || x.zones.length)); return { d, s: c.find((x) => !x.zones) || c[0] }; }).filter((x) => x.s);
}

// ---- The desk (16 Dec 2026, Shawn's pick: Lighting as a desk map). The PC, the keyboard, the headset and any added
// device with lights, drawn flat from above as plain outlines; a part that is lit takes its light's colour and a soft glow,
// one that is off or has no lights stays grey. A click on a part ticks or unticks it for Apply to ticked (it writes
// nothing). Repainted in place when a colour or a tick changes (paintDesk), never the whole page.
const NS = 'http://www.w3.org/2000/svg';
const svg = (vb, inner) => { const el = document.createElementNS(NS, 'svg'); el.setAttribute('viewBox', vb); el.setAttribute('aria-hidden', 'true'); el.innerHTML = inner; return el; };
const DRAW = {
  case: '<rect class="ld-shell" x="6" y="6" width="188" height="268" rx="12"/><path class="ld-shell" d="M24 250h40"/>'
    + '<g class="ld-part" data-sec="fans"><circle cx="150" cy="62" r="28"/><circle cx="150" cy="62" r="6"/><circle cx="150" cy="134" r="28"/><circle cx="150" cy="134" r="6"/></g>'
    + '<g class="ld-part" data-sec="ram"><rect x="30" y="30" width="7" height="56" rx="2"/><rect x="44" y="30" width="7" height="56" rx="2"/><rect x="58" y="30" width="7" height="56" rx="2"/><rect x="72" y="30" width="7" height="56" rx="2"/></g>'
    + '<g class="ld-part" data-sec="board"><rect x="28" y="104" width="64" height="20" rx="4"/><path d="M28 140h80"/></g>'
    + '<g class="ld-part" data-sec="gpu"><rect x="24" y="170" width="132" height="34" rx="6"/><circle cx="62" cy="187" r="10"/><circle cx="118" cy="187" r="10"/></g>'
    + '<g class="ld-part" data-sec="other"><path d="M24 226h152"/></g>',
  keyboard: '<g class="ld-part"><rect x="4" y="4" width="292" height="102" rx="12"/><path d="M22 28h230M22 48h252M22 68h252M22 88h60M92 88h118M222 88h52"/><circle cx="276" cy="27" r="9"/></g>',
  headset: '<g class="ld-part"><path d="M24 88V68a46 46 0 0 1 92 0v20"/><rect x="10" y="82" width="28" height="52" rx="12"/><rect x="102" y="82" width="28" height="52" rx="12"/><path d="M24 132c0 12 14 16 30 14"/></g>',
  mouse: '<g class="ld-part"><path d="M50 6C24 6 12 30 12 66v40c0 34 16 58 38 58s38-24 38-58V66C88 30 76 6 50 6z"/><path d="M50 6v54M12 64h76"/></g>',
  added: '<g class="ld-part"><rect x="8" y="8" width="84" height="64" rx="16"/><circle cx="50" cy="40" r="12"/></g>',
};
const VB = { case: '0 0 200 280', keyboard: '0 0 300 110', headset: '0 0 140 150', mouse: '0 0 100 170', added: '0 0 100 80' };
const SEC_NAMES = { fans: 'Fans', ram: 'RAM', board: 'Board', gpu: 'Graphics card', other: 'Other' };

// the colour a device's lights show now, or null when off or unknown
function deviceColor(d) {
  const v = d?.values || {};
  if (d?.status !== 'connected') return null;
  if (d.id === 'keyboard') {
    if (v.hue == null || !v.brightness || v.effect === 0) return null;
    return `hsl(${Math.round((v.hue / 255) * 360)} ${Math.round(((v.saturation ?? 255) / 255) * 100)}% 55%)`;
  }
  if (d.id === 'headset') return typeof v.led === 'string' && !isOff(v.led) ? v.led : null;
  const s = addedColors().find((x) => x.d.id === d.id)?.s;
  const c = s ? v[s.key] : null;
  const hex = typeof c === 'string' ? c : c && typeof c === 'object' ? Object.values(c)[0] : null;
  return typeof hex === 'string' && !isOff(hex) ? hex : null;
}
// which devices take a colour here (connected, with lights), and whether each is ticked
const lit = (d) => {
  if (d?.status !== 'connected') return false;
  if (['keyboard', 'headset'].includes(d.id)) return !!d.adapter.hasLighting?.();
  const s = addedColors().find((x) => x.d.id === d.id)?.s;
  return !!s && !s.readOnly;
};
const devTicked = (id) => (['keyboard', 'headset'].includes(id) ? !!ui.include[id] : ui.include[id] !== false);

let deskEl = null;
function spot(kind, title, state, { color, ticked, onClick, extra, cls = '' } = {}) {
  const art = svg(VB[kind], DRAW[kind]);
  const on = !!color;
  const el = h(onClick ? 'button' : 'div', { class: `ld-spot ld-${kind}${cls}${on ? ' lit' : ''}${ticked === false ? ' unticked' : ''}`, style: { '--lc': color || 'transparent' },
    ...(onClick ? { type: 'button', 'aria-pressed': String(!!ticked), 'aria-label': `${title}: ${state}. ${ticked ? 'Ticked' : 'Not ticked'} for Apply.`, onclick: onClick } : {}) },
    h('div', { class: 'ld-art' }, art),
    h('div', { class: 'ld-label' }, h('b', {}, title), h('small', {}, on ? h('i', { class: 'ld-dot' }) : null, state)),
    extra || null);
  return el;
}
function deskCard() {
  const shown = new Set(shownDevices().map((d) => d.id));
  const dev = (id) => {
    const d = devices[id];
    if (!shown.has(id)) return null;
    const ok = lit(d), color = ok ? deviceColor(d) : null;
    const state = !ok ? (d.status === 'connected' ? 'No lights' : 'Not connected') : color ? 'On' : 'Off';
    return spot(id, d.adapter.title, state, { color, ticked: ok ? devTicked(id) : undefined, onClick: ok ? () => { ui.include[id] = !devTicked(id); refreshTargets(); } : null });
  };
  // the PC: its case always (every PC has one); each part that has lights is coloured, the parts it lacks stay faint
  const secs = pcSections();
  const pcState = !pcRunning() ? 'Lights not found yet' : !secs.length ? 'No lights found' : secs.some((x) => x.color && !isOff(x.color)) ? 'On' : 'Off';
  const caseEl = h('div', { class: 'ld-spot ld-case' }, h('div', { class: 'ld-art' }, svg(VB.case, DRAW.case)),
    h('div', { class: 'ld-label' }, h('b', {}, 'PC'), h('small', {}, pcState)));
  // the case's parts: coloured by their section, faint when this PC has no such lights
  for (const g of caseEl.querySelectorAll('.ld-part')) {
    const x = secs.find((y) => y.id === g.dataset.sec);
    const c = x?.color && !isOff(x.color) ? x.color : null;
    g.classList.toggle('none', !x); g.classList.toggle('lit', !!c); g.classList.toggle('unticked', !!x && !pcTicked(`all:${x.id}`));
    if (c) g.style.setProperty('--lc', c);
    if (x) { g.style.cursor = 'pointer'; g.addEventListener('click', () => pcTickSection(x.id)); }
  }
  const added = addedColors().map(({ d }) => {
    const ok = lit(d), color = ok ? deviceColor(d) : null;
    return spot('added', d.adapter.title, !ok ? (d.status === 'connected' ? 'Turn on settings first' : 'Not connected') : color ? 'On' : 'Off',
      { color, ticked: ok ? devTicked(d.id) : undefined, onClick: ok ? () => { ui.include[d.id] = !devTicked(d.id); refreshTargets(); } : null });
  });
  const el = h('section', { class: 'panel ld-desk', 'aria-label': 'Your desk' },
    caseEl,
    h('div', { class: 'ld-desk-top' }, dev('headset'), ...added),
    h('div', { class: 'ld-desk-bottom' }, dev('keyboard'), dev('mouse')));
  return el;
}
function paintDesk() {
  if (!deskEl?.isConnected) return;
  const next = deskCard();
  deskEl.replaceWith(next); deskEl = next;
}

// ---- The Lights list: every light as a row with its colour now and a tick, then the PC's own lights (pc-lights.js).
// A device change redraws only the device rows (keepAlive), never the whole page.
function stateCell(color, off) {
  return h('div', { class: 'pcl-state' }, color ? h('span', { class: 'swatch pcl-current', role: 'img', 'aria-label': 'On', style: { '--s': color } }) : h('span', { class: 'pcl-now-off faint' }, off ? 'Off' : ''));
}
function targetRows() {
  const shown = new Set(shownDevices().map((d) => d.id));
  const has = (id) => shown.has(id);
  const row = (d, note, ok, why) => h('div', { class: `lrow${ok ? '' : ' empty'}`, dataset: { dev: d.id } },
    h('div', { class: 'pcl-name' }, h('b', {}, d.adapter.title), h('small', {}, ok ? note : why)),
    ok ? stateCell(deviceColor(d), true) : null,
    ok ? tickSwitch(() => devTicked(d.id), `Apply to ${d.adapter.title}`, (on) => { ui.include[d.id] = on; paintDesk(); }) : null);
  const looking = (d) => d.status !== 'connected' && stillLooking();
  const why = (d) => (d.status === 'connected' ? 'No lighting' : looking(d) ? 'Looking…' : 'Not connected');
  return h('div', { class: 'pcl light-targets' },
    has('keyboard') ? row(devices.keyboard, 'Keyboard · colour and brightness', lit(devices.keyboard), why(devices.keyboard)) : null,
    has('headset') ? row(devices.headset, 'Headset · logo colour', lit(devices.headset), why(devices.headset)) : null,
    ...addedColors().map(({ d, s }) => row(d, s.zones ? `${s.label}, ${s.zones.length} zones` : s.label, lit(d), d.status !== 'connected' ? 'Not connected' : `${s.label}: turn on settings first`)));
  // the mouse has no settable lights: the desk says so, the list leaves it out
}
let targetsEl = null;
function refreshTargets() {
  if (!targetsEl?.isConnected) return;
  const next = targetRows();
  targetsEl.replaceWith(next); targetsEl = next;
  paintDesk();
}

export default {
  id: 'lighting', title: 'Lighting', icon: 'lighting', accent: 'var(--signal)',
  // every device this PC has, added ones too (1 Nov 2026, a new-setup audit: a library mouse that connected while this
  // page was open stayed Not connected until the page was opened again)
  get watches() { return ['keyboard', 'headset', ...shownDevices().map((x) => x.id)]; },
  // a device reading or a connect redraws only the device rows and the desk: the picker and the PC lights stay
  keepAlive() { if (!targetsEl?.isConnected) return false; refreshTargets(); return true; },
  render() {
    const picker = colorPicker({
      hex: ui.hex, off: ui.off, swatches: SWATCHES,
      onInput: (hex) => { ui.hex = hex; ui.off = false; preview(hex); pcPick(hex); },
      onDone: (hex) => { ui.hex = hex; ui.off = false; pcPick(hex, true); },
      onOff: () => { ui.off = !ui.off; picker.setOff(ui.off); preview(ui.off ? OFF : ui.hex); pcPick(ui.off ? OFF : ui.hex); },
    });
    queueMicrotask(() => preview(ui.off ? OFF : ui.hex));
    targetsEl = targetRows();
    applyBtn = button(ui.off ? 'Turn off' : 'Apply', applyAll, { kind: 'primary small', ic: 'lighting' });
    const pcRows = pcLightsCard({ pick: () => (ui.off ? OFF : ui.hex), onState: refreshTargets, paint: paintDesk });
    deskEl = deskCard();
    // the desk and the colour side by side, every light as a row below: one page scroll, no scroll areas inside
    return h('div', { class: 'lighting-page desk-lights' },
      topbar('Lighting'),
      h('div', { class: 'ld-grid' },
        h('div', { class: 'ld-main' },
          deskEl,
          card([h('h2', {}, 'Lights'), h('span', { class: 'spacer' }), applyBtn], h('div', { class: 'ld-rows' }, targetsEl, pcRows))),
        h('div', { class: 'ld-side' },
          card([h('h2', {}, 'Color')], picker.el,
            h('div', { class: 'picker-row' }, h('span', { class: 'muted' }, 'Brightness'),
              slider({ value: ui.brightness, min: 5, max: 100, unit: '%', label: 'Brightness', onCommit: async (x) => { ui.brightness = x; } }))),
          pcSetupCard())));
  },
};
