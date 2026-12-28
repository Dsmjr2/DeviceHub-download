// One real page of the window (public/pages/*.js) in a hidden Chrome against a pretend server (27 Dec 2026): what a click
// really sends and what a failed answer leaves on screen. No DeviceHub, no devices. The page is not in demo mode, so it
// uses /api/... as it does for a person; every answer comes from `api(method, path, body)` given by the test:
// return { status, body } or a plain body; undefined = 404.
//   const p = await openPage('profiles', api, { setup: 'js run before the page shows' });
//   await p.ev('js'); await p.show(); await p.close();   p.errors: script errors; null when there is no Chrome or Edge
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { launch } from '../chrome-profile.mjs';

const PUBLIC = path.join(import.meta.dirname, '..', '..', 'public');
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json' };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openPage(name, api, { setup = '' } = {}) {
  const exe = [process.env.DEVICEHUB_CHROME || '', 'C:/Program Files/Google/Chrome/Application/chrome.exe', path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => p && fs.existsSync(p));
  if (!exe) return null;
  const html = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><div id="main"></div><div id="toasts"></div><script type="module">
import { env } from '/core/env.js';
env.api = async (p, body) => { const r = await fetch(p, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch {} if (!r.ok || j?.error) throw new Error(j?.error || r.statusText); return j; };
const core = await import('/core/devices.js');
${setup}
const page = (await import('/pages/${name}.js')).default;
window.showPage = () => { document.querySelector('#main').replaceChildren(Object.assign(page.render(), { className: 'page' })); };
location.hash = '#/${name}';
window.showPage(); window.ready = true;
</script>`;
  const srv = http.createServer((q, r) => {
    const url = new URL(q.url, 'http://x');
    if (url.pathname === '/') { r.setHeader('content-type', 'text/html'); return r.end(html); }
    if (!url.pathname.startsWith('/api/')) {
      const f = path.join(PUBLIC, decodeURIComponent(url.pathname));
      if (!f.startsWith(PUBLIC) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.statusCode = 404; return r.end(); }
      r.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream'); return r.end(fs.readFileSync(f));
    }
    let data = ''; q.on('data', (c) => { data += c; }); q.on('end', async () => {
      let out; try { out = await api(q.method, url.pathname + url.search, data ? JSON.parse(data) : undefined); } catch (e) { out = { status: 500, body: { error: e.message } }; }
      if (out === undefined) out = { status: 404, body: { error: 'not in this test' } };
      const whole = out && typeof out === 'object' && 'status' in out && 'body' in out;
      r.statusCode = whole ? out.status : 200; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(whole ? out.body : out));
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const dbg = 20000 + Math.floor(Math.random() * 20000);
  const chrome = launch(exe, ['--headless=new', `--remote-debugging-port=${dbg}`, '--no-first-run', ...(process.env.DEVICEHUB_CHROME ? ['--no-sandbox'] : []), 'about:blank']);
  let t; for (let i = 0; i < 150 && !t; i++) { try { t = (await (await fetch(`http://127.0.0.1:${dbg}/json`)).json()).find((x) => x.type === 'page'); } catch {} if (!t) await sleep(200); }
  if (!t) { srv.close(); chrome.close(); throw new Error('the hidden browser did not start'); }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
  let n = 0; const wait = new Map(), errors = [];
  ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description?.split('\n').slice(0, 2).join(' ') || d.params.exceptionDetails.text); });
  const send = (method, params = {}) => new Promise((r) => { const id = ++n; wait.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expression) => { const r = (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r?.result?.value; };
  const until = async (expression, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await ev(expression)) return true; await sleep(50); } return false; };
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${srv.address().port}/` });
  await until('window.ready === true', 15000);
  // presses the button whose name (aria-label or text) is exactly this; false when there is none
  const click = (label) => ev(`(() => { const b = [...document.querySelectorAll('#main button, #main [role=button]')].find((x) => (x.getAttribute('aria-label') || x.textContent).trim() === ${JSON.stringify(label)} || x.textContent.trim() === ${JSON.stringify(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  return { ev, until, click, errors, show: () => ev('window.showPage()'), text: () => ev(`document.querySelector('#main').innerText`), close: () => { try { ws.close(); } catch {} chrome.close(); srv.closeAllConnections?.(); srv.close(); } };
}
