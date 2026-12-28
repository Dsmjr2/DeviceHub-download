// Offline test (27 Dec 2026 bug hunt, the window's pages): what a refused or failed answer leaves on screen, in a hidden
// Chrome against a pretend server (tests/lib/page-harness.mjs). No DeviceHub, no devices.
import { openPage, sleep } from './lib/page-harness.mjs';

const fails = []; let n = 0;
const check = (ok, what) => { n++; if (!ok) fails.push(what); };
const down = { status: 500, body: { error: 'down' } };
const state = { up: false, games: [{ id: 'a', name: 'Valorant', exes: ['valorant.exe'], setup: {} }], stages: Array(10).fill(0), refuse: false, pending: null, ended: false };
const eqNow = () => ({ engine: 'eqapo', speakers: [{ guid: 'g', name: 'IPS', on: true, stages: [...state.stages], curve: null }], speakerStarts: { Flat: Array(10).fill(0) }, micStarts: {} });
const screens = [{ screen: 'D1', id: 'M1', name: 'IPS', primary: true, width: 1920, height: 1080, hz: 144, hdr: { supported: false }, resolutions: [{ width: 1920, height: 1080, rates: [144, 60] }] }];
const api = async (method, url, body) => {
  if (url === '/api/game-mode') { if (!state.up) return down; if (method === 'POST') state.games = body.games; return { games: state.games, status: null }; }
  if (url === '/api/setups' || url === '/api/backups') return state.up ? [] : down;
  if (url === '/api/pointer') return state.up ? { ok: true, speed: 10, precision: false, scrollLines: 3, doubleClick: 500 } : down;
  if (url === '/api/eq/extras') { await sleep(60); if (state.refuse) return { status: 400, body: { error: 'refused' } }; state.stages = body.speaker.stages; return eqNow(); }
  if (url === '/api/display') return { nightLight: false, last: null, screens, pending: state.pending };
  if (url === '/api/display/state') return { pending: state.pending, last: state.pending ? null : { ok: true, text: 'IPS: changed back.' } };
  if (url === '/api/settings') return {};
  return undefined;
};

const p = await openPage('backups', api);
if (!p) { console.log('window-hunt: no Chrome or Edge on this PC, skipped'); process.exit(0); }
try {
  const text = () => p.ev("document.querySelector('#main').textContent");
  const until = async (js, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await p.ev(js)) return true; await sleep(50); } return false; };

  // Backups said "None yet." when the list could not be read
  check(await until("/Not read: /.test(document.querySelector('#main').textContent)"), 'Backups says the list was not read');
  check(!/None yet/.test(await text()), 'and not "None yet"');

  // Game mode: a failed read was an empty list, and the next game added was saved over all the others
  await p.ev("(async () => { const m = await import('/pages/game-mode-card.js'); location.hash = '#/profiles'; window.draw = () => document.querySelector('#main').replaceChildren(m.gameModeCard(window.draw)); window.draw(); })()");
  check(await until("/Games not read/.test(document.querySelector('#main').textContent)"), 'Game mode says its games were not read');
  check(!/Add a game/.test(await text()), 'and offers no Add');
  state.up = true;
  check(await until("/Valorant/.test(document.querySelector('#main').textContent) && /Add a game/.test(document.querySelector('#main').textContent)", 9000), 'it reads them again by itself');
  check(state.games.length === 1, 'the saved list was never touched');

  // Windows pointer: one failed read stayed until the window was reloaded
  state.up = false;
  await p.ev("(async () => { const m = await import('/ui/pointer-card.js'); window.draw = () => document.querySelector('#main').replaceChildren(m.pointerCard(window.draw)); window.draw(); })()");
  check(await until("/Not read/.test(document.querySelector('#main').textContent)"), 'the pointer card says it was not read');
  state.up = true; await sleep(3100); await p.ev('window.draw()');
  check(await until("/Pointer speed/.test(document.querySelector('#main').textContent)"), 'opened again, it is read again');

  // a speaker's EQ: each band wiped the one before it
  const move = (i, v) => p.ev(`(async () => { const r = document.querySelectorAll('#main .eq-band input[type=range]')[${i}]; for (const x of [${v / 2}, ${v}]) { r.value = x; r.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((z) => setTimeout(z, 30)); } r.dispatchEvent(new Event('change', { bubbles: true })); dispatchEvent(new PointerEvent('pointerup')); })()`);
  const shown = () => p.ev("[...document.querySelectorAll('#main .eq-band input[type=range]')].map((x) => Number(x.value)).join()");
  await p.ev(`(async () => { const m = await import('/pages/speakers.js'); window.shared = ${JSON.stringify(eqNow())}; window.draw = () => document.querySelector('#main').replaceChildren(m.speakerSection('g', window.draw, window.shared, (r) => { window.shared = r; })); window.draw(); })()`);
  await move(2, 8); await sleep(300); await move(6, 6); await sleep(300);
  check(state.stages.join() === '0,0,8,0,0,0,6,0,0,0', `both bands are saved (${state.stages})`);
  await p.ev('window.draw()'); check(await shown() === '0,0,8,0,0,0,6,0,0,0', `and shown after a redraw (${await shown()})`);
  await move(9, 4); await move(0, -4); await sleep(400);
  check(state.stages.join() === '-4,0,8,0,0,0,6,0,0,4', `two bands moved before the first answer (${state.stages})`);
  state.refuse = true; await move(4, 10); await sleep(400);
  check(await shown() === '-4,0,8,0,0,0,6,0,0,4', `a refused band goes back (${await shown()})`);
  state.refuse = false;

  // a color or a button the device refused stayed on screen
  await p.ev(`(async () => { const c = await import('/ui/controls.js'); window.sent = []; const no = async (x) => { window.sent.push(x); await 0; if (window.no) throw new Error('refused'); };
    window.no = true; document.querySelector('#main').replaceChildren(c.colorRow({ value: '#ff0000', label: 'Color', onCommit: no }), c.remapSelect({ value: 'back', targets: [{ value: 'back', label: 'Back' }, { value: 'copy', label: 'Copy' }], label: 'Side', onCommit: no })); })()`);
  const look = () => p.ev("document.querySelector('#main .hexbox').value + ' ' + (document.querySelector('#main .theme-swatch.sel')?.dataset.hex || 'none') + ' ' + document.querySelector('#main .kind-select').value");
  const both = (hex, to) => p.ev(`(async () => { document.querySelector('#main .theme-swatch[data-hex="${hex}"]').click(); const s = document.querySelector('#main .kind-select'); s.value = '${to}'; s.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 50)); })()`);
  await both('#0000ff', 'copy'); check(await look() === '#ff0000 #ff0000 back', `refused: both show what the device has (${await look()})`);
  await p.ev('window.no = false'); await both('#0000ff', 'copy'); check(await look() === '#0000ff #0000ff copy', `taken: both show the new one (${await look()})`);
  await both('#ff0000', 'back'); check(await look() === '#ff0000 #ff0000 back' && await p.ev('window.sent.length') === 6, 'and the first choice can be picked again');

  // "Keep this?" froze when the page was left and opened again
  state.pending = { screen: 'D1', name: 'IPS', text: 'IPS at 144 Hz', secondsLeft: 14 };
  await p.ev("(async () => { const m = await import('/ui/display-settings.js'); window.ds = m; location.hash = '#/monitors'; window.draw = () => { const b = m.displayBlock({ id: 'M1', screen: 'D1' }, window.draw); document.querySelector('#main').replaceChildren(...(b ? [b] : [])); }; window.draw(); })()");
  check(await until("/changes back in 14 s/.test(document.querySelector('#main').textContent)"), 'the question shows');
  await p.ev("location.hash = '#/fans'; document.querySelector('#main').textContent = 'another page'"); state.pending = { ...state.pending, secondsLeft: 9 }; await sleep(2300);
  check(await text() === 'another page', 'nothing is drawn over the page opened meanwhile');
  await p.ev("location.hash = '#/monitors'; window.draw()");
  check(/changes back in 9 s/.test(await text()), 'back on the page the countdown goes on');
  await p.ev("location.hash = '#/fans'; document.querySelector('#main').textContent = 'another page'"); state.pending = null; await sleep(2300);
  check(await p.ev('window.ds.displayWaiting()') === false, 'over while away: nothing waits any more');
  check(await text() === 'another page', 'still nothing drawn over the other page');

  check(!p.errors.length, `no script errors (${p.errors.join(' | ')})`);
} catch (e) { fails.push(`threw: ${e.stack}`); } finally { await p.close(); }
if (fails.length) { console.error(`window-hunt FAILED:\n- ${fails.join('\n- ')}`); process.exit(1); }
console.log(`window-hunt (refused and failed answers on the window's pages): all ${n} passed`);
process.exit(0);
