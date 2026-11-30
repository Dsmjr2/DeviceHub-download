// What the Anker mic guard needs to know (19 Oct 2026, Shawn: the camera mic "always muted UNLESS I am using google
// meet or google chat"): browser window titles and which programs are using a microphone (Look, below). Read-only.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

public static class MicGuard {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

  // (30 Nov 2026) the titles of every visible Chrome and Edge window, and every program using a microphone now, lower
  // case: a desktop program by its exe name without ".exe", a Store app (the new Teams) by its package family. The
  // same answer as the Rust helper's (helpers/native-rs/src/audio.rs mic_guard_look), without its change watcher.
  public static Dictionary<string, object> Look() {
    var pids = new HashSet<uint>();
    foreach (var n in new[] { "chrome", "msedge" }) foreach (var p in Process.GetProcessesByName(n)) { pids.Add((uint)p.Id); p.Dispose(); }
    var titles = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains(pid)) return true;
      var sb = new StringBuilder(512); if (GetWindowText(h, sb, 512) > 0) titles.Add(sb.ToString());
      return true;
    }, IntPtr.Zero);
    var apps = new List<string>();
    try {
      using (var root = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone")) {
        if (root != null) foreach (var name in root.GetSubKeyNames()) {
          if (name.Equals("NonPackaged", StringComparison.OrdinalIgnoreCase)) {
            using (var np = root.OpenSubKey(name)) if (np != null) foreach (var exe in np.GetSubKeyNames()) {
              if (!InUse(np, exe)) continue;
              var file = exe.Substring(exe.LastIndexOf('#') + 1).ToLowerInvariant();
              apps.Add(file.EndsWith(".exe") ? file.Substring(0, file.Length - 4) : file);
            }
          } else if (InUse(root, name)) apps.Add(name.ToLowerInvariant());
        }
      }
    } catch { }
    return new Dictionary<string, object> { { "titles", titles }, { "micApps", apps } };
  }

  // Windows writes LastUsedTimeStop = 0 while a program is using the microphone
  static bool InUse(RegistryKey parent, string name) {
    try {
      using (var a = parent.OpenSubKey(name)) {
        if (a == null) return false;
        var start = a.GetValue("LastUsedTimeStart"); var stop = a.GetValue("LastUsedTimeStop");
        return start != null && Convert.ToInt64(start) != 0 && stop != null && Convert.ToInt64(stop) == 0;
      }
    } catch { return false; }
  }

  // every Windows recording device (any state): { id, name, state }
  public static List<Dictionary<string, object>> Mics() {
    var r = new List<Dictionary<string, object>>();
    foreach (var line in AudioDefault.List("")) {
      var c = line.Split('|'); if (c[0] != "recording") continue;
      r.Add(new Dictionary<string, object> { { "id", c[1] }, { "state", int.Parse(c[2]) }, { "name", c[3] } });
    }
    return r;
  }
}
