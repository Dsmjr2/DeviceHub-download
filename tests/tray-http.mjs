// The Rust tray reads DeviceHub's state with a bare HTTP request and cannot parse a chunked reply. Node answers a 1.1
// request chunked, so every read failed and the tray ended itself each minute, taking the hidden window that gets
// Windows' plug-in messages with it (16 Dec 2026). It asks with HTTP/1.0, which Node answers plain.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';

const fails = [];
let n = 0;
const check = (ok, what) => { n++; if (!ok) fails.push(what); };
const src = fs.readFileSync(new URL('../helpers/native-rs/src/tray.rs', import.meta.url), 'utf8');
check(/GET \{path\} HTTP\/1\.0/.test(src) && /POST \{path\} HTTP\/1\.0/.test(src), 'the tray asks with HTTP/1.0');
check(!/\{path\} HTTP\/1\.1/.test(src), 'no HTTP/1.1 request left in the tray');

// a reply written in pieces (as a large JSON is): chunked to 1.1, plain to 1.0
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.write('{"devices":'); res.end('[]}'); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ask = (ver) => new Promise((resolve) => {
  const s = net.connect(server.address().port, '127.0.0.1', () => s.write(`GET /api/agent/state HTTP/${ver}\r\nHost: x\r\nConnection: close\r\n\r\n`));
  let b = ''; s.on('data', (d) => { b += d; }); s.on('end', () => resolve(b.slice(b.indexOf('\r\n\r\n') + 4)));
});
const parses = (t) => { try { JSON.parse(t.trim()); return true; } catch { return false; } };
check(!parses(await ask('1.1')), 'a 1.1 reply written in pieces is chunked (what broke the tray)');
check(parses(await ask('1.0')), 'a 1.0 reply is plain JSON the tray can read');
server.close();

if (fails.length) { console.error('FAIL:', fails.join('; ')); process.exit(1); }
console.log(`tray-http (the tray reads DeviceHub's state with HTTP/1.0, never a chunked reply): all ${n} passed`);
