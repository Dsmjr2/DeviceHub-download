// The Profiles page itself, in a hidden Chrome against a pretend server (27 Dec 2026 bug hunt; tests/lib/page-harness.mjs):
//  1. profiles changed elsewhere while the page kept its list (a setup file loaded on Backups, sync from another PC, a
//     second window): an edit changes that one profile and never writes the old list back over the others;
//  2. a list that could not be read is never taken for "no profiles": nothing is saved over the ones on disk.
import { openPage, sleep } from './lib/page-harness.mjs';

const fails = [];
let n = 0;
const check = (ok, what) => { n++; if (!ok) fails.push(what); };
const J = (x) => JSON.stringify(x);
const names = () => store.map((p) => p.name).join(',');
let store = [], broken = false, posts = 0, settingsBroken = false;
const settings = { autoSwitch: true, defaultProfile: 'Desktop' };
const mouse = (hz) => ({ mouse: { pollingRate: hz } });
const api = (method, p, body) => {
  if (p === '/api/profiles' && method === 'GET') return broken ? { status: 500, body: { error: 'profiles.json could not be read' } } : store;
  if (p === '/api/profiles') { posts++; store = body; return { ok: true }; }
  if (p === '/api/settings') { if (method === 'POST') { if (settingsBroken) return { status: 500, body: { error: 'settings.json could not be read' } }; Object.assign(settings, body); } return settings; }
  if (p.startsWith('/api/monitors') || p.startsWith('/api/processes')) return [];
  if (p.startsWith('/api/games')) return p.includes('titles') ? {} : [];
  if (p.startsWith('/api/game-mode')) return { games: [], status: null };
  return undefined;
};
// a connected mouse, so there is something to save
const setup = `core.register({ id: 'mouse', title: 'Mouse', kind: 'Mouse', async read() { return {}; } });
core.devices.mouse.status = 'connected'; core.devices.mouse.values = { pollingRate: 4000 };
await (await import('/core/autoswitch.js')).loadSettings();`;

store = [{ name: 'Desktop', color: '#fff', games: [], devices: mouse(1000) }, { name: 'Gaming', color: '#fff', games: [], devices: mouse(8000) }];
const p = await openPage('profiles', api, { setup });
if (!p) { console.log('profiles-page: skipped (no Chrome or Edge found)'); process.exit(0); }
try {
  check(await p.until(`document.querySelector('#main').innerText.includes('Gaming')`), `the profiles are listed (${await p.text()})`);

  // 1. a setup file from another PC is loaded on the Backups page; back on Profiles, "Save current" on one profile
  store = [{ name: 'Desktop', color: '#fff', games: [], devices: mouse(500) }, { name: 'Laptop', color: '#fff', games: [], devices: mouse(250) }, { name: 'Travel', color: '#fff', games: [], devices: mouse(125) }];
  await p.ev(`(() => { const r = Date.now; Date.now = () => r() + 60000; })()`);   // some time later
  await p.show(); await sleep(300);
  check(/Laptop/.test(await p.text()), 'the page shows the profiles that came in');
  await p.click('Desktop'); await sleep(100);
  check(await p.click('Save current'), 'Save current is there');
  await sleep(150);
  await p.ev(`[...document.querySelectorAll('.prof-confirm button')].find((b) => b.textContent.trim() !== 'Cancel')?.click()`);
  await sleep(500);
  check(names() === 'Desktop,Laptop,Travel', `an edit keeps the profiles that came in meanwhile (${names()})`);
  check(store[0].devices.mouse.pollingRate === 4000, `and changes the one asked for (${J(store[0])})`);

  // 2. the same without leaving the page: another window adds a profile, then this one deletes another
  store = [...store, { name: 'Other window', color: '#fff', games: [], devices: mouse(1000) }];
  await p.click('Laptop'); await sleep(100); await p.click('Delete'); await sleep(150);
  await p.ev(`[...document.querySelectorAll('.prof-confirm button')].find((b) => b.textContent.trim() !== 'Cancel')?.click()`);
  await sleep(500);
  check(names() === 'Desktop,Travel,Other window', `Delete removes only its own profile (${names()})`);

  // 3. the list cannot be read: the page says so, and a new profile does not replace the ones on disk
  broken = true; posts = 0;
  const before = J(store);
  await p.show(); await sleep(400);
  check(!/No profiles yet/.test(await p.text()), 'a list that could not be read is not shown as "No profiles yet"');
  await p.click('New profile'); await sleep(200);
  await p.ev(`(() => { const i = document.querySelector('#main [data-newname]'); if (!i) return; i.value = 'Brand new'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await p.click('Next'); await sleep(400);
  await p.ev(`[...document.querySelectorAll('#main .prof-detail button, #main .profile button')].find((b) => /^Save( profile)?$/.test(b.textContent.trim()))?.click()`);
  await sleep(500);
  check(posts === 0 && J(store) === before, `nothing is written over profiles that could not be read (${posts} saves, ${names()})`);
  check(/Not saved/.test(await p.text()), 'and the page says it was not saved');
  // read again: the same Save works, beside the others
  broken = false;
  await p.ev(`[...document.querySelectorAll('#main .prof-detail button, #main .profile button')].find((b) => /^Save( profile)?$/.test(b.textContent.trim()))?.click()`);
  await sleep(500);
  check(names() === 'Desktop,Travel,Other window,Brand new', `once it reads again, Save adds the new one (${names()})`);

  // 4. a switch the server refused goes back, instead of looking saved until the next start
  settingsBroken = true;
  await p.ev(`document.querySelector('#main [aria-label="Switch profiles when games start"]').click()`); await sleep(500);
  check(await p.ev(`document.querySelector('#main [aria-label="Switch profiles when games start"]').getAttribute('aria-checked')`) === 'true', 'a switch that was not saved goes back to what it was');
  settingsBroken = false;
  await p.ev(`document.querySelector('#main [aria-label="Switch profiles when games start"]').click()`); await sleep(500);
  check(await p.ev(`document.querySelector('#main [aria-label="Switch profiles when games start"]').getAttribute('aria-checked')`) === 'false' && settings.autoSwitch === false, 'and it can be pressed again');

  // 5. Edit is open while another window adds a game to that profile, then one with the new name is made there (28 Dec 2026)
  const save = async () => { for (const t of ['Save', 'Save changes', 'Save profile']) if (await p.click(t)) break; await sleep(500); };
  const travel = () => store.find((x) => x.name === 'Travel');
  await p.click('Travel'); await sleep(150); await p.click('Edit'); await sleep(200);
  store = store.map((x) => (x.name === 'Travel' ? { ...x, games: ['two.exe'] } : x));
  await save();
  check(!!travel()?.savedAt && J(travel().games) === '["two.exe"]', `Edit's Save keeps a game added meanwhile (${J(travel())})`);
  await p.click('Travel'); await sleep(100); await p.click('Edit'); await sleep(200);
  store = [...store, { name: 'Trips', color: '#fff', games: [], devices: mouse(125) }];
  await p.ev(`(() => { const i = [...document.querySelectorAll('#main input')].find((x) => x.value === 'Travel'); i.value = 'Trips'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(150);
  await save();
  check(names() === 'Desktop,Travel,Other window,Brand new,Trips' && /"Trips" exists/.test(await p.text()), `a name made meanwhile is refused (${names()})`);
} catch (e) { fails.push(`threw: ${e.stack}`); }
check(!p.errors.length, `script errors: ${p.errors.join(' | ')}`);
p.close();
if (fails.length) { console.error(`FAIL:\n- ${fails.join('\n- ')}`); process.exit(1); }
console.log(`profiles-page: all ${n} passed`);
process.exit(0);
