// When a "[launcher]" line in logs\server.log was written (27 Dec 2026). keep-running.bat stamps it with cmd's %date%,
// which each region writes its own way (27/12/2026, 27.12.2026): JavaScript reads those as no date or the wrong one, and
// Settings > Health counted 0 crashes there. The server writes "[start] <ISO time>" right after "DeviceHub on http", so
// the start that follows the line (about 4 s later) gives its time; after the launcher gave up (over 5), the start before
// it. A log without those lines uses the launcher's own text.
const START = /^\[start\] (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/;
const startAt = (lines, i) => { const m = START.exec(String(lines[i + 1] || '').trim()); return m ? Date.parse(m[1]) : NaN; };
function launcherAt(lines, i, text) {
  const gaveUp = Number((/; restart (\d+) of 5/.exec(lines[i]) || [])[1]) > 5;
  for (let j = i + (gaveUp ? -1 : 1); j >= 0 && j < lines.length; j += gaveUp ? -1 : 1) {
    if (!/^DeviceHub on http/.test(lines[j])) continue;
    const at = startAt(lines, j);
    if (Number.isFinite(at)) return at;
    break;
  }
  return new Date(text).getTime();
}
module.exports = { launcherAt };
