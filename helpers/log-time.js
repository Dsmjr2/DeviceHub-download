// When a "[launcher]" line in logs\server.log was written (27 Dec 2026). keep-running.bat stamps it with cmd's %date%,
// which each region writes its own way (27/12/2026, 27.12.2026): JavaScript reads those as no date or the wrong one, and
// Settings > Health counted 0 crashes there. The server writes "[start] <ISO time>" right after "DeviceHub on http", so
// the start that follows the line (about 4 s later) gives its time; after the launcher gave up (over 5), the start before
// it. The launcher's own text wins where it reads as a date between those two starts.
const START = /^\[start\] (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/;
const startAt = (lines, i) => { const m = START.exec(String(lines[i + 1] || '').trim()); return m ? Date.parse(m[1]) : NaN; };
const gaveUp = (line) => Number((/; restart (\d+) of 5/.exec(line) || [])[1]) > 5;
function launcherAt(lines, i, text) {
  // the starts on both sides; quit: the launcher gave up in between, so the next start can be days later
  let prev = NaN, next = NaN, quit = gaveUp(lines[i]);
  for (let j = i - 1; j >= 0; j--) if (/^DeviceHub on http/.test(lines[j])) { prev = startAt(lines, j); break; }
  for (let j = i + 1; j < lines.length; j++) {
    if (/^DeviceHub on http/.test(lines[j])) { next = startAt(lines, j); break; }
    if (gaveUp(lines[j])) quit = true;
  }
  // the launcher's own text where it reads as a date between them (28 Dec 2026: with US dates it is right, and several
  // crashes before one start were all given that start's time)
  const own = new Date(text).getTime(), near = 2000;
  if (Number.isFinite(own) && (Number.isFinite(prev) || Number.isFinite(next)) && !(own < prev - near) && !(own > next + near)) return own;
  if (quit ? Number.isFinite(prev) : Number.isFinite(next)) return quit ? prev : next;
  return own;
}
module.exports = { launcherAt };
