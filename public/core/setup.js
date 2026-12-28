// Setup file (19 Oct 2026): every device's settings and the profiles in ONE file, to keep, move to the laptop or a
// new PC, or put back after an experiment, a firmware update or a reset.
//
// Saving takes a fresh backup of each connected device (the same full read every change starts with) and bundles
// them with the profiles. Loading compares the file with what the devices hold now, lists every difference, and on
// "Load" writes them one at a time through the normal write path (backed up first, each one read back).
// Volume and mute are left out on purpose: they are moment-to-moment, not part of a setup.
// Sound (19 Oct 2026): DeviceHub's EQ presets, speaker / mic curves, mic tools and its own options travel too.
import { devices, backupNow, writeBatch, log } from './devices.js';
import { readProfiles, saveProfiles, PROFILE_KEYS, keyLabel } from './profiles.js';
import { restorePlan } from '../pages/backups.js';
import { mergeGames } from './setup-games.js';

export const SETUP_KIND = 'devicehub-setup';

const LABELS = {
  mouse: { stageCount: 'DPI stages in the cycle', turbo: 'Turbo mode', sleep: 'Auto sleep', dpiEffect: 'DPI light',
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`color${i}`, `DPI stage ${i + 1} color`])) },
  headset: { sidetone: 'Sidetone level', sidetoneOn: 'Sidetone', micBoost: 'Mic boost', logoBrightness: 'Ear Cup Logo',
    micLight: 'Mic light', autoOff: 'Sleep after', led: 'Headset Color' },
  keyboard: {},
};
const NOT_IN_SETUP = new Set(['vol:playback', 'vol:recording', 'mute:playback', 'mute:recording']);
const allowFor = (id) => (k) => !NOT_IN_SETUP.has(k) && (!!PROFILE_KEYS[id]?.[k] || Object.hasOwn(LABELS[id] || {}, k));
const labelFor = (id) => (k) => LABELS[id]?.[k] || keyLabel(id, k);

// The mouse's active stage must sit inside the stage cycle at every step: grow the cycle first, shrink it last.
function order(id, plan) {
  if (id !== 'mouse') return plan;
  const count = plan.find((p) => p.key === 'stageCount');
  if (!count) return plan;
  const rest = plan.filter((p) => p !== count);
  return count.to >= (devices.mouse.values.stageCount ?? 0) ? [count, ...rest] : [...rest, count];
}

export async function saveSetup({ wallpapers = false } = {}) {
  const out = { kind: SETUP_KIND, version: 1, savedAt: new Date().toISOString(), devices: {}, profiles: await readProfiles() };
  try { out.sound = await (await fetch('/api/sound-setup')).json(); } catch {}
  try { out.extras = await (await fetch(`/api/setup-extras${wallpapers ? '?wallpapers=1' : ''}`)).json(); } catch {}
  try { const g = await (await fetch('/api/game-mode')).json(); if (Array.isArray(g.games)) out.games = g.games; } catch {}
  try { const g = await (await fetch('/api/game-settings')).json(); if (Array.isArray(g) && g.length) out.gameSettings = g; } catch {}
  const skipped = [];
  for (const [id, d] of Object.entries(devices)) {
    if (d.status !== 'connected') { skipped.push(d.adapter.title); continue; }
    const name = await backupNow(id, 'setup file');
    out.devices[id] = await (await fetch(`/api/backups/${encodeURIComponent(name)}`)).json();
  }
  const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `DeviceHub setup ${out.savedAt.slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  log(`Setup file saved (${Object.keys(out.devices).length} devices${skipped.length ? `; not connected: ${skipped.join(', ')}` : ''})`, 'good');
  return { saved: Object.keys(out.devices), skipped };
}

// What loading this file would change: [{ id, title, plan }], the profiles change (or null), and the devices the
// file holds that are not connected now.
export async function planSetup(file) {
  if (file?.kind !== SETUP_KIND || !file.devices) throw new Error('this is not a DeviceHub setup file');
  const changes = [], notConnected = [];
  for (const [id, b] of Object.entries(file.devices)) {
    const d = devices[id];
    if (!d || b?.device !== id) continue;
    if (d.status !== 'connected') { notConnected.push(d.adapter.title); continue; }
    const plan = order(id, restorePlan(id, b, allowFor(id), labelFor(id)));
    if (plan.length) changes.push({ id, title: d.adapter.title, kind: d.adapter.kind, plan });
  }
  let profiles = null;
  if (Array.isArray(file.profiles)) {
    const now = await readProfiles();
    if (JSON.stringify(now) !== JSON.stringify(file.profiles)) profiles = { from: now.length, to: file.profiles.length, list: file.profiles };
  }
  // sound: one line when anything in it differs (the EQ store and DeviceHub's options)
  let sound = null;
  if (file.sound && (file.sound.eq || file.sound.settings)) {
    try {
      const now = await (await fetch('/api/sound-setup')).json();
      const differs = (a, b) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
      // only the options a setup file puts in place (server.js /api/sound-setup) are compared (31 Oct 2026: two PCs always
      // differ on others, so "Sound" was listed as a change in every file and "Nothing to change" never showed)
      const SOUND_KEYS = ['autoSwitch', 'defaultProfile', 'artStyle', 'themeAccent', 'themeBg', 'ankerGuard'];
      const pick = (o) => Object.fromEntries(SOUND_KEYS.filter((k) => o && k in o).map((k) => [k, o[k]]));
      const optsDiffer = file.sound.settings && SOUND_KEYS.some((k) => k in file.sound.settings && differs(file.sound.settings[k], now.settings?.[k]));
      if ((file.sound.eq && differs(file.sound.eq, now.eq)) || optsDiffer) sound = { ...file.sound, ...(file.sound.settings ? { settings: pick(file.sound.settings) } : {}) };
    } catch {}
  }
  // extras: described by hash (pictures stay in the file) and compared with this PC by the server
  let extras = null;
  if (file.extras && typeof file.extras === 'object') {
    try {
      const r = await fetch('/api/setup-extras/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(await summarizeExtras(file.extras)) });
      const { lines } = await r.json();
      if (lines?.length) extras = { lines, data: file.extras };
    } catch {}
  }
  // game settings (11 Nov 2026, Shawn: "specifically for game settings"): Game mode's per-game switches
  let games = null;
  if (Array.isArray(file.games) && file.games.length) {
    try {
      const now = (await (await fetch('/api/game-mode')).json()).games || [];
      let screens = [];
      try { screens = (await (await fetch('/api/game-mode/now')).json()).screens || []; } catch {}
      const r = mergeGames(now, file.games, screens);
      if (r.lines.length) games = r;
    } catch {}
  }
  // each game's own settings (12 Nov 2026, helpers/game-settings.mjs): one switch per game, graphics apart
  let gameFiles = null;
  if (Array.isArray(file.gameSettings) && file.gameSettings.length) {
    try {
      const r = await fetch('/api/game-settings/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ games: file.gameSettings }) });
      const list = r.ok ? await r.json() : [];
      if (list.length) gameFiles = { list, data: file.gameSettings };
    } catch {}
  }
  return { changes, profiles, notConnected, sound, extras, games, gameFiles };
}


// the same summary helpers/setup-extras.js summarize() makes: pictures and drivers by SHA-256
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));
const fromB64 = (b64) => Uint8Array.from(atob(b64 || ''), (c) => c.charCodeAt(0));
export async function summarizeExtras(x) {
  return { headsetNames: x.headsetNames || {}, headsetPick: x.headsetPick || null,
    background: x.background ? { ext: x.background.ext, sha: await sha(fromB64(x.background.data)) } : null,
    myDevices: await Promise.all((x.myDevices || []).map(async (d) => ({ name: d.name, sha: await sha(new TextEncoder().encode(JSON.stringify(Object.entries(d.files || {}).sort()))) }))),
    wallpapers: await Promise.all((x.wallpapers || []).map(async (w) => ({ name: w.name, sha: await sha(fromB64(w.data)) }))) };
}

export async function loadSetup(file, planned) {
  let done = 0, failed = 0, waiting = 0;
  for (const c of planned.changes) {
    const r = await writeBatch(c.id, c.plan.map((p) => ({ key: p.key, value: p.to, label: p.label, display: p.show })), `before loading the setup file from ${file.savedAt?.slice(0, 10) || 'a file'}`);
    done += r.done; failed += r.failed; waiting += r.waiting || 0;
  }
  if (planned.profiles) { await saveProfiles(planned.profiles.list); done++; }
  if (planned.sound) {
    const r = await fetch('/api/sound-setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(planned.sound) });
    if (r.ok) done++; else failed++;
  }
  if (planned.games) {
    const r = await fetch('/api/game-mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ games: planned.games.list }) });
    if (r.ok) done += planned.games.lines.length; else failed++;
  }
  if (planned.gameFiles?.picks?.length) {
    const r = await fetch('/api/game-settings/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ games: planned.gameFiles.data, picks: planned.gameFiles.picks }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) { done += j.done || 0; failed += j.failed || 0; } else failed++;
  }
  let restart = false;
  if (planned.extras) {
    const r = await fetch('/api/setup-extras/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(planned.extras.data) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) { done += planned.extras.lines.filter((l) => l.what !== 'drivers-kept').length; restart = !!j.restart; } else failed++;
  }
  log(`Setup file loaded: ${done} changed${failed ? `, ${failed} failed` : ''}`, failed ? 'bad' : 'good');
  return { done, failed, waiting, restart };
}
