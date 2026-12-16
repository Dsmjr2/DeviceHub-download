// tests/chrome-profile.mjs: a test browser's profile is always removed, with its whole process tree ended first, and
// run-all sweeps only old test profile folders (16 Dec 2026: 6 GB of leftovers in %TEMP% in a week).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, sweepOld } from './chrome-profile.mjs';

const fails = [];
let n = 0;
const check = (ok, what) => { n++; if (!ok) fails.push(what); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// a stand-in "browser" (Node idling) that holds a file open in its profile, as Chrome's children do
const stand = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dh-stand-')), 'browser.cjs');
fs.writeFileSync(stand, "const fs=require('fs'),p=require('path');const d=process.argv.find(a=>a.startsWith('--user-data-dir=')).slice(16);fs.openSync(p.join(d,'lock'),'w');setInterval(()=>{},1000);");
const { c, profile, close } = launch(process.execPath, [stand]);
for (let i = 0; i < 100 && !fs.existsSync(path.join(profile, 'lock')); i++) await new Promise((r) => setTimeout(r, 50));
check(fs.existsSync(path.join(profile, 'lock')), 'the stand-in browser started in its own profile');
close();
check(!fs.existsSync(profile), 'close() removes the profile while its browser held a file there');
check(!alive(c.pid), 'close() ends the browser');
close();
check(true, 'a second close() is harmless');
fs.rmSync(path.dirname(stand), { recursive: true, force: true });

// sweepOld: old test profile folders only
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-sweep-'));
const mk = (name, ageH, dir = true) => { const p = path.join(tmp, name); if (dir) fs.mkdirSync(p); else fs.writeFileSync(p, '{}'); const t = (Date.now() - ageH * 3600e3) / 1000; fs.utimesSync(p, t, t); return p; };
const old = mk('devicehub-test-aaa', 30), oldDemo = mk('devicehub-demo-test-bbb', 48), fresh = mk('devicehub-test-ccc', 1);
const file = mk('devicehub-test-times.json', 72, false), other = mk('some-other-app-ddd', 72);
check(sweepOld(24 * 3600e3, tmp) === 2, 'sweepOld removes the two old test profiles');
check(!fs.existsSync(old) && !fs.existsSync(oldDemo), 'old test profiles gone');
check(fs.existsSync(fresh), 'a profile from today stays (a run may be using it)');
check(fs.existsSync(file), "the timings file (a file, not a profile) stays");
check(fs.existsSync(other), "another app's folder stays");
fs.rmSync(tmp, { recursive: true, force: true });

if (fails.length) { console.error('FAIL:', fails.join('; ')); process.exit(1); }
console.log(`chrome-profiles (test browser profiles always removed, old ones swept): all ${n} passed`);
