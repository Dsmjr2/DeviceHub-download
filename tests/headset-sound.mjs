// Sound to the headset when it turns on (27 Oct 2026; helpers/headset-sound.mjs), with stand-ins: no Windows sound
// touched. A real off -> on moves the default speaker and mic once; a blip under 10 s, DeviceHub's start, a headset that
// is the default already, and the setting switched off move nothing.
// Run: node tests/headset-sound.mjs
import { headsetSound } from '../helpers/headset-sound.mjs';

const fails = [];
const check = (ok, what) => { if (!ok) fails.push(what); };

const OUT = '{0.0.0.00000000}.{hs80-out}', MIC = '{0.0.1.00000000}.{hs80-mic}', CABLE = '{0.0.0.00000000}.{hs80-cable}';
function rig({ defaults = { playback: 'speakers', recording: 'webcam' }, settings = {}, cable = false, generic = null } = {}) {
  let t = 1000;
  const calls = [], logs = [];
  const win = { defaults: { ...defaults } };
  const call = async (action, body) => {
    calls.push([action, body]);
    if (action === 'hs80-endpoints') return { ok: true, defaults: { ...win.defaults }, endpoints: [
      { flow: 'playback', id: OUT, state: 1, name: 'HS80 Wireless', wireless: true },
      { flow: 'playback', id: CABLE, state: cable ? 1 : 4, name: 'Headset Earphone', wired: true },
      { flow: 'recording', id: MIC, state: 1, name: 'HS80 Wireless', wireless: true }] };
    if (action === 'set-default') { win.defaults[body.flow ? 'recording' : 'playback'] = body.id; return { ok: true, now: body.id }; }
    throw new Error(`unexpected ${action}`);
  };
  const hs = headsetSound({ call, log: (text, kind) => logs.push([text, kind]), readSettings: () => settings, now: () => t, wait: async () => {} });
  const dev = (status) => ({ status, adapter: { title: 'Corsair HS80', generic } });
  return { hs, calls, logs, win, sets: () => calls.filter(([a]) => a === 'set-default'), at: (s) => { t += s * 1000; }, dev };
}

// DeviceHub starts with the headset on: connecting -> connected, nothing moved
{
  const r = rig();
  await r.hs.seen(r.dev('connecting'));
  await r.hs.seen(r.dev('connected'));
  check(!r.calls.length, `nothing on start: ${JSON.stringify(r.calls)}`);
  // a quick drop at start (missing 3 s) is not a turn-on either
  r.at(1); await r.hs.seen(r.dev('missing')); r.at(15); await r.hs.seen(r.dev('connected'));
  check(!r.calls.length, 'an off seen in the first 30 s after start moves nothing');
}

// a real turn-on: off for a minute, then on -> speaker and mic moved once, one activity line
{
  const r = rig();
  await r.hs.seen(r.dev('connected'));
  r.at(60); await r.hs.seen(r.dev('asleep'));
  r.at(60); await r.hs.seen(r.dev('connected'));
  const s = r.sets();
  check(s.length === 2, `two set-default calls: ${JSON.stringify(s)}`);
  check(s.some(([, b]) => b.id === OUT && b.flow === 0) && s.some(([, b]) => b.id === MIC && b.flow === 1), 'the speaker (render) and the mic (capture) both moved');
  check(r.logs.length === 1 && r.logs[0][0] === 'Sound moved to HS80 Wireless' && r.logs[0][1] === 'good', `one line: ${JSON.stringify(r.logs)}`);
  // more changes while it stays on (battery reads) move nothing again
  r.at(5); await r.hs.seen(r.dev('connected')); await r.hs.seen(r.dev('connected'));
  check(r.sets().length === 2 && r.logs.length === 1, 'switches once per turn-on');
  // turned off: nothing switched back
  r.at(5); await r.hs.seen(r.dev('asleep'));
  check(r.sets().length === 2, 'nothing on turn-off');
}

// a blip under 10 s: no switch
{
  const r = rig();
  await r.hs.seen(r.dev('connected'));
  r.at(60); await r.hs.seen(r.dev('asleep'));
  r.at(4); await r.hs.seen(r.dev('connecting'));
  r.at(2); await r.hs.seen(r.dev('connected'));
  check(!r.calls.length, `a 6 s blip moves nothing: ${JSON.stringify(r.calls)}`);
  // missing counts as off the same way, and the off time runs from when it first went off
  r.at(30); await r.hs.seen(r.dev('missing')); r.at(5); await r.hs.seen(r.dev('asleep')); r.at(6); await r.hs.seen(r.dev('connected'));
  check(r.sets().length === 2, 'off 11 s (missing then asleep) is a turn-on');
}

// already the default: nothing set, nothing logged
{
  const r = rig({ defaults: { playback: OUT, recording: MIC } });
  r.at(60); await r.hs.seen(r.dev('asleep')); r.at(60); await r.hs.seen(r.dev('connected'));
  check(r.calls.some(([a]) => a === 'hs80-endpoints') && !r.sets().length && !r.logs.length, `already default: ${JSON.stringify(r.calls)} ${JSON.stringify(r.logs)}`);
}
// only the mic was elsewhere: only the mic moves
{
  const r = rig({ defaults: { playback: OUT, recording: 'webcam' } });
  r.at(60); await r.hs.seen(r.dev('asleep')); r.at(60); await r.hs.seen(r.dev('connected'));
  check(r.sets().length === 1 && r.sets()[0][1].id === MIC && r.sets()[0][1].flow === 1, `only the mic: ${JSON.stringify(r.sets())}`);
}

// the setting off: nothing at all; on again (or never set): it switches
{
  const settings = { headsetSoundSwitch: false };
  const r = rig({ settings });
  r.at(60); await r.hs.seen(r.dev('asleep')); r.at(60); await r.hs.seen(r.dev('connected'));
  check(!r.calls.length, 'the setting off: nothing asked or set');
  settings.headsetSoundSwitch = true;
  r.at(60); await r.hs.seen(r.dev('asleep')); r.at(60); await r.hs.seen(r.dev('connected'));
  check(r.sets().length === 2, 'the setting on: it switches');
}

// on its cable: the cable's speaker is the one picked (as audio-follow does)
{
  const r = rig({ cable: true });
  r.at(60); await r.hs.seen(r.dev('missing')); r.at(60); await r.hs.seen(r.dev('connected'));
  check(r.sets().some(([, b]) => b.id === CABLE && b.flow === 0), `cable speaker: ${JSON.stringify(r.sets())}`);
}

// another USB headset: asked by its USB id; a headphone-jack headset is never touched
{
  const r = rig({ generic: { usb: 'VID_1234&PID_ABCD' } });
  r.at(60); await r.hs.seen(r.dev('missing')); r.at(60); await r.hs.seen(r.dev('connected'));
  check(r.calls[0]?.[1]?.usb === 'VID_1234&PID_ABCD', `generic by usb: ${JSON.stringify(r.calls[0])}`);
  const j = rig({ generic: { usb: 'JACK:Speakers' } });
  j.at(60); await j.hs.seen(j.dev('missing')); j.at(60); await j.hs.seen(j.dev('connected'));
  check(!j.calls.length, 'a jack headset is left alone');
}

// a set-default Windows does not take: one "could not" line
{
  const r = rig();
  const hs = headsetSound({ call: async (a) => (a === 'hs80-endpoints' ? { defaults: {}, endpoints: [{ flow: 'playback', id: OUT, state: 1, name: 'HS80 Wireless', wireless: true }] } : { now: 'speakers' }),
    log: (text, kind) => r.logs.push([text, kind]), readSettings: () => ({}), now: (() => { let t = 0; return () => (t += 40000); })(), wait: async () => {} });
  await hs.seen({ status: 'asleep' }); await hs.seen({ status: 'connected', adapter: {} });
  check(r.logs.length === 1 && /^Could not move sound to HS80 Wireless$/.test(r.logs[0][0]) && r.logs[0][1] === 'bad', `failure line: ${JSON.stringify(r.logs)}`);
}

// The cable (16 Nov 2026, Shawn: "All I want is to not have to physically switch my mic when I plug it in"): the
// headset stays on through a plug, so seen() never fires; Windows' device-change messages call cable() instead.
const WMIC = '{0.0.1.00000000}.{hs80-cable-mic}';
function cableRig({ defaults = { playback: OUT, recording: MIC }, settings = {} } = {}) {
  const calls = [], logs = [], win = { defaults: { ...defaults }, cable: false };
  const call = async (action, body) => {
    calls.push([action, body]);
    if (action === 'hs80-endpoints') return { ok: true, defaults: { ...win.defaults }, endpoints: [
      { flow: 'playback', id: OUT, state: 1, name: 'HS80 Wireless', wireless: true },
      { flow: 'recording', id: MIC, state: 1, name: 'HS80 Wireless', wireless: true },
      { flow: 'playback', id: CABLE, state: win.cable ? 1 : 4, name: 'Headset Earphone', wired: true },
      { flow: 'recording', id: WMIC, state: win.cable ? 1 : 4, name: 'Headset Microphone', wired: true }] };
    if (action === 'set-default') { win.defaults[body.flow ? 'recording' : 'playback'] = body.id; return { ok: true, now: body.id }; }
    throw new Error(`unexpected ${action}`);
  };
  const hs = headsetSound({ call, log: (text, kind) => logs.push([text, kind]), readSettings: () => settings, now: () => 0, wait: async () => {} });
  return { hs, calls, logs, win, sets: () => calls.filter(([a]) => a === 'set-default') };
}
{
  const r = cableRig();
  await r.hs.cable();   // the first look only learns where the cable is
  check(!r.sets().length, `first look moves nothing: ${JSON.stringify(r.sets())}`);
  await r.hs.cable();   // another device's plug: no cable change
  check(!r.sets().length, 'an unrelated device change moves nothing');
  r.win.cable = true; await r.hs.cable();
  const s = r.sets();
  check(s.length === 2 && s.some(([, b]) => b.id === CABLE && b.flow === 0) && s.some(([, b]) => b.id === WMIC && b.flow === 1), `plugged in: speaker and mic to the cable: ${JSON.stringify(s)}`);
  check(r.logs.length === 1 && r.logs[0][0] === 'Sound moved to Headset Earphone', `one line: ${JSON.stringify(r.logs)}`);
  await r.hs.cable();
  check(r.sets().length === 2, 'still plugged in: nothing again (a pick by hand in between is left alone)');
  r.win.cable = false; await r.hs.cable();
  check(r.sets().length === 4 && r.win.defaults.playback === OUT && r.win.defaults.recording === MIC, `unplugged: back to the receiver: ${JSON.stringify(r.win.defaults)}`);
}
// the cable's sound devices show up a moment after Windows' message: a few looks
{
  const r = cableRig();
  await r.hs.cable();
  let looks = 0;
  const hs = headsetSound({ call: async (a, b) => {
    if (a === 'hs80-endpoints') {
      if (++looks === 3) r.win.cable = true;
      return { defaults: { ...r.win.defaults }, endpoints: [
        { flow: 'playback', id: OUT, state: 1, name: 'HS80 Wireless', wireless: true },
        { flow: 'playback', id: CABLE, state: r.win.cable ? 1 : 4, name: 'Headset Earphone', wired: true }] };
    }
    r.win.defaults.playback = b.id; return { now: b.id };
  }, log: () => {}, readSettings: () => ({}), now: () => 0, wait: async () => {} });
  r.win.cable = false; looks = 0;
  await hs.cable();                  // look 1: learns "no cable"
  await hs.cable();                  // a device message: look 2 still no cable, look 3 (after a wait) finds it
  check(r.win.defaults.playback === CABLE, `moved once the cable shows a moment later: ${JSON.stringify(r.win.defaults)}`);
}
// Corsair's driver can take over 7 s to list the cable (14 Dec 2026, missed on Shawn's PC): looks go on for 30 s
{
  let looks = 0, waited = 0; const win = { playback: OUT };
  const hs = headsetSound({ call: async (a, b) => {
    if (a === 'hs80-endpoints') return { defaults: { playback: win.playback }, endpoints: [
      { flow: 'playback', id: OUT, state: 1, name: 'HS80 Wireless', wireless: true },
      { flow: 'playback', id: CABLE, state: ++looks >= 6 ? 1 : 4, name: 'Headset Earphone', wired: true }] };
    if (a === 'set-default') { win.playback = b.id; return { now: b.id }; }
    throw new Error('no');
  }, log: () => {}, readSettings: () => ({}), now: () => 0, wait: async (ms) => { waited += ms; } });
  await hs.cable(); waited = 0;       // look 1: no cable
  await hs.cable();                   // looks 2-6: found on the fifth look of this message
  check(win.playback === CABLE && waited >= 15000 && waited <= 30000, `a slow cable is still caught (waited ${waited} ms): ${win.playback}`);
}
// the setting off: nothing moved
{
  const r = cableRig({ settings: { headsetSoundSwitch: false } });
  await r.hs.cable(); r.win.cable = true; await r.hs.cable();
  check(!r.sets().length, 'the setting off: the cable moves nothing');
}

// 14 Dec 2026 (Shawn: no right ear after the headset died or the cable went in while playing): on the cable its sound
// is set to the receiver's stereo 48 kHz (Corsair's driver brings it up as 7.1 at 96 kHz), and a game still playing on
// the receiver goes with the sound; apps on other speakers stay.
function fullRig({ cableFormat = { channels: 8, rate: 96000, bits: 24 }, apps = { [OUT]: ['game.exe'], speakers: ['music.exe'] }, setOk = true } = {}) {
  const calls = [], logs = [], win = { defaults: { playback: OUT, recording: MIC }, cable: false, format: { ...cableFormat }, apps: JSON.parse(JSON.stringify(apps)) };
  const call = async (action, body) => {
    calls.push([action, body]);
    if (action === 'hs80-endpoints') return { ok: true, defaults: { ...win.defaults }, endpoints: [
      { flow: 'playback', id: OUT, state: 1, name: 'HS80 Wireless', wireless: true },
      { flow: 'recording', id: MIC, state: 1, name: 'HS80 Wireless', wireless: true },
      { flow: 'playback', id: CABLE, state: win.cable ? 1 : 4, name: 'Headset Earphone', wired: true },
      { flow: 'recording', id: WMIC, state: win.cable ? 1 : 4, name: 'Headset Microphone', wired: true }] };
    if (action === 'set-default') { win.defaults[body.flow ? 'recording' : 'playback'] = body.id; return { ok: true, now: body.id }; }
    if (action === 'device-format') { if (body.id !== CABLE || !win.cable) throw new Error('not present'); return { format: { ...win.format } }; }
    if (action === 'set-format') { if (setOk) win.format = { channels: body.channels, rate: body.rate, bits: body.bits }; return { format: { ...win.format } }; }
    if (action === 'follow') { const moved = win.apps[body.from] || []; win.apps[body.id] = [...(win.apps[body.id] || []), ...moved]; delete win.apps[body.from]; return { moved }; }
    throw new Error(`unexpected ${action}`);
  };
  const hs = headsetSound({ call, log: (text, kind) => logs.push([text, kind]), readSettings: () => ({}), now: () => 0, wait: async () => {} });
  return { hs, calls, logs, win, of: (a) => calls.filter(([x]) => x === a) };
}
{
  const r = fullRig();
  await r.hs.cable();
  check(!r.of('set-format').length && !r.of('follow').length, 'first look without the cable: nothing');
  r.win.cable = true; await r.hs.cable();
  const f = r.of('set-format');
  check(f.length === 1 && f[0][1].id === CABLE && f[0][1].channels === 2 && f[0][1].rate === 48000 && f[0][1].bits === 24, `cable set to stereo 48 kHz: ${JSON.stringify(f)}`);
  check(r.calls.findIndex(([a]) => a === 'set-format') < r.calls.findIndex(([a]) => a === 'set-default'), 'stereo before the sound moves to the cable');
  check(r.win.apps[CABLE]?.includes('game.exe') && r.win.apps.speakers?.includes('music.exe'), `the game went with the sound, music stayed: ${JSON.stringify(r.win.apps)}`);
  check(r.of('follow').every(([, b]) => b.from === OUT && b.id === CABLE), `only the receiver's apps were asked for: ${JSON.stringify(r.of('follow'))}`);
  check(r.logs.some(([t, k]) => t === 'Headset cable set to stereo like the receiver (was 8 channels at 96 kHz)' && k === 'info'), `stereo line: ${JSON.stringify(r.logs)}`);
  check(r.logs.some(([t]) => t === 'Sound moved to Headset Earphone, with game.exe'), `move line names the game: ${JSON.stringify(r.logs)}`);
  // pulled out: the game comes back to the receiver
  r.win.cable = false; await r.hs.cable();
  check(r.win.defaults.playback === OUT && r.of('set-format').length === 1, 'unplugged: back to the receiver, no format change');
}
{
  const r = fullRig({ cableFormat: { channels: 2, rate: 48000, bits: 24 } });
  await r.hs.cable(); r.win.cable = true; await r.hs.cable();
  check(r.of('device-format').length === 1 && !r.of('set-format').length && !r.logs.some(([t]) => /stereo/.test(t)), 'already stereo: read, nothing written');
}
{
  const r = fullRig({ setOk: false });
  r.win.cable = true; await r.hs.cable();   // plugged in before DeviceHub started: the first look still fixes it
  check(r.of('set-format').length === 1 && r.logs.some(([t, k]) => t === 'Could not set the headset cable to stereo' && k === 'bad'), `a refused format is said once: ${JSON.stringify(r.logs)}`);
  check(!r.of('set-default').length, 'the first look still moves no defaults');
}
{
  // a dead headset charged on its cable, then turned on: the turn-on picks the cable, stereo first, the game goes along
  const r = fullRig();
  r.win.cable = true;
  const t = { v: 0 };
  const hs = headsetSound({ call: async (a, b) => (a === 'hs80-endpoints' || a === 'set-default' || a === 'device-format' || a === 'set-format' || a === 'follow') ? (await (async () => { r.calls.push([a, b]); return null; })(), fullCall(r, a, b)) : null,
    log: (text, kind) => r.logs.push([text, kind]), readSettings: () => ({}), now: () => (t.v += 20000), wait: async () => {} });
  function fullCall(rr, a, b) {
    if (a === 'hs80-endpoints') return { defaults: { ...rr.win.defaults }, endpoints: [
      { flow: 'playback', id: OUT, state: 1, name: 'HS80 Wireless', wireless: true },
      { flow: 'playback', id: CABLE, state: 1, name: 'Headset Earphone', wired: true }] };
    if (a === 'set-default') { rr.win.defaults.playback = b.id; return { now: b.id }; }
    if (a === 'device-format') return { format: { ...rr.win.format } };
    if (a === 'set-format') { rr.win.format = { channels: b.channels, rate: b.rate, bits: b.bits }; return { format: { ...rr.win.format } }; }
    const moved = rr.win.apps[b.from] || []; delete rr.win.apps[b.from]; rr.win.apps[b.id] = moved; return { moved };
  }
  await hs.seen({ status: 'asleep' }); await hs.seen({ status: 'connected', adapter: {} });
  check(r.win.format.channels === 2 && r.win.defaults.playback === CABLE && r.win.apps[CABLE]?.includes('game.exe'), `turn-on on the cable: ${JSON.stringify(r.win)}`);
}

// the source: no polling, no timers of its own beyond the short wait for Windows' list
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../helpers/headset-sound.mjs', import.meta.url), 'utf8');
check(!/setInterval/.test(src), 'no polling in headset-sound.mjs');
const agent = fs.readFileSync(new URL('../helpers/agent.mjs', import.meta.url), 'utf8');
check(/headsetSound\(/.test(agent) && /id === 'headset'/.test(agent), 'the agent feeds the headset changes in');
check(/hs\.cable\(\)|headsetCable\?\.\(\)/.test(agent), 'the agent passes Windows\' device changes to the cable check');
// Windows' sound system tells the helpers when a sound device appears or goes (14 Dec 2026): no window, no polling
check(/onEvent\('sound'/.test(agent) && /'audio-watch'/.test(agent), 'the agent listens for sound devices and starts the listener');
const rs = fs.readFileSync(new URL('../helpers/native-rs/src/audio.rs', import.meta.url), 'utf8');
const cs = fs.readFileSync(new URL('../helpers/audio-default.cs', import.meta.url), 'utf8');
const hcs = fs.readFileSync(new URL('../helpers/native/helper.cs', import.meta.url), 'utf8');
check(/"watch" =>/.test(rs) && /register_endpoint_notification_callback/.test(rs) && /sound EVT 00 1/.test(rs), 'the Rust helper listens for sound devices');
check(/case "watch"/.test(hcs) && /RegisterEndpointNotificationCallback/.test(cs) && /sound EVT 00 1/.test(cs), 'the C# helper listens for sound devices');

if (fails.length) { console.error(`headset-sound: ${fails.length} failed\n - ${fails.join('\n - ')}`); process.exit(1); }
console.log('headset-sound: all checks passed');
