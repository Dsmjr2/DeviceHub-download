// The Anker camera mic stays muted in Windows unless a call is using a microphone (19 Oct 2026, Shawn: "always muted
// UNLESS I am using google meet or google chat. I do not want it constantly listening"). A call is:
// - Zoom or Teams (the classic or the new Store app) using a microphone itself (Windows' own record of who uses one);
// - Chrome or Edge using a microphone AND one of their windows shows Meet, Chat, a Huddle, or Teams or Zoom on the web.
//   Once such a call turned it on it stays on until the browser stops using the mic (switching tabs mid-call never cuts
//   it off).
// Anything else: muted (apps that open it get silence). On with settings.json "ankerGuard": true (20 Oct 2026: off
// by default, so a new PC with the same camera is not muted until its owner switches this on).
// 30 Nov 2026 (Shawn: "Yes fix it, also it checks every 2 seconds? that seems absurd"): a Teams or Zoom window alone no
// longer counts (Teams open all day kept the mic live), Edge counts like Chrome, and the guard looks when Windows says
// a program started or stopped using a mic (the Rust helper's "mic" event), not every 2 s. Between events: once a
// minute in case one was missed, every 3 s only while a browser uses a mic before its call shows in a title, and every
// 5 s (no helper call, the settings file only) while the guard is off. The C# helper has no event: every 2 s as before.
const fs = require('fs');
const power = require('./power');
const native = require('./native');

const CALL = /(^|[^a-z])Meet([^a-z]|$)|Google Meet|meet\.google\.com|Google Chat|Huddle|Chat - |Zoom Meeting|Zoom Workplace|Microsoft Teams|teams\.microsoft\.com|teams\.live\.com/i;
const ANKER = /Anker|PowerConf/i;
let call, log, settingsFile, timer, busy = false, inCall = false, browserCall = false, last = null, testUntil = 0;
// what the last look found: the helper passes on Windows' changes (watching), a browser uses a mic outside a call
let watching = false, browserWaiting = false;
const BROWSERS = new Set(['chrome', 'msedge']);
const meetingApp = (a) => a === 'zoom' || a === 'teams' || a === 'ms-teams' || /^msteams_/.test(a);
// weMuted: the guard muted it (so switching the guard off unmutes it again); test: a Mic check test is recording it
let weMuted = false, test = null;  // test: { prev } the mute it had before the test

let enabledAt = -1, enabledWas = false;
const enabled = () => {
  try { const m = fs.statSync(settingsFile).mtimeMs; if (m !== enabledAt) { enabledWas = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).ankerGuard === true; enabledAt = m; } return enabledWas; } catch { return false; }
};
const findMic = async () => (await call('audio-list', { match: '(' })).endpoints.find((e) => e.flow === 'recording' && ANKER.test(e.name));

async function tick() {
  if (busy) return; busy = true;
  try {
    if (!test && !weMuted && !enabled()) { last = null; watching = false; return; }
    const mic = await findMic();
    if (!mic) { last = null; return; }
    if (test && Date.now() > testUntil) await endTest(mic);  // the 35 s limit
    if (!enabled()) {
      // guard off: a mute it set is taken back; during a test the mic stays on
      if (!test && weMuted && mic.muted) { await call('audio-set', { id: mic.id, muted: false }); log({ kind: 'info', text: 'Anker mic unmuted (guard off)' }); }
      weMuted = false; last = null; return;
    }
    const look = (await call('mic-guard', {})).look;
    watching = look.watching === true;
    const apps = Array.isArray(look.micApps) ? look.micApps : look.chromeMic ? ['chrome'] : [];
    const browserMic = apps.some((a) => BROWSERS.has(a));
    browserCall = browserMic && (browserCall || (look.titles || []).some((t) => CALL.test(t)));
    inCall = apps.some(meetingApp) || browserCall;
    browserWaiting = browserMic && !browserCall;
    const want = !inCall && !test;  // muted unless a call or a Mic check test uses it
    if (mic.muted !== want) {
      const r = await call('audio-set', { id: mic.id, muted: want });
      if (r.muted === want && !test) log({ kind: 'info', text: want ? 'Anker mic muted (no call)' : 'Anker mic on for a call' });
      if (want && r.muted === want) weMuted = true;
      if (!want) weMuted = false;
    }
    last = want;
  } catch { /* the audio helper is restarting; next tick */ } finally { busy = false; }
}

// a test ends: with the guard on, the next check mutes it; with the guard off, it gets the mute it had before
async function endTest(mic) {
  const t = test; test = null; testUntil = 0;
  if (!t || enabled()) return;
  mic = mic || await findMic();
  if (mic && t.prev && !mic.muted) await call('audio-set', { id: mic.id, muted: true });
}

// Mic check's AnkerCamera test: unmute it now and keep it on for the test (at most 35 s); off again when it ends.
// Only the test that is running is ended (19 Oct 2026: a new test's "clear the old one" ended the new test).
async function testing(on) {
  if (on) {
    const mic = await findMic();
    if (!mic) throw new Error('the Anker camera mic is not in Windows');
    test = { prev: test ? test.prev : mic.muted }; testUntil = Date.now() + 35000;
    if (mic.muted) await call('audio-set', { id: mic.id, muted: false });
    return mic.id;
  }
  if (!test) return null;
  await endTest();
  await tick();
  return null;
}

// DeviceHub quitting during a test: the mic gets muted again (best effort)
async function shutdown() { stopped = true; clearTimeout(timer); const t = test; test = null; testUntil = 0; if (!t) return; try { const mic = await findMic(); if (mic && !mic.muted && (enabled() || t.prev)) await call('audio-set', { id: mic.id, muted: true }); } catch {} }

// when to look next (see the top); the battery saver stretches each wait (helpers/power.js)
const nextWait = () => (!enabled() && !test ? 5000 : !watching ? 2000 : browserWaiting || test ? 3000 : 60000);
let stopped = false, soon = null, again = false;
const loop = () => {
  if (stopped) return;
  if (busy) { again = true; return; }   // a look is running: one more right after it, so no change is missed
  clearTimeout(timer);
  tick().finally(() => {
    if (stopped) return;
    clearTimeout(timer);
    const wait = again ? 300 : power.every(nextWait());
    again = false;
    timer = setTimeout(loop, wait);
  });
};
// Windows changed who uses a mic: look once it settles (one change writes several values)
const onMic = () => { if (stopped) return; clearTimeout(soon); soon = setTimeout(loop, 300); };
function start(corsairCall, logFn, file) { call = corsairCall; log = logFn; settingsFile = file; stopped = false; native.onEvent('mic', onMic); loop(); }
function stop() { stopped = true; clearTimeout(timer); clearTimeout(soon); native.onEvent('mic', null); }
const state = () => ({ enabled: enabled(), inCall, muted: last, watching });
// tests: the next wait for a given state
const _test = { nextWait, set: (o) => { if ('watching' in o) watching = o.watching; if ('browserWaiting' in o) browserWaiting = o.browserWaiting; if ('settingsFile' in o) { settingsFile = o.settingsFile; enabledAt = -1; } } };
module.exports = { start, stop, state, testing, shutdown, _test };
