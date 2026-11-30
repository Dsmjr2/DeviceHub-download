// The routes for display settings, temperatures and the PC check (24 Oct 2026, docs/handoff/display-health.md), kept in
// one file so server.js carries a single line for them. Reads are GET; anything that changes a screen is a POST.
//   GET  /api/display               every screen's mode, modes, HDR, main; Night light (read only); a change waiting
//   GET  /api/display/state         a change waiting to be kept (seconds left), and the last result
//   POST /api/display/set           { screen, kind: 'mode' | 'hdr' | 'primary', value }: backed up, tested, read back
//   POST /api/display/keep | undo   keep the waiting change, or put it back now
//   POST /api/display/open-settings { page: 'display' | 'nightlight' | 'hdr' }: Windows Settings at that page
//   GET  /api/temps                 temperatures and fans, read only (helpers/pc-sensors.js)
//   GET  /api/pc-check[?fresh=1]    the PC check (helpers/pc-check.js)
//   POST /api/pc-check/open-app     { app: 'nvidia' | 'amd' }: starts the maker's app the last check found, nothing else
//   POST /api/pc-check/open-settings { page }: a Windows Settings page a check names (helpers/pc-check.js PC_SETTINGS)
//   POST /api/pc-check/fix          { id: 'power-plan' }: the high performance plan, on the person's click
//   GET  /api/startup-apps[?fresh=1] what starts with Windows (helpers/startup-apps.js; 27 Oct 2026)
//   POST /api/startup-apps/set      { id, on }: one start-up app on or off, the way Task Manager does it
//   POST /api/startup-apps/remove   { id }: a leftover entry (its program is gone) removed, backed up first
const { spawn } = require('child_process');

const SETTINGS = { display: 'ms-settings:display', nightlight: 'ms-settings:nightlight', hdr: 'ms-settings:display-advancedcolor' };
let display = null;
let lastRead = { at: 0, value: null, pending: null };
const ctl = (backups, log) => (display ||= require('./display').create({ backupDir: backups, log }));

async function handle(req, res, url, { send, readBody, backups, log = () => {} }) {
  const p = url.pathname;
  try {
    if (p === '/api/display' && req.method === 'GET') {
      // the last reading at once, read again in the background when over 15 s old (27 Oct 2026: it took ~1 s each time)
      const d = ctl(backups, log);
      const fresh = () => (lastRead.pending ||= d.read().then((v) => { lastRead = { at: Date.now(), value: v, pending: null }; return v; }, (e) => { lastRead.pending = null; throw e; }));
      if (!lastRead.value) await fresh();
      else if (Date.now() - lastRead.at > 15000) fresh().catch(() => {});
      return send(res, 200, { ...lastRead.value, ...d.state() });
    }
    if (p.startsWith('/api/display/') && req.method === 'POST') lastRead = { at: 0, value: null, pending: null };
    if (p === '/api/display/state' && req.method === 'GET') return send(res, 200, ctl(backups, log).state());
    if (p === '/api/display/set' && req.method === 'POST') {
      const { screen, kind, value } = await readBody(req);
      return send(res, 200, await ctl(backups, log).change(String(screen), String(kind), value));
    }
    if (p === '/api/display/keep' && req.method === 'POST') return send(res, 200, await ctl(backups, log).keep());
    if (p === '/api/display/undo' && req.method === 'POST') return send(res, 200, await ctl(backups, log).revert());
    if (p === '/api/display/open-settings' && req.method === 'POST') {
      const { page } = await readBody(req);
      const uri = SETTINGS[page];
      if (!uri) return send(res, 400, { error: 'unknown settings page' });
      spawn('explorer.exe', [uri], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/temps' && req.method === 'GET') return send(res, 200, await require('./pc-sensors').read());
    if (p === '/api/pc-check' && req.method === 'GET') return send(res, 200, await require('./pc-check').check(url.searchParams.has('fresh'), { screens: () => ctl(backups, log).read() }));
    if (p === '/api/pc-check/open-settings' && req.method === 'POST') {
      const { page } = await readBody(req);
      return send(res, 200, require('./pc-check').openSettings(String(page || '')));
    }
    if (p === '/api/pc-check/fix' && req.method === 'POST') {
      const { id } = await readBody(req);
      const r = await require('./pc-check').fix(String(id || ''));
      log(`[pc-check] power plan: ${r.was} -> ${r.now}`);
      return send(res, 200, r);
    }
    if (p === '/api/pc-check/open-app' && req.method === 'POST') {
      const { app } = await readBody(req);
      return send(res, 200, require('./pc-check').openApp(String(app || '')));
    }
    if (p === '/api/pc-check/open-url' && req.method === 'POST') {
      const { url: target } = await readBody(req);
      return send(res, 200, require('./pc-check').openUrl(String(target || '')));
    }
    if (p === '/api/startup-apps' && req.method === 'GET') return send(res, 200, await require('./startup-apps').list(url.searchParams.has('fresh')));
    if (p === '/api/startup-apps/set' && req.method === 'POST') {
      const { id, on } = await readBody(req);
      const r = await require('./startup-apps').set(String(id || ''), on === true);
      log(`[startup] ${r.text}${r.backup ? ` (backup ${r.backup})` : ''}`);
      return send(res, 200, r);
    }
    if (p === '/api/startup-apps/remove' && req.method === 'POST') {
      const { id } = await readBody(req);
      const r = await require('./startup-apps').remove(String(id || ''));
      log(`[startup] ${r.text}${r.backup ? ` (backup ${r.backup})` : ''}`);
      return send(res, 200, r);
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) { return send(res, 400, { error: e.message }); }
}

const handles = (p) => p === '/api/display' || p.startsWith('/api/display/') || p === '/api/temps' || p === '/api/pc-check' || p.startsWith('/api/pc-check/') || p === '/api/startup-apps' || p.startsWith('/api/startup-apps/');

module.exports = { handle, handles };
