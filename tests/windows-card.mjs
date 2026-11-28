// The PC page's Windows settings card, in the running DeviceHub's demo mode (26 Nov 2026; public/ui/windows-card.js,
// helpers/windows-quick.js): the card shows its five switches and the Windows pages by group, the search narrows the
// pages (also by what a page holds: "wallpaper" finds Background) and keeps its focus while the page redraws itself
// every second, a switch flipped in demo says Windows was not changed, and a page clicked in demo opens nothing.
// Demo only: nothing in Windows is read or written. Skipped, not failed, when DeviceHub is not running or no Chrome.
// Run: node tests/windows-card.mjs   (DEVICEHUB_PORT, DEVICEHUB_CHROME as in tests/pages.mjs)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.DEVICEHUB_PORT || 5577), BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { await fetch(`${BASE}/api/version`); } catch { console.log(`windows-card: skipped (DeviceHub is not running on port ${PORT})`); process.exit(0); }
const chromes = [process.env.DEVICEHUB_CHROME || '', 'C:/Program Files/Google/Chrome/Application/chrome.exe', path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
const exe = chromes.find((p) => p && fs.existsSync(p));
if (!exe) { console.log('windows-card: skipped (no Chrome or Edge found)'); process.exit(0); }
if (typeof WebSocket === 'undefined') { console.log('windows-card: skipped (this Node has no WebSocket; run with --experimental-websocket)'); process.exit(0); }

const fails = [];
const check = (ok, what) => { if (!ok) fails.push(what); };
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'devicehub-test-'));
const dbg = 9300 + Math.floor(Math.random() * 600);
const c = spawn(exe, ['--headless=new', `--remote-debugging-port=${dbg}`, `--user-data-dir=${profile}`, '--no-first-run', ...(process.env.DEVICEHUB_CHROME ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore' });
let t; for (let i = 0; i < 150 && !t; i++) { try { t = await (await fetch(`http://127.0.0.1:${dbg}/json`)).json(); } catch { await sleep(200); } }
const ws = new WebSocket(t.find((x) => x.type === 'page').webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let n = 0; const w = new Map(); const errors = [];
ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (w.has(d.id)) { w.get(d.id)(d); w.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description?.split('\n')[0]?.slice(0, 200) || d.params.exceptionDetails.text); });
const send = (method, params = {}) => new Promise((r) => { const id = ++n; w.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (e, ms = 8000) => { for (let i = 0; i < ms / 100; i++) { const v = await ev(e); if (v) return v; await sleep(100); } return null; };
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1650, height: 950, deviceScaleFactor: 1, mobile: false });

try {
  await send('Page.navigate', { url: `${BASE}/?demo#/fans` });
  const CARD = `document.querySelector('[data-windows-card]')`;
  check(await until(`!!${CARD}`), 'the PC page shows the Windows settings card');
  check(await ev(`${CARD}.querySelector('h2')?.textContent`) === 'Windows settings', 'its title');
  const titles = await ev(`[...${CARD}.querySelectorAll('.srow')].map((r) => r.textContent)`) || [];
  for (const s of ['Dark mode for apps', 'Dark mode for Windows', 'Transparency effects', 'Show file name extensions', 'Show hidden files']) check(titles.some((x) => x.includes(s)), `switch shown: ${s}`);
  const groups = await ev(`[...${CARD}.querySelectorAll('.win-pages > div > div:first-child')].map((d) => d.textContent)`) || [];
  check(['Sound', 'Display', 'Devices', 'System'].every((g) => groups.includes(g)), `pages grouped (${groups.join(', ')})`);
  check((await ev(`${CARD}.querySelectorAll('.win-pages button').length`)) >= 10, 'the Windows pages are listed as buttons');

  // search, by title and by what a page holds; it keeps focus across the page's own once-a-second redraw
  await ev(`(() => { const i = ${CARD}.querySelector('[data-windows-search]'); i.focus(); i.value = 'wallpaper'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  let shown = await ev(`[...${CARD}.querySelectorAll('.win-pages button')].map((b) => b.textContent)`);
  check(Array.isArray(shown) && shown.length === 1 && shown[0] === 'Background', `"wallpaper" finds Background (${JSON.stringify(shown)})`);
  await sleep(2500);
  check(await ev(`document.activeElement?.matches('[data-windows-search]') && document.activeElement.value === 'wallpaper'`), 'the search keeps its focus and text while the page redraws');
  shown = await ev(`[...document.querySelectorAll('[data-windows-card] .win-pages button')].map((b) => b.textContent)`);
  check(shown?.length === 1, 'the filter stays after a redraw');
  await ev(`(() => { const i = document.querySelector('[data-windows-search]'); i.value = 'zzzz'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check(/No Windows page matches/.test(await ev(`document.querySelector('[data-windows-card] .win-pages')?.textContent`) || ''), 'no match: said');
  await ev(`(() => { const i = document.querySelector('[data-windows-search]'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); })()`);

  // a switch in demo: flipped, and said Windows was not changed
  const before = await ev(`document.querySelector('[data-windows-card] [aria-label="Show file name extensions"]')?.getAttribute('aria-checked')`);
  await ev(`document.querySelector('[data-windows-card] [aria-label="Show file name extensions"]').click()`);
  check(await until(`/Demo: Windows is not changed/.test(document.querySelector('[data-windows-card]')?.textContent || '')`), 'a switch in demo: "Windows is not changed"');
  const after = await ev(`document.querySelector('[data-windows-card] [aria-label="Show file name extensions"]')?.getAttribute('aria-checked')`);
  check(before != null && after != null && before !== after, `the switch moved (${before} -> ${after})`);

  // a page in demo opens nothing
  await ev(`[...document.querySelectorAll('[data-windows-card] .win-pages button')].find((b) => b.textContent === 'Sound').click()`);
  check(await until(`/Demo: nothing is opened/.test(document.querySelector('[data-windows-card]')?.textContent || '')`), 'a page in demo: "nothing is opened"');
  check(!errors.length, `no script error (${[...new Set(errors)].join(' | ')})`);
} finally { ws.close(); c.kill(); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }

if (fails.length) { console.log(`windows-card: ${fails.length} failed`); for (const f of fails) console.log('  FAIL', f); process.exit(1); }
console.log('windows-card: all checks passed');
process.exit(0);
