// The whole update on a zip copy and on a copy tied to the download repository (27 Dec 2026; no test had ever run them
// end to end): a local page stands in for the download page, a key made here signs the releases, and the "installer"
// only writes down how it was started. Everything is in a temp folder; no network, no devices, nothing installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { signRelease } from '../helpers/sign-release.mjs';

const require = createRequire(import.meta.url);
const HERE = path.join(import.meta.dirname, '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'dh update zip-'));   // a space in the path, as in many user folders
const fails = [];
let n = 0;
const check = (ok, what) => { n++; if (!ok) fails.push(what); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const HELPERS = ['self-update.js', 'update-files.js', 'safe-write.js', 'data-dir.js', 'ps-quote.js'];
const OLD = { commit: 'a'.repeat(40), builtAt: '2026-01-01T00:00:00.000Z' };
const NEW = 'b'.repeat(40), APP = 'c'.repeat(40);

// ---- the pretend download page ----
const pages = new Map(), asked = [];
const srv = http.createServer((q, r) => { asked.push(q.url); const b = pages.get(q.url); if (!b) { r.statusCode = 404; return r.end(); } r.end(b); });
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${srv.address().port}`;
process.env.DEVICEHUB_RELEASE_URL = `${base}/rel/`;
process.env.DEVICEHUB_RAW_URL = `${base}/raw/`;
process.env.DEVICEHUB_TEST = '1';
// this PC's own git settings (line endings) must not decide the result
Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' });
// update folders go here, not into the PC's own TEMP
const TMP = path.join(T, 'tmp'); fs.mkdirSync(TMP);
process.env.TEMP = process.env.TMP = TMP;

const put = (dir, f, b) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), b); };
const MARK = path.join(T, 'installer.txt');
const installer = `param([string]$Target,[switch]$NoShortcuts,[string]$AppsKey,[switch]$Overwrite,[switch]$NoLaunch)\r\n[IO.File]::WriteAllText('${MARK.replace(/'/g, "''")}', "target=$Target|overwrite=$Overwrite|nolaunch=$NoLaunch|from=$PSScriptRoot")\r\n`;

// an installed copy (version 1) in its own folder
let made = 0;
function copy(extra = {}) {
  const root = path.join(T, `Device Hub ${++made}`);
  for (const f of HELPERS) put(root, `helpers/${f}`, fs.readFileSync(path.join(HERE, 'helpers', f)));
  put(root, 'helpers/release-public-key.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  put(root, 'release.json', JSON.stringify(OLD));
  put(root, 'app.js', 'one\n'); put(root, 'same.js', 'same\n');
  put(root, 'release-files.json', JSON.stringify({ 'app.js': sha('one\n'), 'same.js': sha('same\n') }));
  for (const [f, b] of Object.entries(extra)) put(root, f, b);
  return { root, su: createRequire(path.join(root, 'x.js'))('./helpers/self-update.js') };
}
// a signed release (version 2) on the pretend page
function publish({ checks = 'process.exit(0)', badRaw = false, badZip = false, files = true, commit = NEW } = {}) {
  pages.clear(); asked.length = 0;
  const v2 = { 'app.js': 'two\n', 'same.js': 'same\n', 'tests/check.mjs': checks, 'helpers/install.ps1': installer, 'release.json': JSON.stringify({ commit }) };
  const src = path.join(T, `src-${Math.random().toString(36).slice(2)}`);
  for (const [f, b] of Object.entries(v2)) put(path.join(src, 'DeviceHub'), f, b);
  const zip = `${src}.zip`;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${path.join(src, 'DeviceHub').replace(/'/g, "''")}' -DestinationPath '${zip.replace(/'/g, "''")}'`], { windowsHide: true });
  const z = fs.readFileSync(zip);
  const list = {};
  for (const [f, b] of Object.entries(v2)) list[f] = { h: sha(b), s: Buffer.byteLength(b), ...(f === 'release.json' ? { d: Buffer.from(b).toString('base64') } : { r: 1 }) };
  const gz = zlib.gzipSync(JSON.stringify({ commit: APP, files: list }));
  const rel = signRelease({ commit, builtAt: '2026-02-01T00:00:00.000Z', appCommit: APP, size: z.length, sha256: sha(z), version: '1.2', notes: ['One new thing'], ...(files ? { files: { size: gz.length, sha256: sha(gz) } } : {}) }, privateKey);
  pages.set('/rel/version.json', JSON.stringify(rel));
  pages.set('/rel/DeviceHub-files.json.gz', gz);
  if (badZip) z[z.length - 1] ^= 1;
  pages.set('/rel/DeviceHub-setup.zip', z);
  for (const [f, b] of Object.entries(v2)) pages.set(`/raw/${APP}/${f}`, badRaw && f === 'app.js' ? 'evil\n' : b);
}
const installed = async () => { for (let i = 0; i < 100; i++) { if (fs.existsSync(MARK)) { await sleep(100); const t = fs.readFileSync(MARK, 'utf8'); fs.rmSync(MARK); return t; } await sleep(100); } return null; };
const notInstalled = async () => { await sleep(300); return !fs.existsSync(MARK); };
const refused = async (p) => { try { await p; return null; } catch (e) { return e; } };

try {
  // ---- a zip copy: what Settings shows, then a small update ----
  publish();
  let { root, su } = copy();
  let s = await su.status();
  check(s.zip && s.behind === 1 && s.version === NEW && s.versionName === '1.2' && s.notes?.[0] === 'One new thing' && !s.blocked, `the new version is offered with its number and notes (${JSON.stringify(s)})`);
  let e = await refused(su.update({}));
  check(/no version was picked/.test(e?.message), `an update that names no version is refused (${e?.message})`);
  e = await refused(su.update({ version: 'd'.repeat(40) }));
  check(/different version came out/.test(e?.message) && !su.updating(), `another version than the one shown is refused, and nothing stays "updating" (${e?.message})`);
  let r = await su.update({ version: NEW });
  let ran = await installed();
  check(r.updated && r.installing && r.downloaded === 3 && !r.whole, `only the changed files are downloaded (${JSON.stringify(r)})`);
  check(!asked.includes('/rel/DeviceHub-setup.zip'), 'the whole zip is not fetched for a small change');
  check(ran?.includes(`target=${root}|`) && /overwrite=False/.test(ran) && /nolaunch=True/.test(ran), `the new version's installer runs on this folder, a space in its path (${ran})`);
  check(fs.readFileSync(path.join(root, 'app.js'), 'utf8') === 'one\n', 'Update itself changes no file of this copy; the installer does');

  // ---- two at once: the second is refused ----
  publish(); ({ su } = copy()); await su.status();
  const first = su.update({ version: NEW });
  e = await refused(su.update({ version: NEW }));
  check(/already running/.test(e?.message), `a second Update while one runs is refused (${e?.message})`);
  check((await su.status()).updating === true, 'the status says updating meanwhile');
  await first; await installed();

  // ---- a changed file on the download page: the whole signed zip instead ----
  publish({ badRaw: true }); ({ su } = copy()); await su.status();
  r = await su.update({ version: NEW });
  ran = await installed();
  check(r.updated && /does not match the signed list/.test(r.whole || '') && !!ran, `a wrong file falls back to the whole zip (${JSON.stringify(r)})`);

  // ---- a changed zip: nothing runs, and the error names the step ----
  publish({ badRaw: true, badZip: true }); ({ su } = copy()); await su.status();
  e = await refused(su.update({ version: NEW }));
  check(/checksum/.test(e?.message) && e.step === 'Checking the download' && await notInstalled() && !su.updating() && su.getProgress() === null, `a wrong zip is refused, and Update can be tried again (${e?.message}, ${e?.step})`);

  // ---- a version that fails its own checks ----
  publish({ checks: 'process.exit(1)' }); ({ su } = copy()); await su.status();
  e = await refused(su.update({ version: NEW }));
  check(/failed its checks; kept this one/.test(e?.message) && await notInstalled(), `a version that fails its checks is not installed (${e?.message})`);

  // ---- a file changed on this PC ----
  publish(); ({ root, su } = copy({ 'app.js': 'mine\n' }));
  s = await su.status();
  check(s.blockedFiles?.join() === 'app.js', `the changed file is named (${s.blockedFiles})`);
  e = await refused(su.update({ version: NEW }));
  check(/app\.js/.test(e?.message) && await notInstalled(), 'Update stops over it');
  r = await su.update({ version: NEW, overwrite: true });
  ran = await installed();
  check(/overwrite=True/.test(ran || '') && r.kept && fs.readFileSync(path.join(root, r.kept, 'app.js'), 'utf8') === 'mine\n', `Update anyway keeps a copy first (${r.kept}, ${ran})`);

  // ---- the version that crashed here before is not offered; an older or the same one neither ----
  publish(); ({ su } = copy({ 'data/update-failed.txt': `${NEW}\r\n` }));
  s = await su.status();
  check(s.behind === 0 && s.skipped, `the version that crashed here is skipped (${JSON.stringify(s)})`);
  publish({ commit: OLD.commit }); ({ su } = copy());
  s = await su.status();
  check(s.behind === 0 && !s.skipped, 'the same version is not an update');

  // ---- no internet ----
  pages.clear(); ({ su } = copy());
  s = await su.status();
  check(s.zip && /404/.test(s.error || ''), `an unreachable page is an error, not "up to date" (${JSON.stringify(s)})`);

  // ---- a copy tied to the download repository (git) ----
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const gitCopy = (name) => {
    const { root: from } = copy({ 'tests/check.mjs': 'process.exit(0)', '.gitignore': 'data/\nbackups/\n', 'mine.js': 'a\n', 'z.js': 'z\n' });
    fs.rmSync(path.join(from, 'release.json'));
    git(from, 'init', '-q', '-b', 'app'); git(from, 'add', '.'); git(from, 'commit', '-qm', 'v1');
    const bare = path.join(T, `${name}`, 'DeviceHub-download');
    git(T, 'clone', '-q', '--bare', from, bare);
    const pc = path.join(T, `${name} pc`);
    git(T, 'clone', '-q', bare, pc);
    put(from, 'app.js', 'two\n'); git(from, 'commit', '-qam', 'v2'); git(from, 'push', '-q', bare, 'app');
    const signed = git(from, 'rev-parse', 'HEAD');
    // something newer on the branch that nobody signed
    put(from, 'app.js', 'unsigned\n'); git(from, 'commit', '-qam', 'not signed'); git(from, 'push', '-q', bare, 'app');
    pages.clear();
    pages.set('/rel/version.json', JSON.stringify(signRelease({ commit: NEW, builtAt: '2026-02-01T00:00:00.000Z', appCommit: signed, size: 1, sha256: sha('x') }, privateKey)));
    return { pc, signed, su: createRequire(path.join(pc, 'x.js'))('./helpers/self-update.js') };
  };
  let g = gitCopy('one');
  // one file went missing (an antivirus): that is not a change made on this PC
  fs.rmSync(path.join(g.pc, 'mine.js'));
  s = await g.su.status();
  check(s.git && s.shared && s.behind === 1 && s.version === g.signed, `the signed version is offered, not the branch's newest (${JSON.stringify(s)})`);
  check(s.changed === 0 && !/your changes are kept/.test(s.latest), `one missing file is not counted as changed on this PC (${s.changed}, ${s.latest})`);
  // a change of its own and a missing file: the change kept, the file back, the signed version in
  put(g.pc, 'z.js', 'my own\n');
  s = await g.su.status();
  check(s.changed === 1, `the person's own change is counted (${s.changed})`);
  r = await g.su.update({ version: g.signed });
  const text = (f) => fs.readFileSync(path.join(g.pc, f), 'utf8').replace(/\r/g, '');
  check(r.updated && text('app.js') === 'two\n' && text('z.js') === 'my own\n' && text('mine.js') === 'a\n', `the update keeps this PC's change, puts the missing file back and takes the signed version (${JSON.stringify(r)})`);
  check(/^[0-9a-f]{40}$/.test(fs.readFileSync(path.join(g.pc, 'data', 'update-rollback.txt'), 'utf8')), 'the version before is noted for the keep-running loop');
  // both changed the same line: nothing changes; Update anyway keeps a copy
  g = gitCopy('two');
  put(g.pc, 'app.js', 'my own\n');
  const before = git(g.pc, 'rev-parse', 'HEAD');
  await g.su.status();
  e = await refused(g.su.update({ version: g.signed }));
  check(/both change app\.js/.test(e?.message) && text('app.js') === 'my own\n' && git(g.pc, 'status', '--porcelain', '--untracked-files=no') === '', `a conflict changes nothing (${e?.message}; app.js ${JSON.stringify(text('app.js'))}; ${git(g.pc, 'status', '--porcelain')})`);
  check(git(g.pc, 'rev-parse', 'HEAD~1') === before, 'the change is kept as its own commit');
  await g.su.status();
  r = await g.su.update({ version: g.signed, overwrite: true });
  const keptDir = fs.readdirSync(path.join(g.pc, 'backups')).find((d) => d.startsWith('changed-before-update-'));
  check(r.updated && text('app.js') === 'two\n' && fs.readFileSync(path.join(g.pc, 'backups', keptDir, 'app.js'), 'utf8') === 'my own\n', `Update anyway takes the new version and keeps a copy of the file`);
} catch (err) { fails.push(`threw: ${err.stack}`); }
srv.close();
await sleep(500);
try { process.chdir(os.homedir()); fs.rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
if (fails.length) { console.error(`FAIL:\n- ${fails.join('\n- ')}`); process.exit(1); }
console.log(`update-zip (a whole update, zip copy and git copy, from a local signed release): all ${n} passed`);
process.exit(0);
