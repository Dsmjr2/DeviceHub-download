// DeviceHub updating itself from its private GitHub repository (19 Oct 2026, Shawn: get the changes made on the PC to
// the laptop quickly). Settings shows how many new changes there are; Update pulls them (fast-forward only, so nothing
// local is ever merged or overwritten) and DeviceHub restarts with them. Only DeviceHub's own code changes: its data
// (backups, settings, presets, history) and the bundled Node are outside git (.gitignore).
// Safe updates (20 Oct 2026): the new code is checked (tests/check.mjs) before DeviceHub restarts with it, and goes
// straight back to the old version if the check fails. update-rollback.txt holds the old version until the new one
// has run well for a minute (server.js clears it); if the new version crashes on start before then, the keep-running
// loop (helpers/keep-running.bat) goes back to the old version by itself.
const { execFile } = require('child_process');
const fs = require('fs');
const { writeAtomic } = require('./safe-write');  // crash-proof saving (helpers/safe-write.js)
const path = require('path');
const { psQuote } = require('./ps-quote');   // a PowerShell single-quoted value

const ROOT = path.join(__dirname, '..');
// update-rollback.txt and update-failed.txt are this PC's own, in data\ (27 Oct 2026, helpers/data-dir.js);
// release.json and release-files.json came with the version and stay beside the app
const { dataFile } = require('./data-dir');
const git = (args, timeout = 30000) => new Promise((resolve, reject) => {
  execFile('git', args, { cwd: ROOT, windowsHide: true, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } }, (e, out, err) => (e ? reject(new Error((err || e.message).trim().split('\n').pop())) : resolve(out.trim())));
});

// ---- copies installed from the zip (21 Oct 2026): no git, so they update from the published release ----
// The release (github.com/Dsmjr2/DeviceHub-download, made by helpers/make-installer.ps1) carries version.json: the
// version (commit), its size and SHA-256. The copy's own release.json says which version it is. Update downloads the
// zip, checks its size and SHA-256, unpacks it, runs the new version's own checks (tests/check.mjs), and only then
// runs its installer over this copy (helpers/install.ps1: quits DeviceHub, copies, keeps this PC's data, builds the
// device helper, starts it again). Any failure before the installer leaves this copy exactly as it was.
const RELEASE = process.env.DEVICEHUB_RELEASE_URL || 'https://github.com/Dsmjr2/DeviceHub-download/releases/latest/download/';  // a test points it at a local copy
const mine = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'release.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
// A release is believed only when its publisher signed it (21 Oct 2026, security review): version.json carries an
// Ed25519 signature over its version, size and SHA-256 (helpers/sign-release.mjs, with a key that lives only on the
// publishing PC), checked here with the public key this copy carries. So someone who got into the GitHub account could
// not hand out an update: an unsigned or altered one is refused, and a merging copy merges only the signed version.
const PUBLIC_KEY = path.join(ROOT, 'helpers', 'release-public-key.pem');
const releasePayload = (v) => JSON.stringify([v.commit, v.builtAt, v.appCommit ?? null, v.size, v.sha256]);
// (27 Oct 2026, readable versions) the version number and what's new have a second signature over everything
// (helpers/sign-release.mjs payload2); `signature` stays as it was, so copies from before still accept the file
const releasePayload2 = (v) => JSON.stringify([v.commit, v.builtAt, v.appCommit ?? null, v.size, v.sha256, v.version ?? null, v.notes ?? null]);
// (27 Oct 2026, smaller updates) the file list's size and SHA-256 (helpers/update-files.js), signed by `signature3`
const releasePayload3 = (v) => JSON.stringify([v.commit, v.builtAt, v.appCommit ?? null, v.size, v.sha256, v.version ?? null, v.notes ?? null, v.files?.size ?? null, v.files?.sha256 ?? null]);
// true when v is signed by this key: `signature` always, `signature2` too when v carries a version or notes, and
// `signature3` when it carries a file list
function verifyRelease(v, keyPem) {
  const crypto = require('crypto');
  try {
    const key = crypto.createPublicKey(keyPem);
    if (!v?.signature || !crypto.verify(null, Buffer.from(releasePayload(v)), key, Buffer.from(v.signature, 'base64'))) return false;
    if ((v.version != null || v.notes != null) && !(v.signature2 && crypto.verify(null, Buffer.from(releasePayload2(v)), key, Buffer.from(v.signature2, 'base64')))) return false;
    if (v.files == null) return true;
    return !!v.signature3 && crypto.verify(null, Buffer.from(releasePayload3(v)), key, Buffer.from(v.signature3, 'base64'));
  } catch { return false; }
}
// (5 Nov 2026, security audit) a copy without the publisher's public key refuses every update instead of believing an
// unsigned one, as the library update already does (helpers/library-updates.mjs); keyFile is for the test only
const KEY_MISSING = 'the publisher\'s public key (helpers/release-public-key.pem) is missing or unreadable, so no update is believed; install DeviceHub again to get it back';
async function releaseInfo(keyFile = PUBLIC_KEY) {
  let pem;
  try { pem = fs.readFileSync(keyFile); if (!pem.length) throw new Error('empty'); } catch { throw Object.assign(new Error(KEY_MISSING), { keyMissing: true }); }
  const r = await fetch(RELEASE + 'version.json', { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`the download page answered ${r.status}`);
  const v = await r.json();
  if (!verifyRelease(v, pem)) throw new Error('the update is not signed by DeviceHub\'s publisher; not used');
  return v;
}
// (5 Nov 2026, security audit) the signed app commit is a whole 40-character id: a short one could be matched by a
// different commit pushed to the download repository, and git would merge that one
const fullCommit = (c) => typeof c === 'string' && /^[0-9a-f]{40}$/.test(c);
// the readable version of a release or of this copy (helpers/release-notes.mjs): "1.5" and up to 5 short lines
const MAX_NOTES = 5;
const versionName = (v) => (typeof v === 'string' && /^\d{1,4}\.\d{1,6}$/.test(v) ? v : undefined);
const notesOf = (n) => (Array.isArray(n) ? n.filter((x) => typeof x === 'string' && x.trim()).slice(0, MAX_NOTES).map((x) => x.trim().slice(0, 120)) : []);
// this copy's own version number (helpers/published-version.json, in every copy made since 27 Oct 2026)
const ownVersion = (root = ROOT) => { try { return versionName(JSON.parse(fs.readFileSync(path.join(root, 'helpers', 'published-version.json'), 'utf8').replace(/^\uFEFF/, '')).version); } catch { return undefined; } };
const named = (rel) => (versionName(rel?.version) ? { versionName: rel.version, notes: notesOf(rel.notes) } : {});
// app files changed on this PC since it was installed (release-files.json: each file's SHA-256 then): an update
// would undo them, so it is not offered over them (21 Oct 2026)
// A file that matches any version DeviceHub ever shipped (release-history.json, helpers/release-history.mjs: every
// committed version, LF and CRLF) was not changed on this PC: an update that stopped halfway, or an older install, left
// it (23 Oct 2026, a friend's PC was held back by public/style.css that nobody had changed).
function changedFiles(root = ROOT) {
  let prints; try { prints = JSON.parse(fs.readFileSync(path.join(root, 'release-files.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return []; }
  if (!prints || typeof prints !== 'object' || Array.isArray(prints)) return [];
  let shipped = {}; try { const raw = JSON.parse(fs.readFileSync(path.join(root, 'release-history.json'), 'utf8').replace(/^\uFEFF/, '')); if (raw && typeof raw === 'object' && !Array.isArray(raw)) shipped = raw; } catch {}
  const crypto = require('crypto');
  // helpers/bin is built output (the pre-built helper, rebuilt here if its sources change; helpers/native.js): an
  // update always replaces it, so it is never "changed on this PC" (22 Oct 2026, docs/handoff/prebuilt-helper.md)
  return Object.entries(prints).filter(([f]) => !f.startsWith('helpers/bin/') && !f.startsWith('helpers/native-rs/target/')).filter(([f, h]) => {
    // a missing file holds no change to keep (1 Nov 2026, a new-setup audit; helpers/install.ps1 the same)
    if (!fs.existsSync(path.join(root, f))) return false;
    let now; try { now = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex'); } catch { return true; }
    return now !== h && !(shipped[f] || []).includes(now.slice(0, 16));
  }).map(([f]) => f);
}
// No dead end for someone without Claude: Update anyway keeps a copy of each changed file first (backups\changed-before-
// update-<time>\), then installs the new version over it (23 Oct 2026)
const blockedText = (c) => `${c.length} of DeviceHub's files ${c.length === 1 ? 'was' : 'were'} changed on this PC (${c.slice(0, 4).join(', ')}${c.length > 4 ? ', …' : ''}). Update anyway keeps a copy of ${c.length === 1 ? 'it' : 'them'} in backups first.`;
function keepChanged(files, root = ROOT) {
  const dir = path.join(root, 'backups', `changed-before-update-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  for (const f of files) {
    const from = path.join(root, f);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(from, path.join(dir, f));
  }
  return dir;
}

// the version keep-running.bat wrote as crashed on start (update-failed.txt: the HEAD it rolled back from) is the one
// on offer now. On a PC with its own changes that HEAD is the merge commit Update made on top of the signed version
// (15 Nov 2026 bug hunt: the crashing version was offered again at every start), so a HEAD that holds it counts too.
async function crashedHere(failed, target, g = git) {
  if (!failed || !target) return false;
  if (failed === target) return true;
  if (!/^[0-9a-f]{40}$/i.test(failed)) return false;
  return g(['merge-base', '--is-ancestor', target, failed]).then(() => true, () => false);
}

async function zipStatus() {
  const own = mine();
  if (!own) return { git: false, zip: false };
  try {
    const rel = await releaseInfo();
    let failed = null; try { failed = fs.readFileSync(dataFile('update-failed.txt', ROOT), 'utf8').trim(); } catch {}
    const newer = rel.commit && rel.commit !== own.commit && rel.builtAt > own.builtAt && failed !== rel.commit;
    const blocked = newer ? changedFiles() : [];
    // version, versionAt: the signed version's id and date (the update pop-up, helpers/update-notice.mjs); versionName,
    // notes: its number and what's new; current: this copy's own number (27 Oct 2026)
    return { git: false, zip: true, current: ownVersion(), ...(newer ? named(rel) : {}), behind: newer ? 1 : 0, blocked: blocked.length ? blockedText(blocked) : undefined, blockedFiles: blocked.length ? blocked : undefined, latest: newer ? `a new version from ${new Date(rel.builtAt).toLocaleDateString()}` : null, at: own.builtAt, skipped: failed === rel.commit ? 'the newest version' : undefined, version: newer ? rel.commit : undefined, versionAt: newer ? rel.builtAt : undefined };
  } catch (e) { return { git: false, zip: true, error: e.message, ...(e.keyMissing ? { keyMissing: true } : {}) }; }
}
// How far an update has got (21 Oct 2026, for Settings' loading bar): the step in words and, while downloading, a
// percentage (null = a step whose length is not known). GET /api/self-update/progress.
// n, of: which of the update's named steps it is (12 Dec 2026: "Step 2 of 5", and the step an update stopped at)
let progress = null, flow = null;
const FLOWS = {
  zip: [/^(Looking|Checking) for the new version|^Keeping a copy/, /^Downloading|^Checking what changed|^Putting the new version together/, /^Checking the download|^Unpacking/, /^Checking the new version|^Checking the files/, /^Installing/],
  git: [/^(Looking|Checking) for the new version/, /^Getting the new changes|^Keeping|^Bringing them together/, /^Checking the new version/, /^Restarting/],
};
const step = (text, pct = null) => {
  const steps = FLOWS[flow] || null;
  const i = steps ? steps.findIndex((re) => re.test(text)) : /^(Looking|Checking) for the new version/.test(text) ? 0 : -1;
  progress = { text, pct, at: Date.now(), ...(i >= 0 ? { n: i + 1, ...(steps ? { of: steps.length } : {}) } : {}) };
};
const getProgress = () => progress;
// a program run without stopping DeviceHub meanwhile (spawnSync held the whole server, the loading bar too)
const runAsync = (cmd, args, opts) => new Promise((resolve) => execFile(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 8 << 20, ...opts }, (e, stdout, stderr) => resolve({ status: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout, stderr })));

const DIFFERENT = 'a different version came out since you looked; press Check to see it, then Update';
async function zipUpdate({ overwrite = false, version = null } = {}) {
  step('Checking for the new version');
  const own = mine(), rel = await releaseInfo();
  if (!own) throw new Error('this copy does not know its version');
  if (!(rel.commit !== own.commit && rel.builtAt > own.builtAt)) return { updated: false };
  if (version && rel.commit !== version) throw new Error(DIFFERENT);
  const changed = changedFiles();
  if (changed.length && !overwrite) throw new Error(blockedText(changed));
  let kept = null;
  if (changed.length) { step('Keeping a copy of the changed files'); kept = keepChanged(changed); }
  const crypto = require('crypto'), os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devicehub-update-'));
  const zip = path.join(dir, 'DeviceHub-setup.zip');
  const ps = (cmd, ms) => runAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { timeout: ms });
  let src = path.join(dir, 'DeviceHub'), small = null, whole = null, manifest = null;
  // the signed file list: what changed, and the check of the staged files right before they are run (installFrom)
  if (rel.files) { try { manifest = await fileList(rel); } catch (e) { whole = e.message; } }
  // only the changed files when the release lists them (helpers/update-files.js); else, or if that fails, the whole zip
  if (manifest && rel.appCommit) {
    try { small = await changedOnly(manifest, src); }
    catch (e) { small = null; whole = e.message; fs.rmSync(src, { recursive: true, force: true }); }
  }
  if (!small) await wholeZip(rel, zip, dir, src, ps);
  return { ...(await installFrom(src, dir, rel, kept, small, manifest)), ...(whole ? { whole } : {}) };
}
async function fileList(rel) {
  const crypto = require('crypto'), uf = require('./update-files');
  const r = await fetch(RELEASE + 'DeviceHub-files.json.gz', { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`the file list answered ${r.status}`);
  const gz = Buffer.from(await r.arrayBuffer());
  if (gz.length !== rel.files.size || crypto.createHash('sha256').update(gz).digest('hex') !== rel.files.sha256) throw new Error('the file list fails its checksum');
  return uf.parseManifest(gz);
}
// the signed file list, then only the files that changed (helpers/update-files.js)
async function changedOnly(manifest, dest) {
  const uf = require('./update-files');
  step('Checking what changed');
  return uf.stage({ manifest, root: ROOT, dest, onProgress: (n, of) => step(of ? `Downloading ${of} changed file${of === 1 ? '' : 's'}` : 'Putting the new version together', of ? Math.round((n / of) * 100) : null) });
}
async function wholeZip(rel, zip, dir, src, ps) {
  const crypto = require('crypto');
  step('Downloading', 0);
  const r = await fetch(RELEASE + 'DeviceHub-setup.zip', { signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!r.ok) throw new Error(`the download failed (${r.status})`);
  // read in pieces, so the bar moves as it arrives
  const parts = []; let got = 0;
  for await (const chunk of r.body) { parts.push(chunk); got += chunk.length; step('Downloading', Math.min(100, Math.round((got / rel.size) * 100))); }
  const buf = Buffer.concat(parts);
  step('Checking the download');
  if (buf.length !== rel.size) throw new Error(`the download is ${buf.length} bytes, not ${rel.size}; nothing was changed`);
  if (crypto.createHash('sha256').update(buf).digest('hex') !== rel.sha256) throw new Error('the download fails its checksum; nothing changed');
  fs.writeFileSync(zip, buf);
  step('Unpacking');
  const x = await ps(`Expand-Archive -LiteralPath ${psQuote(zip)} -DestinationPath ${psQuote(dir)} -Force`, 5 * 60 * 1000);
  if (x.status !== 0 || !fs.existsSync(path.join(src, 'helpers', 'install.ps1'))) throw new Error('the download could not be unpacked; nothing changed');
}
async function installFrom(src, dir, rel, kept, small, manifest = null) {
  if (!fs.existsSync(path.join(src, 'helpers', 'install.ps1'))) throw new Error('the new version is missing its installer; nothing changed');
  // every staged file against the signed list, right before anything in it is run (update-files.js verifyStaged)
  const sure = () => {
    if (!manifest) return;
    try { require('./update-files').verifyStaged({ manifest, dest: src, root: ROOT }); }
    catch (e) { throw new Error(`${e.message}; nothing changed`); }
  };
  step('Checking the files');
  sure();
  // the new version checks itself before it is installed
  step('Checking the new version');
  const check = path.join(src, 'tests', 'check.mjs');
  if (fs.existsSync(check)) {
    const c = await runAsync(process.execPath, [check], { cwd: src, timeout: 120000 });
    if (c.status !== 0) throw new Error('the new version failed its checks; kept this one');
  }
  sure();   // again: its own checks ran for a while
  // its installer replaces this copy (it quits this DeviceHub first and starts the new one); run on its own, outside
  // this folder, with no new shortcuts.
  const { spawn } = require('child_process');
  // the Windows Apps entry this copy was installed under (DeviceHub, or a test install's own name) stays the same
  let key = 'DeviceHub';
  try {
    const out = require('child_process').execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/v', 'InstallLocation'], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
    let cur = null;
    for (const l of out.split(/\r?\n/)) {
      if (/^HKEY_/.test(l)) cur = l.split('\\').pop().trim();
      else if (/InstallLocation\s+REG_SZ\s+/.test(l) && path.resolve(l.split(/REG_SZ\s+/)[1].trim()).toLowerCase() === path.resolve(ROOT).toLowerCase()) key = cur;
    }
  } catch {}
  // a test copy (DEVICEHUB_TEST=1) is not started again by the installer: it would start on the real port
  // Started through Start-Process, so it is not Node's own child: Windows ends the programs Node starts when Node ends,
  // and the installer ends this DeviceHub (21 Oct 2026: it ended itself with it, halfway, and the copy stayed stopped).
  // Its output goes to install.log in the download folder.
  const q = (s) => `"${s}"`;
  const inner = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', q(path.join(src, 'helpers', 'install.ps1')), '-Target', q(ROOT), '-NoShortcuts', '-AppsKey', q(key), ...(kept ? ['-Overwrite'] : []), ...(process.env.DEVICEHUB_TEST === '1' ? ['-NoLaunch'] : [])].join(' ');
  const sq = psQuote;
  const launcher = `Start-Process -FilePath powershell.exe -WindowStyle Hidden -WorkingDirectory ${sq(dir)} -RedirectStandardOutput ${sq(path.join(dir, 'install.log'))} -ArgumentList ${sq(inner)}`;
  const p = spawn('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(launcher, 'utf16le').toString('base64')], { cwd: dir, stdio: 'ignore', windowsHide: true });
  p.on('error', () => {});
  step('Installing; DeviceHub restarts by itself');
  return { updated: true, installing: true, count: 1, latest: `version from ${new Date(rel.builtAt).toLocaleDateString()}`, ...(small ? { downloaded: small.downloaded, downloadedBytes: small.bytes } : {}), ...(kept ? { kept: path.relative(ROOT, kept) } : {}) };
}

// The last answer, so Update right after Settings showed it does not ask GitHub again (23 Oct 2026, Shawn: "make the
// updates work faster"): an update used to fetch up to three times (Settings' check, Update's own check, then pull).
let last = { at: 0, value: null };
const FRESH_MS = 60000;
// (15 Nov 2026 bug hunt) while an update runs, the status is "updating": read from git mid-merge it said "Up to date"
// for an update that could still fail (the window had reloaded and lost the update's own answer)
let running = null;
const updating = () => !!running || !!progress;
async function status() {
  if (running) return { updating: true, progress };
  const value = await statusNow();
  last = { at: Date.now(), value };
  return value;
}
async function statusNow() {
  try { if ((await git(['rev-parse', '--is-inside-work-tree'], 8000)) !== 'true') throw new Error(); } catch { return zipStatus(); }
  try {
    await git(['fetch', '--quiet', 'origin'], 30000);
    // a copy installed on someone's PC, tied to the public download repository: its updates merge (mergeUpdate), and
    // it follows the signed release, never whatever is newest on the branch (releaseInfo checks the signature)
    const shared = /DeviceHub-download/.test(await git(['remote', 'get-url', 'origin']).catch(() => ''));
    let target = '@{u}', behind, rel = null;
    if (shared) {
      // a lost public key comes back from this copy's own checkout first (never from the download repository)
      if (!fs.existsSync(PUBLIC_KEY)) await git(['checkout', 'HEAD', '--', 'helpers/release-public-key.pem']).catch(() => {});
      rel = await releaseInfo();
      const signed = rel.appCommit;
      if (!fullCommit(signed)) behind = 0;
      else {
        await git(['cat-file', '-e', `${signed}^{commit}`]).catch(() => git(['fetch', '--quiet', 'origin', signed], 30000));
        target = await git(['rev-parse', `${signed}^{commit}`]);
        behind = (await git(['merge-base', '--is-ancestor', target, 'HEAD']).then(() => true, () => false)) ? 0 : Number(await git(['rev-list', '--count', `HEAD..${target}`])) || 1;
      }
    } else behind = Number(await git(['rev-list', '--count', 'HEAD..@{u}'])) || 0;
    // a missing file is not a change (Update puts it back, mergeUpdate; 1 Nov 2026). git() trims its answer, which took
    // the first line's leading space, so one missing file did count (27 Dec 2026): the space is put back
    const changed = (await git(['status', '--porcelain', '--untracked-files=no'])).replace(/^([MADRCTU]) (?! )/, ' $1 ').split('\n').filter((l) => l && !/^( D|D |DD) /.test(l)).length;
    const latest = behind ? await git(['log', '-1', '--format=%s', target]) : null;
    const at = await git(['log', '-1', '--format=%cI', 'HEAD']);
    // the newest version already crashed on start here once (helpers/keep-running.bat wrote update-failed.txt): not
    // offered again; a newer one (a fix) is
    let failed = null; try { failed = fs.readFileSync(dataFile('update-failed.txt', ROOT), 'utf8').trim(); } catch {}
    const versionAt = shared && behind ? await git(['log', '-1', '--format=%cI', target]) : undefined;
    const shownLatest = shared && behind ? `a new version from ${new Date(versionAt).toLocaleDateString()}${changed ? '; your changes are kept' : ''}` : latest;
    if (failed && behind && (await crashedHere(failed, await git(['rev-parse', target])))) return { git: true, shared, behind: 0, changed, latest: null, at, skipped: shownLatest };
    // the files this PC changed since the published version it last took (committed or not): Update brings them
    // together with the new version
    let localFiles;
    if (shared && behind) {
      try {
        const base = await git(['merge-base', 'HEAD', target]);
        const names = async (args) => (await git(['diff', '--name-only', ...args])).split(/\r?\n/);
        localFiles = [...new Set([...(await names([base, 'HEAD'])), ...(await names(['HEAD']))].map((f) => f.trim()).filter(Boolean))];
      } catch { localFiles = changed ? ['(could not tell which)'] : []; }
    }
    return { git: true, shared, behind, changed, latest: shownLatest, at, target, current: ownVersion(), ...(shared && behind ? { version: target, versionAt, localFiles, ...named(rel) } : {}) };
  } catch (e) { return { git: true, error: e.message, ...(e.keyMissing ? { keyMissing: true } : {}) }; }
}

// pulls the new changes; the caller restarts DeviceHub afterwards
// one at a time: a second Update while one runs is refused
function update(opts = {}) {
  if (running) return Promise.reject(new Error('an update is already running'));
  flow = null;
  step('Looking for the new version');
  // a failed update says which step it stopped at; this copy is unchanged (every step before the install undoes itself)
  running = updateSteps(opts).catch((e) => { const at = progress?.text; progress = null; throw Object.assign(e, { step: at, current: ownVersion() }); }).finally(() => { running = null; });
  return running;
}
async function updateSteps(opts = {}) {
  // the status Settings just showed (under a minute old, nothing failed) is used as it is; else asked again
  const recent = last.value && !last.value.error && Date.now() - last.at < FRESH_MS;
  const s = recent ? last.value : await status();
  last = { at: 0, value: null };   // an update is never planned from the same answer twice
  flow = s.zip ? 'zip' : 'git';
  // exactly the version the person was shown (12 Dec 2026): Update names it, and a published copy installs no other.
  // A newer one that came out since is shown first (Check), never installed unseen.
  if (opts.version != null && !fullCommit(opts.version)) throw new Error('that is not a version; press Check, then Update');
  if ((s.zip || s.shared) && s.behind && !s.error) {
    if (!opts.version) throw new Error('no version was picked; press Check, then Update');
    if (s.version !== opts.version) throw new Error(DIFFERENT);
  }
  if (s.zip) return zipUpdate(opts);
  if (!s.git) throw new Error('this copy of DeviceHub is not connected to GitHub');
  if (s.error) throw new Error(s.error);
  if (s.shared) return mergeUpdate(s, opts);
  if (!s.behind) return { updated: false };
  // files changed on this PC and not committed (24 Oct 2026, Shawn's own PC: "34 file(s) were changed", work in progress
  // in that folder): the update goes ahead when none of them is in the new changes (git moves forward around them and
  // they stay as they are); when some are, nothing changes and those files are named
  if (s.changed) {
    const list = async (args) => (await git(['diff', '--name-only', ...args])).split(/\r?\n/).map((f) => f.trim()).filter(Boolean);
    const mine = new Set(await list(['HEAD']));
    const both = (await list(['HEAD', '@{u}'])).filter((f) => mine.has(f));
    if (both.length) throw new Error(`${both.length} file(s) changed on this PC are also in the new version (${both.slice(0, 4).join(', ')}${both.length > 4 ? ', …' : ''}); commit or put them back first`);
  }
  const old = await git(['rev-parse', 'HEAD']);
  step('Getting the new changes');
  // fetched moments ago (status): moved forward from what is already here; else fetched now
  if (recent) await git(['merge', '--ff-only', '--quiet', '@{u}'], 60000);
  else await git(['pull', '--ff-only', '--quiet'], 60000);
  // check the new code before running it
  const check = path.join(ROOT, 'tests', 'check.mjs');
  if (fs.existsSync(check)) {
    step('Checking the new version');
    const r = await runAsync(process.execPath, [check], { cwd: ROOT, timeout: 120000 });
    if (r.status !== 0) {
      // --keep: back to the old version, the files changed on this PC (not in the new changes) left as they are
      await git(['reset', '--quiet', s.changed ? '--keep' : '--hard', old]);
      const why = `${r.stdout || ''}${r.stderr || ''}`.split('\n').find((l) => l.startsWith('- ')) || 'its checks failed';
      throw new Error(`the new version failed its checks; kept this one (${why.replace(/^- /, '').slice(0, 160)})`);
    }
  }
  writeAtomic(dataFile('update-rollback.txt', ROOT), old);
  step('Restarting DeviceHub');
  return { updated: true, count: s.behind, latest: s.latest };
}

// A copy installed on someone's PC (21 Oct 2026): the changes made on it (by its owner or their Claude) are kept as a
// commit of their own, and the new version is merged with them. Where both changed the same lines, nothing is changed
// and the files are named (Claude Code can bring them together: CLAUDE.md, "Update DeviceHub"). The merged code is
// checked before DeviceHub restarts with it, and goes back to how it was if the check fails; a crash on start goes back
// too (update-rollback.txt, helpers/keep-running.bat).
const ME = ['-c', 'user.name=DeviceHub', '-c', 'user.email=devicehub@localhost'];
async function mergeUpdate(s, { overwrite = false } = {}) {
  if (!s.behind) return { updated: false };
  step('Keeping the changes made on this PC');
  // a file that went missing (a partial uninstall, an antivirus) is put back, never kept as a deletion: committed, it
  // would stay deleted through every later update (1 Nov 2026, a new-setup audit)
  const gone = (await git(['ls-files', '--deleted']).catch(() => '')).split(/\r?\n/).map((f) => f.trim()).filter(Boolean);
  if (gone.length) await git(['checkout', '--', ...gone]).catch(() => {});
  const still = gone.length ? (await git(['status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean).length : s.changed;
  if (still) await git([...ME, 'commit', '-q', '-a', '-m', 'Changes made on this PC']);
  const before = await git(['rev-parse', 'HEAD']);
  step('Bringing them together with the new version');
  // exactly the signed version (status), never the branch tip
  if (!s.target || s.target === '@{u}') throw new Error('the new version is not signed by DeviceHub\'s publisher; nothing was changed');
  try { await git([...ME, 'merge', '--no-edit', '-q', s.target], 60000); }
  catch (e) {
    const both = (await git(['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
    await git(['merge', '--abort']).catch(() => {});
    await git(['reset', '-q', '--hard', before]).catch(() => {});
    if (overwrite) {
      step('Keeping a copy of the changed files');
      // every file this PC changed, not only the conflicting ones: the reset below drops them all (15 Nov 2026 bug hunt)
      keepChanged([...new Set([...both, ...(s.localFiles || [])])]);
      await git(['reset', '-q', '--hard', s.target]);
    } else {
      throw new Error(both.length
        ? `the new version and this PC's changes both change ${both.slice(0, 4).join(', ')}${both.length > 4 ? ', …' : ''}; nothing changed. Ask Claude Code to "Update DeviceHub": it brings both together.`
        : `could not merge with this PC's files (${e.message}); nothing changed`);
    }
  }
  const check = path.join(ROOT, 'tests', 'check.mjs');
  if (fs.existsSync(check)) {
    step('Checking the new version');
    const r = await runAsync(process.execPath, [check], { cwd: ROOT, timeout: 120000 });
    if (r.status !== 0) { await git(['reset', '-q', '--hard', before]); throw new Error("the new version, with this PC's changes, failed its checks; nothing changed"); }
  }
  writeAtomic(dataFile('update-rollback.txt', ROOT), before);
  step('Restarting DeviceHub');
  return { updated: true, count: s.behind, latest: s.latest };
}

// The download folders a zip or Setup.exe update leaves in TEMP (1 Nov 2026, a new-setup check: 169 MB after one update,
// one more every update, never removed; the installer runs from there, so it cannot remove its own). Called a few
// minutes after start: every devicehub-update-* folder over 10 minutes old goes, except the newest one's install.log
// (kept beside them as devicehub-update-last.log, for Get help).
function cleanDownloads({ tmp = require('os').tmpdir(), now = Date.now(), log = () => {} } = {}) {
  let dirs = [];
  try { dirs = fs.readdirSync(tmp, { withFileTypes: true }).filter((d) => d.isDirectory() && /^devicehub-update-/.test(d.name)).map((d) => ({ p: path.join(tmp, d.name), at: fs.statSync(path.join(tmp, d.name)).mtimeMs })); } catch { return 0; }
  const old = dirs.filter((d) => now - d.at > 10 * 60000).sort((a, b) => b.at - a.at);
  if (!old.length) return 0;
  try { const l = path.join(old[0].p, 'install.log'); if (fs.existsSync(l)) fs.copyFileSync(l, path.join(tmp, 'devicehub-update-last.log')); } catch {}
  let n = 0;
  for (const d of old) { try { fs.rmSync(d.p, { recursive: true, force: true }); n++; } catch {} }
  if (n) log({ kind: 'info', text: `Removed ${n} finished update download folder${n === 1 ? '' : 's'} from TEMP` });
  return n;
}

// called once the new version has run well for a minute: it is kept
// true when this start is the one right after an update (server.js then skips its update check: 24 Oct 2026, Shawn:
// "when someone updates it doesnt check for another update right after")
function confirm(log) {
  // in data\, or still beside the app when it could not be moved there yet (helpers/data-migrate.js)
  const f = [dataFile('update-rollback.txt', ROOT), path.join(ROOT, 'update-rollback.txt')].find((x) => fs.existsSync(x));
  if (!f) return false;
  setTimeout(() => { try { fs.unlinkSync(f); log && log({ kind: 'good', text: 'DeviceHub update running well' }); } catch {} }, 60000);
  return true;
}

module.exports = { status, update, updating, confirm, getProgress, releaseInfo, cleanDownloads, _test: { zipUpdate, installFrom, fileList, mergeUpdate, crashedHere, changedFiles, keepChanged, blockedText, verifyRelease, ownVersion, named, fullCommit } };
