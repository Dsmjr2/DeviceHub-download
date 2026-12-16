// A headless Chrome/Edge for a test, in its own throwaway profile that is always removed (16 Dec 2026).
// Before this, tests ran c.kill() and deleted the profile at once; on Windows, Chrome's child processes still held its
// files, the delete failed silently, and about 130 MB stayed in %TEMP% per run (46 folders, 6 GB in a week).
// Now the whole process tree is ended (taskkill /T /F) and the delete retries; it also runs on process exit, so a
// failing or crashing test cleans up too. sweepOld() (tests/run-all.mjs) removes what a killed run still left.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PREFIXES = ['devicehub-test-', 'devicehub-demo-test-', 'devicehub-isolated-chrome-', 'devicehub-isolated-'];

// Windows keeps a dead Chrome's files locked for a few seconds (EPERM), longer than rmSync's own retries wait; this
// tries for up to 15 s, sleeping between tries (synchronously, so it also works in a process 'exit' handler)
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const removeDir = (dir) => {
  for (let i = 0; i < 60; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    if (!fs.existsSync(dir)) return true;
    nap(250);
  }
  return false;
};

// launch(exe, args, { prefix }) -> { c, profile, close() }: close() is safe to call more than once
export function launch(exe, args, { prefix = 'devicehub-test-' } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const c = spawn(exe, [...args.filter((a) => !a.startsWith('--user-data-dir=')), `--user-data-dir=${profile}`], { stdio: 'ignore' });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    process.off('exit', close);
    if (process.platform === 'win32' && c.pid) spawnSync('taskkill', ['/T', '/F', '/PID', String(c.pid)], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
    else { try { c.kill('SIGKILL'); } catch {} }
    removeDir(profile);
  };
  process.on('exit', close);
  return { c, profile, close };
}

// test profiles older than maxAgeMs that an interrupted run left behind
export function sweepOld(maxAgeMs = 24 * 3600 * 1000, dir = os.tmpdir()) {
  let removed = 0;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    if (!PREFIXES.some((p) => name.startsWith(p))) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      if (!st.isDirectory() || Date.now() - st.mtimeMs < maxAgeMs) continue;
    } catch { continue; }
    removeDir(full);
    if (!fs.existsSync(full)) removed++;
  }
  return removed;
}
