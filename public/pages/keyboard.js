// Keyboard page: visual keymap editor for all layers, the knob, macros and lighting.
import { P75, grid } from '../devices/via-layout.js';
import { h, icon } from '../ui/dom.js';
import { card, row, slider, stepper, button, toggle } from '../ui/controls.js';
import { dropdown } from '../ui/dropdown.js';
import { devices, write, writeBatch, isDemo, prepare } from '../core/devices.js';
import { topbar, connectState, deviceActions, vendorNote, kv, statusPill, isAway, awayBanner, undoButton, checkAnswer, devSummary } from './common.js';
import { modal } from '../ui/overlay.js';
import { keyName, shortName, isSpecialKey, isDangerous, pickerGroups, hex, CODE_TO_HID, EFFECTS } from '../devices/keycodes.js';
import { hsv255ToHex, rgbToHsv255 } from '../devices/keyboard-adapter.js';
import { toast } from '../ui/overlay.js';
import { loadPc, pcLoaded, otherDevices } from './pc-lights.js';
import { isViaKeyboard } from '../core/brands.js';

// The keyboard's layout (devices/via-layout.js): the P75's built in, any other VIA keyboard's from its VIA definition,
// sent with the keyboard's session. [row][col] -> [x, y, width, kind] in key units; null = no key.
const layoutOf = () => d()?.adapter?.session?.layout || P75;
let gridCache = { of: null, g: null };
const LAYOUT_NOW = () => { const l = layoutOf(); if (gridCache.of !== l) gridCache = { of: l, g: grid(l) }; return gridCache.g; };
const LAYER_NAMES = ['Base', 'Fn', 'Layer 2', 'Layer 3', 'Layer 4'];

const ui = { layer: 0, target: null, query: '', tester: false, undo: [], tested: new Set() };
const d = () => devices.keyboard;

function currentCode(s) {
  const t = ui.target;
  if (!t) return null;
  if (t.type === 'key') return s.keymap[ui.layer][t.r][t.c];
  if (t.type === 'enc') return s.encoders?.[ui.layer]?.[t.cw ? 1 : 0];
  return null;
}

async function assign(code) {
  const s = d().adapter.session;
  const t = ui.target;
  if (!t) return;
  if (isDangerous(code)) { toast('Reset keys are blocked', 'bad'); return; }
  const from = currentCode(s);
  if (from === code) return;
  const key = t.type === 'key' ? `key:${ui.layer}:${t.r}:${t.c}` : `enc:${ui.layer}:0:${t.cw ? 1 : 0}`;
  const where = t.type === 'key' ? `${LAYER_NAMES[ui.layer]} key "${shortName(s.keymap[0][t.r][t.c])}"` : `${LAYER_NAMES[ui.layer]} knob ${t.cw ? 'right' : 'left'}`;
  try {
    await write('keyboard', key, code, { label: where, display: keyName(code) });
    ui.undo.push({ key, layer: ui.layer, target: t, from, to: code, where });
  } catch {}
}

async function undoLast() {
  const u = ui.undo.pop();
  if (!u) return;
  try { await write('keyboard', u.key, u.from, { label: `Undo ${u.where}`, display: keyName(u.from), noUndo: true }); } catch { ui.undo.push(u); }
}

function keyboardView(s) {
  const layer = s.keymap[ui.layer];
  const v = d().values;
  // The drawn board glows in the keyboard's real color (and dims with its brightness).
  const glow = v.hue != null ? hsv255ToHex(v.hue, v.saturation ?? 255, Math.max(90, v.brightness ?? 255)) : null;
  const kbEl = h('div', { class: 'kb', style: glow ? { '--glowc': glow } : null });
  const lay = layoutOf();
  const inner = h('div', { class: 'kb-inner', style: { width: `calc(var(--u) * ${lay.width})`, height: `calc(var(--u) * ${lay.height})` } });
  LAYOUT_NOW().forEach((rowL, r) => rowL.forEach((pos, c) => {
    if (!pos) return;
    const [x, y, w, kind] = pos;
    const code = layer[r][c];
    const phys = s.keymap[0][r][c];
    const changed = s.original && s.original[ui.layer][r][c] !== code;
    const sel = ui.target?.type === 'key' && ui.target.r === r && ui.target.c === c;
    const cls = ['key', kind === 'knob' ? 'knob' : '', code === 1 ? 'trans' : '', isSpecialKey(code) ? 'special' : '', changed ? 'changed' : '', sel ? 'sel' : '', ui.tester && ui.tested.has(String(phys)) ? 'tested' : ''].join(' ');
    inner.append(h('button', {
      class: cls, dataset: { r, c, phys },
      style: { left: `calc(var(--u) * ${x})`, top: `calc(var(--u) * ${y})`, width: `calc(var(--u) * ${w})`, height: 'var(--u)' },
      title: `${keyName(code)}${ui.layer ? `\nBase key: ${keyName(phys)}` : ''}`,
      onclick: () => { ui.target = sel ? null : { type: 'key', r, c }; rerender(); },
    }, h('span', { class: 'cap' }, h('span', { class: `lbl${kind !== 'knob' && shortName(code).length >= 4 ? ' long' : ''}` }, kind === 'knob' ? icon('knob') : shortName(code)), ui.layer && kind !== 'knob' ? h('span', { class: 'phys' }, shortName(phys)) : null)));
  }));
  kbEl.append(inner);
  return h('div', { class: 'kb-wrap' }, kbEl);
}

function picker(s) {
  const t = ui.target;
  if (!t) {
    return h('div', { class: 'picker' }, h('div', { class: 'picker-cur' }, h('div', { class: 'bigcap' }, '?'), h('div', { class: 'meta' }, h('b', {}, 'Pick a key'), 'Click a key to change it.')),
      ui.undo.length ? button(`Undo: ${ui.undo.at(-1).where}`, undoLast, { kind: 'ghost', ic: 'undo' }) : null);
  }
  const code = currentCode(s);
  const title = t.type === 'key' ? (ui.layer ? `${LAYER_NAMES[ui.layer]} · on the ${shortName(s.keymap[0][t.r][t.c])} key` : `The ${shortName(code)} key`) : `Knob turned ${t.cw ? 'right' : 'left'} · ${LAYER_NAMES[ui.layer]}`;
  const listEl = h('div', { class: 'picker-list' });
  const fill = () => {
    const q = ui.query.trim().toLowerCase();
    const groups = pickerGroups(s.info.layers).map(([g, items]) => [g, items.filter(([k, n]) => !q || n.toLowerCase().includes(q) || g.toLowerCase().includes(q) || hex(k).includes(q))]).filter(([, items]) => items.length);
    listEl.replaceChildren(...(groups.length ? groups.map(([g, items]) => h('div', { class: 'picker-group' }, h('h4', {}, g),
      h('div', { class: 'picker-keys' }, ...items.map(([k, n]) => h('button', { class: `pk${k === code ? ' cur' : ''}`, title: hex(k), onclick: () => assign(k) }, n))))) : [h('div', { class: 'faint' }, 'No match. Try a raw keycode below.')]));
  };
  const search = h('input', { class: 'text', placeholder: 'Search keys…', value: ui.query, 'aria-label': 'search keys' });
  search.addEventListener('input', () => { ui.query = search.value; fill(); });
  // 31 Oct 2026: Search is focused when a key is picked, not on every redraw (one moved focus out of the raw box and
  // emptied it), and what was typed in the raw box stays
  const pickedKey = `${ui.layer}:${t.type}:${t.r ?? ''}:${t.c ?? ''}:${t.cw ? 1 : 0}`;
  if (ui.pickedKey !== pickedKey) { ui.pickedKey = pickedKey; ui.rawDraft = ''; queueMicrotask(() => search.focus({ preventScroll: true })); }
  const raw = h('input', { class: 'text mono', placeholder: '0x0004', value: ui.rawDraft || '', style: { width: '120px' }, 'aria-label': 'raw keycode' });
  raw.addEventListener('input', () => { ui.rawDraft = raw.value; });
  if (document.activeElement?.getAttribute?.('aria-label') === 'raw keycode') queueMicrotask(() => { raw.focus({ preventScroll: true }); raw.setSelectionRange(raw.value.length, raw.value.length); });
  fill();
  return h('div', { class: 'picker' },
    h('div', { class: 'picker-cur' }, h('div', { class: 'bigcap' }, t.type === 'key' ? shortName(code) : icon('knob')), h('div', { class: 'meta' }, h('b', {}, title), `Now: ${keyName(code)}`)),
    search, listEl,
    h('div', { class: 'actions', style: { alignItems: 'center' } }, raw, button('Set raw', () => { const k = parseInt(raw.value, 16); if (Number.isNaN(k) || k < 0 || k > 0xffff) toast('Use hex, like 0x0004', 'bad'); else assign(k); }, { kind: 'ghost small' }),
      ui.undo.length ? button('Undo last', undoLast, { kind: 'ghost small', ic: 'undo' }) : null,
      button('Done', () => { ui.target = null; rerender(); }, { kind: 'ghost small' })));
}

// ---------- layer tools: copy, reset, Fn cheat-sheet ----------
function* positions() { const g = LAYOUT_NOW(); for (let r = 0; r < g.length; r++) for (let c = 0; c < g[r].length; c++) if (g[r][c]) yield [r, c]; }

async function runLayerPlan(title, intro, items) {
  if (!items.length) { toast('Nothing to change', 'good'); return; }
  const ok = await modal(title, h('div', {}, h('p', { style: { marginTop: 0 } }, intro),
    h('p', {}, `${items.length} key${items.length === 1 ? '' : 's'} will change.`)),
  [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Change keys', value: true, kind: 'primary' }]);
  if (!ok) return;
  const t = toast(`${title}…`, 'busy', { ms: 0 });
  const r = await writeBatch('keyboard', items, title);
  t.update(r.failed ? `${title}: ${r.failed} key(s) not changed` : `${title}: done`, r.failed ? 'bad' : 'good', `${r.done} changed${r.failed ? `, ${r.failed} failed (see Activity)` : ''}${r.waiting ? `, ${r.waiting} applied when it is back` : ''}`);
}

// the layers a layer can be copied onto: any other one but the base. None on a board with only Base and Fn while Fn
// is shown (the dialog had an empty list and Next threw on keymap[NaN]); then Copy layer is not offered.
export const copyTargets = (layers, from) => LAYER_NAMES.slice(0, Math.max(0, Number(layers) || 0)).map((n, i) => [i, n]).filter(([i]) => i !== from && i !== 0);
async function copyLayer(s, from) {
  const choices = copyTargets(s.info.layers, from);
  if (!choices.length) { toast('No other layer to copy to', 'info'); return; }
  const sel = dropdown({ label: 'copy to layer', value: choices[0]?.[0], options: choices.map(([i, n]) => ({ value: i, label: `${i} · ${n}` })) });
  const ok = await modal(`Copy ${LAYER_NAMES[from]} layer`, h('div', {}, h('p', { style: { marginTop: 0 } }, 'Copy this layer onto:'), sel,
    h('p', { class: 'faint', style: { fontSize: '12.5px' } }, 'Skips the base layer and reset keys.')),
  [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Next', value: true, kind: 'primary' }]);
  if (!ok) return;
  const to = Number(sel.value);
  const items = [];
  let skipped = 0;
  for (const [r, c] of positions()) {
    const code = s.keymap[from][r][c];
    if (isDangerous(code)) { skipped++; continue; }
    if (s.keymap[to][r][c] !== code) items.push({ key: `key:${to}:${r}:${c}`, value: code, label: `${LAYER_NAMES[to]} key ${shortName(s.keymap[0][r][c])}`, display: keyName(code) });
  }
  await runLayerPlan(`Copy ${LAYER_NAMES[from]} to ${LAYER_NAMES[to]}`, `${LAYER_NAMES[to]} will match ${LAYER_NAMES[from]}${skipped ? ` (${skipped} reset/bootloader key${skipped === 1 ? '' : 's'} left as they are)` : ''}.`, items);
}

async function resetLayer(s, layer) {
  const items = [];
  for (const [r, c] of positions()) if (s.keymap[layer][r][c] !== 1) items.push({ key: `key:${layer}:${r}:${c}`, value: 1, label: `${LAYER_NAMES[layer]} key ${shortName(s.keymap[0][r][c])}`, display: keyName(1) });
  await runLayerPlan(`Reset ${LAYER_NAMES[layer]}`, `Every key on ${LAYER_NAMES[layer]} becomes ▽, so it does what the layer below does.`, items);
}

function cheatSheet(s) {
  const rows = [];
  for (const [r, c] of positions()) {
    const code = s.keymap[1][r][c];
    if (code === 1 || code === 0) continue;
    rows.push([shortName(s.keymap[0][r][c]), keyName(code), isDangerous(code)]);
  }
  const body = h('div', { class: 'diff' }, ...rows.map(([base, action, danger]) => h('div', { style: { gridTemplateColumns: '120px 1fr' } },
    h('b', { style: { color: 'var(--text)' } }, `Fn + ${base}`), h('span', { style: danger ? { color: 'var(--bad)' } : null }, action + (danger ? ' (resets the keyboard)' : '')))));
  const actions = [{ label: 'Close', value: 'close', kind: 'ghost' }];
  if (!isDemo()) actions.unshift({ label: 'Print', value: 'print', kind: 'primary' });
  modal('Fn layer cheat-sheet', h('div', {}, h('p', { style: { marginTop: 0 } }, `${rows.length} Fn combinations on your ${layoutOf().name.replace(/^Epomaker /, '')}:`), body), actions).then((v) => { if (v === 'print') window.print(); });
}

// The knob (19 Oct 2026, Shawn: "I still don't understand the knob setting"): the three things it does, each with
// what it does now and a Change button that opens the action picker under the board. Pressing it is matrix key 0,14.
function knobPanel(s) {
  if (!s.encoders) return null;
  const enc = s.encoders[ui.layer];
  // pressing it is the layout's knob key (the P75: 0,14); a keyboard with no drawn layout shows only the turns (27 Oct 2026)
  const kk = layoutOf().keys.find((k) => k.knob);
  const press = kk ? s.keymap?.[ui.layer]?.[kk.row]?.[kk.col] : undefined;
  const pick = (target) => { ui.target = target; rerender(); requestAnimationFrame(() => document.querySelector('.picker')?.scrollIntoView({ behavior: 'smooth', block: 'center' })); };
  const row = (what, how, code, target, isSel) => h('div', { class: `knob-act${isSel ? ' sel' : ''}` },
    h('div', { class: 'knob-what' }, h('b', {}, what), h('small', {}, how)),
    h('span', { class: 'knob-now' }, keyName(code)),
    button(isSel ? 'Choosing…' : 'Change', () => pick(isSel ? null : target), { kind: 'small' }));
  const t = ui.target;
  return card([h('h2', {}, 'Knob')],
    row('Turn left', null, enc[0], { type: 'enc', cw: false }, t?.type === 'enc' && !t.cw),
    row('Turn right', null, enc[1], { type: 'enc', cw: true }, t?.type === 'enc' && t.cw),
    press == null ? null : row('Press', null, press, { type: 'key', r: kk.row, c: kk.col }, t?.type === 'key' && t.r === kk.row && t.c === kk.col));
}

let activeMacroInput = null;
const MACRO_TOKENS = [
  ['+ Enter', '{Enter}'],
  ['+ Tab', '{Tab}'],
  ['+ Copy', '{Ctrl+C}'],
  ['+ Paste', '{Ctrl+V}'],
  ['+ 200ms wait', '{wait 200}'],
];
function macroPanel(s) {
  const m = s.macros;
  const firstEmpty = m.list.slice(0, m.mi.count).findIndex((t) => !t);
  const show = m.list.slice(0, m.mi.count).map((text, i) => [text, i]).filter(([text, i]) => ui.allMacros || text || i === firstEmpty);
  const inputs = [];
  const insertToken = (tok) => {
    const target = (activeMacroInput && document.body.contains(activeMacroInput) && !activeMacroInput.disabled) ? activeMacroInput : inputs.find((x) => !x.disabled);
    if (!target) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    target.value = target.value.slice(0, start) + tok + target.value.slice(end);
    target.focus();
    target.setSelectionRange(start + tok.length, start + tok.length);
    target.dispatchEvent(new Event('input'));
  };
  return card([h('h2', {}, 'Macros'), h('span', { class: 'spacer' }),
    button(ui.allMacros ? 'Show used only' : `All ${m.mi.count} slots`, async () => { ui.allMacros = !ui.allMacros; rerender(); }, { kind: 'ghost small' })],
    h('div', { class: 'macro-bar' },
      h('span', { class: 'faint macro-hint' }, 'Insert special key:'),
      h('div', { class: 'macro-chips' }, ...MACRO_TOKENS.map(([label, tok]) => h('button', { class: 'pk macro-chip', type: 'button', title: `Insert ${tok}`, onclick: () => insertToken(tok) }, label)))),
    h('div', { class: 'macro-list' }, ...show.map(([text, i]) => {
      const locked = m.editable && !m.editable[i] && !!text;
      const draft = ui.macroDraft?.[i];
      const input = h('input', { class: 'text macro-input', value: draft ?? text, placeholder: text ? '' : 'Type text or click a key above (e.g. gg{Enter})', 'aria-label': `macro ${i}`, disabled: locked, title: locked ? 'Made in another app; edit it there' : null });
      inputs.push(input);
      input.addEventListener('focus', () => { activeMacroInput = input; ui.macroFocus = i; });
      const save = button('Save', () => write('keyboard', `macro:${i}`, input.value, { label: `Macro ${i}`, display: input.value ? `"${input.value}"` : 'empty' }).catch(() => {}), { kind: 'primary small' });
      save.disabled = draft == null || draft === text;
      input.addEventListener('input', () => { (ui.macroDraft ||= {})[i] = input.value; save.disabled = input.value === text; });
      if (draft != null && draft === text) delete ui.macroDraft[i];   // saved: the device now has it
      if (ui.macroFocus === i) queueMicrotask(() => { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); });
      input.addEventListener('blur', () => { if (ui.macroFocus === i) ui.macroFocus = null; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !save.disabled) save.click(); });
      return h('div', { class: 'macro' },
        h('span', { class: 'mname' }, h('b', {}, `Macro ${i + 1}`), h('small', { class: 'faint' }, `M${i}`)),
        input,
        save);
    })));
}

function effectSelect(value, onCommit) {
  const sel = dropdown({ style: { width: '230px' }, label: 'lighting effect', value,
    options: EFFECTS.map((n, i) => ({ value: i, label: n[0].toUpperCase() + n.slice(1) })) });
  const wrap = h('div', { class: 'stepper', style: { border: 0, background: 'none' } }, sel);
  sel.addEventListener('change', async () => { wrap.classList.add('pending'); try { await onCommit(Number(sel.value)); } finally { wrap.classList.remove('pending'); } });
  return wrap;
}

// Lighting (20 Oct 2026, Shawn: color in degrees was hard to use, and brightness did nothing with the lights off):
// color is a row of dots plus one for any color; with the lights off (effect None, when the P75 keeps brightness at
// 0), a color or a brightness above 0 first turns them on with the Solid effect.
const KB_COLORS = ['#ff2d55', '#ff6a1a', '#ffd23f', '#3ddc97', '#3fe0ff', '#5b6cff', '#b48cff', '#ff5d8f', '#ffffff'];
function lightingPanel(dev) {
  const v = dev.values;
  if (v.brightness == null) return card([h('h2', {}, 'Lighting')], h('p', { class: 'faint' }, 'Lighting not answering.'));
  const set = (key, value, label, display) => write('keyboard', key, value, { label, display });
  // the P75 keeps its top step as 250-253 of 255, which is full brightness: show it as 100%
  const pct = (x) => `${x >= 250 ? 100 : Math.round((x / 255) * 100)}%`;
  // lights on/off is the effect: None (0) is off; Fn + Backspace on the P75 flips the same value (measured 20 Oct 2026).
  // Turning them back on brings the last effect used (remembered here; Solid if none)
  let last = 1; try { last = Number(localStorage.getItem('kb-last-effect')) || 1; } catch {}
  if (v.effect > 0 && v.effect !== last) { last = v.effect; try { localStorage.setItem('kb-last-effect', String(last)); } catch {} }
  const lightsOn = async () => { if (v.effect === 0) await set('effect', last, 'Lights', 'on'); };
  const color = async (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const { hue, sat } = rgbToHsv255(r, g, b);
    try {
      await lightsOn();
      if (v.brightness === 0) await set('brightness', 191, 'Brightness', '75%');
      await set('hue', hue, 'Color', hex);
      await set('saturation', sat, 'Color', hex);
    } catch {}
  };
  const now = hsv255ToHex(v.hue, v.saturation);
  return card([h('h2', {}, 'Lighting')],
    row('Lights', null, toggle({ value: v.effect !== 0, label: 'Lights', onCommit: (on) => (on ? lightsOn() : set('effect', 0, 'Lights', 'off')) })),
    row('Effect', null, effectSelect(v.effect, (x) => set('effect', x, 'Effect', EFFECTS[x] || `#${x}`).catch(() => {}))),
    row('Color', null, h('div', { class: 'swatches compact' },
      ...KB_COLORS.map((c) => h('button', { class: `swatch${v.effect !== 0 && c.toLowerCase() === now.toLowerCase() ? ' on' : ''}`, style: { '--s': c }, title: c, 'aria-label': `color ${c}`, onclick: () => color(c) })),
      h('input', { type: 'color', class: 'swatch-custom', title: 'Any color', 'aria-label': 'any color', value: now, onchange: (e) => color(e.target.value) }))),
    row('Brightness', null,
      slider({ value: v.effect === 0 ? 0 : v.brightness, min: 0, max: 255, format: pct, grab: () => prepare('keyboard'), live: v.effect === 0 ? null : (x) => write('keyboard', 'brightness', x, { live: true }).catch(() => {}), onCommit: async (x) => { try { if (x > 0) await lightsOn(); await set('brightness', x, 'Brightness', pct(x)); } catch {} } })),
    v.effect === 0 ? null : row('Effect speed', null, slider({ value: v.speed, min: 0, max: 255, format: pct, grab: () => prepare('keyboard'), live: (x) => write('keyboard', 'speed', x, { live: true }).catch(() => {}), onCommit: (x) => set('speed', x, 'Effect speed', pct(x)).catch(() => {}) })));
}

// Live key tester: flash the key that was physically pressed (keys Windows can see, base layer).
// Held keys light up; every key pressed once stays marked "tested", with a count, so a dead key stands out.
function onKey(e) {
  if (!ui.tester || location.hash !== '#/keyboard' || /input|textarea|select/i.test(document.activeElement?.tagName)) return;
  const hid = CODE_TO_HID[e.code];
  if (hid == null) return;
  // marked, but Tab still moves focus and Enter or Space still press the focused button (31 Oct 2026), so the tester
  // never traps the keyboard
  const onControl = /button|a|summary/i.test(document.activeElement?.tagName || '') || document.activeElement?.getAttribute?.('role');
  if (!(e.code === 'Tab' || (onControl && /^(Enter|Space|NumpadEnter)$/.test(e.code)))) e.preventDefault();
  const down = e.type === 'keydown';
  if (down) ui.tested.add(String(hid));
  for (const el of document.querySelectorAll(`.key[data-phys="${hid}"]`)) { el.classList.toggle('down', down); el.classList.add('tested'); }
  const n = document.querySelector('.tester-count');
  if (n) n.textContent = testerCount();
}
const testerCount = () => `${ui.tested.size} of ${LAYOUT_NOW().flat().filter(Boolean).length} keys tested`;
window.addEventListener('keydown', onKey);
window.addEventListener('keyup', onKey);

let rerender = () => {};

// A VIA keyboard whose layout VIA's library does not have (Keychron Pro and Max boards among them): DeviceHub then
// needs the maker's VIA file in the via-definitions folder, named <VID><PID>.json (helpers/via-defs.js definitionFor),
// and reads it when it starts. Shown here and on Lighting > This PC for a VIA keyboard brand that nothing runs yet.
export function viaFileNote(vid, pid, maker) {
  const file = `${vid}${pid}`.toUpperCase() + '.json';
  const site = maker ? `${maker}'s website` : 'the maker\'s website';
  const line = h('p', { class: 'faint', style: { margin: '6px 0' } });
  const actions = h('div', { class: 'actions' }, button('Open folder', () => fetch('/api/reveal?folder=via-definitions', { method: 'POST' }).catch(() => {}), { kind: 'ghost small', ic: 'external' }));
  // "Get the layout" (helpers/via-fetch.mjs): only for a keyboard whose official VIA file DeviceHub knows; the click
  // is the person's yes for that one file, which is checked before it is saved
  if (!isDemo()) fetch(`/api/via-fetch?vid=${encodeURIComponent(vid)}&pid=${encodeURIComponent(pid)}`).then((r) => r.json()).then((p) => {
    if (p.have) { line.textContent = 'Layout found. Keys missing? Restart DeviceHub.'; return; }
    if (!p.source) return;
    const size = p.source.size ? `, about ${(p.source.size / 1024).toFixed(1)} KB` : '';
    line.textContent = `Layout file from ${p.source.host}${size}.`;
    const b = button('Get layout', async () => {
      line.textContent = 'Getting layout…';
      const r = await fetch('/api/via-fetch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vid, pid }) })
        .then((x) => x.json()).catch(() => ({ error: 'DeviceHub did not answer.' }));
      if (r.ok) { b.remove(); line.textContent = 'Saved. Restart DeviceHub to show its keys.'; }
      else line.textContent = `Not saved. ${r.error || ''}`.trim();
    }, { kind: 'small' });
    actions.prepend(b);
  }).catch(() => {});
  return h('div', { class: 'via-file' },
    h('p', { class: 'faint', style: { margin: '6px 0' } }, `No keys? Get its VIA .json from ${site}, save it as ${file} in via-definitions, restart DeviceHub.`),
    line, actions);
}
// on the Keyboard page while no keyboard runs: the VIA keyboards This PC found (pc-lights.js reads the PC once)
function viaHelp() {
  if (isDemo()) return null;
  if (!pcLoaded()) { loadPc(false, () => { if (location.hash === '#/keyboard') rerender(); }); return null; }
  const kbs = otherDevices().filter(isViaKeyboard);
  return kbs.length ? h('div', { style: { marginTop: '18px' } }, ...kbs.map((u) => card([h('h2', {}, u.name || `${u.brand.name} keyboard`)],
    h('p', { style: { margin: 0 } }, `USB ${u.id}, plugged in.`), viaFileNote(u.vid, u.pid, u.brand.name)))) : null;
}

// An unlisted VIA keyboard (27 Oct 2026, helpers/via-generic.mjs): read-only until the person presses Turn on settings;
// DeviceHub then writes each group's current value back once (a key, the knob, a macro, the lighting effect) and opens
// only the groups that read back the same. The answer shows on the line; nothing pops up.
const gateNote = { t: null };
function viaGate(dev) {
  const v = dev.adapter?.via;
  if (!v?.unlisted || isDemo() || dev.status !== 'connected') return null;
  const failed = Object.entries(v.checks || {}).filter(([, c]) => c && !c.ok);
  if (!v.needsTurnOn && !failed.length) return null;
  const run = async () => {
    gateNote.t = v.needsTurnOn ? 'Turning on…' : 'Checking…'; rerender();
    try {
      const r = await fetch('/api/diagnose/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'turn-on', id: 'keyboard' }) });
      const j = await r.json().catch(() => ({}));
      gateNote.t = !r.ok || j.error ? `Not done: ${j.error || r.statusText}` : checkAnswer(j, 'turn-on');
    } catch (e) { gateNote.t = `Not done: ${e.message}`; }
    rerender();
  };
  const line = v.needsTurnOn ? `Read-only for now. ${v.turnOnLine}`
    : `Read-only: ${failed.map(([g]) => g).join(', ')} (${failed[0][1].why}).`;
  return card([h('h2', {}, 'Settings')], h('div', { class: 'actions', style: { alignItems: 'center' } },
    button(v.needsTurnOn ? 'Turn on settings' : 'Check again', run, { kind: v.needsTurnOn ? 'primary small' : 'ghost small', ic: v.needsTurnOn ? 'plug' : 'search' }),
    h('span', { class: 'faint', style: { fontSize: '12.5px' } }, gateNote.t || line)));
}

// a VIA keyboard whose key layout is not published (27 Oct 2026): it still connects with what VIA reports
function noLayoutCard(dev, s) {
  const v = dev.adapter?.via;
  return card([h('h2', {}, 'Key mapping')],
    h('p', { style: { margin: 0 } }, `No key layout for this keyboard, so keys can't be changed. Its ${s.info.layers} layers${s.encoders ? ', knob' : ''}, macros and lights work.`),
    s.layout?.none ? h('p', { class: 'faint', style: { margin: '6px 0' } }, s.layout.none[0].toUpperCase() + s.layout.none.slice(1) + '.') : null,
    v?.vid && v?.pid ? viaFileNote(v.vid, v.pid, null) : null);
}

export default {
  id: 'keyboard', title: 'Keyboard', icon: 'keyboard', device: 'keyboard', accent: 'var(--c-keyboard)', watches: ['keyboard'],
  render() {
    const dev = d();
    const a = dev.adapter;
    rerender = () => { const el = document.querySelector('#main .page'); if (el && location.hash === '#/keyboard') el.replaceWith(Object.assign(this.render(), { className: 'page no-anim' })); };
    // the P75's line only for the P75 (1 Nov 2026, a new-setup audit: a Keychron's page said "Epomaker"); before the
    // keyboard has answered its layout is not known yet. builtIn, not === P75: the window gets the layout as a copy
    // from the server (a review the same day: the P75 itself read "VIA keyboard")
    const lay = a.session?.layout;
    const head = topbar(a.title, h('div', { class: 'chips' }, undoButton(dev), statusPill(dev)));
    if ((dev.status !== 'connected' && !isAway(dev)) || !a.session) {
      return h('div', {}, head, connectState(dev, 'Close VIA and the maker\'s app, plug in the cable, then press Connect.'), viaHelp());
    }
    const s = a.session;
    // the figures at the top (16 Dec 2026 redesign, fix 4): layers, backlight and effect, from the readings it already has
    const v = dev.values || {};
    const stat = (b, t) => h('div', { class: 'stat' }, h('b', {}, b), h('span', {}, t));
    const effect = EFFECTS[v.effect];
    const stats = h('section', { class: 'hero' }, h('div', {}, h('div', { class: 'hero-stats' },
      s.info?.layers ? stat(String(s.info.layers), 'layers') : null,
      v.brightness != null ? stat(`${v.brightness >= 250 ? 100 : Math.round((v.brightness / 255) * 100)}%`, 'backlight') : null,
      effect ? stat(effect === 'solid color' ? 'Solid' : effect[0].toUpperCase() + effect.slice(1), 'effect') : null)));
    // Knob, Lighting and Macros as three even cards (16 Dec 2026 redesign, "A · Tidy")
    const three = () => h('div', { class: 'grid three kb-three', style: { marginTop: '18px' } }, knobPanel(s), lightingPanel(dev), macroPanel(s));
    if (!s.keymap || s.layout?.none) {
      return h('div', {}, devSummary(head, awayBanner(dev), stats), viaGate(dev), noLayoutCard(dev, s),
        three(),
        h('div', { style: { marginTop: '18px' } }, card([h('h2', {}, 'Device'), h('span', { class: 'spacer' }), deviceActions(dev)], kv(dev.info), h('div', { style: { marginTop: '14px' } }, vendorNote(a)))));
    }
    return h('div', {}, devSummary(head, awayBanner(dev), stats), viaGate(dev),
      card([h('h2', {}, 'Key mapping'),
        h('span', { class: 'spacer' }),
        ui.tester ? h('span', { class: 'tester-count faint', style: { fontSize: '12.5px' } }, testerCount()) : null,
        ui.tester && ui.tested.size ? button('Reset', () => { ui.tested.clear(); rerender(); }, { kind: 'ghost small' }) : null,
        h('label', { class: 'actions', style: { alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--muted)' } }, 'Key tester', toggle({ value: ui.tester, label: 'Key tester', onCommit: async (on) => { ui.tester = on; document.activeElement?.blur(); rerender(); } }))],
        h('div', { class: 'actions', style: { justifyContent: 'space-between', marginBottom: '14px' } },
          h('div', { class: 'layer-tabs', role: 'tablist' }, ...LAYER_NAMES.slice(0, s.info.layers).map((n, i) => h('button', { class: `layer-tab${i === ui.layer ? ' sel' : ''}`, role: 'tab', 'aria-selected': String(i === ui.layer), onclick: () => { ui.layer = i; if (ui.target?.type === 'enc') ui.target = null; rerender(); } }, `${i} · ${n}`))),
          h('div', { class: 'actions', style: { alignItems: 'center' } },
            ui.layer ? h('span', { class: 'faint', style: { fontSize: '12.5px' } }, '▽ = same as the layer below') : null,
            copyTargets(s.info.layers, ui.layer).length ? button('Copy layer', () => copyLayer(s, ui.layer), { kind: 'ghost small' }) : null,
            ui.layer ? button('Reset layer', () => resetLayer(s, ui.layer), { kind: 'ghost small' }) : null,
            button('Fn cheat-sheet', () => cheatSheet(s), { kind: 'ghost small' }))),
        h('div', { class: 'kb-layout' }, keyboardView(s), picker(s)),
        h('div', { class: 'mini-legend' },
          h('span', {}, h('i', { style: { background: '#3a3934' } }), 'normal key'),
          h('span', {}, h('i', { style: { background: 'color-mix(in srgb, var(--accent) 22%, #3a3934)' } }), 'layer / media / lighting'),
          h('span', {}, h('i', { style: { background: 'var(--signal)', borderRadius: '50%' } }), 'changed this session'),
          h('span', {}, icon('shield', 'ic'), 'Reset keys blocked'))),
      three(),
      h('div', { style: { marginTop: '18px' } }, card([h('h2', {}, 'Device'), h('span', { class: 'spacer' }), deviceActions(dev)], kv(dev.info), h('div', { style: { marginTop: '14px' } }, vendorNote(a)))));
  },
};
