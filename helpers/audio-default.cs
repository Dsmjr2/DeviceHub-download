// Windows' default speaker / mic: list the endpoints of one USB device family and set which is the default, the same
// thing as picking the output or input in Windows' sound settings (all three roles: console, multimedia,
// communications). Plain Windows APIs; IPolicyConfig is the interface the Sound control panel itself uses.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class AudioDefault {
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection c);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice d);
    [PreserveSig] int RegisterEndpointNotificationCallback(IMMNotificationClient c);
  }
  // Windows' sound system says when a sound device appears, goes or changes state (14 Dec 2026; as the Rust helper):
  // "sound EVT 00 1", and DeviceHub looks at the headset's cable (helpers/headset-sound.mjs). No window, no polling.
  [ComImport, Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMNotificationClient {
    void OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string id, int state);
    void OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string id);
    void OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string id);
    void OnDefaultDeviceChanged(int flow, int role, [MarshalAs(UnmanagedType.LPWStr)] string id);
    void OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string id, PROPERTYKEY key);
  }
  class SoundWatch : IMMNotificationClient {
    public void OnDeviceStateChanged(string id, int state) { Helper.Say("sound EVT 00 1"); }
    public void OnDeviceAdded(string id) { Helper.Say("sound EVT 00 1"); }
    public void OnDeviceRemoved(string id) { Helper.Say("sound EVT 00 1"); }
    public void OnDefaultDeviceChanged(int flow, int role, string id) { }
    public void OnPropertyValueChanged(string id, PROPERTYKEY key) { }
  }
  static IMMDeviceEnumerator watchEnum; static SoundWatch watcher;
  public static bool Watch() {
    if (watcher != null) return false;
    var en = Enum(); var w = new SoundWatch();
    int hr = en.RegisterEndpointNotificationCallback(w);
    if (hr != 0) throw new Exception("could not listen for sound devices (0x" + hr.ToString("X8") + ")");
    watchEnum = en; watcher = w;
    return true;
  }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection { [PreserveSig] int GetCount(out uint n); [PreserveSig] int Item(uint i, out IMMDevice d); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, out IntPtr o);
    [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore s);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetState(out int state);
  }
  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out int c);
    [PreserveSig] int GetAt(int i, out PROPERTYKEY k);
    [PreserveSig] int GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
  }
  [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public int pid; }
  [StructLayout(LayoutKind.Explicit)] struct PROPVARIANT { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; [FieldOffset(8)] public long a; [FieldOffset(16)] public long b; }
  [ComImport, Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicyConfig {
    [PreserveSig] int GetMixFormat(string id, IntPtr f);
    [PreserveSig] int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id, int d, IntPtr f);
    [PreserveSig] int ResetDeviceFormat(string id);
    [PreserveSig] int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr a, IntPtr b);
    [PreserveSig] int GetProcessingPeriod(string id, int d, IntPtr a, IntPtr b);
    [PreserveSig] int SetProcessingPeriod(string id, IntPtr p);
    [PreserveSig] int GetShareMode(string id, IntPtr m);
    [PreserveSig] int SetShareMode(string id, IntPtr m);
    [PreserveSig] int GetPropertyValue(string id, IntPtr k, IntPtr v);
    [PreserveSig] int SetPropertyValue(string id, IntPtr k, IntPtr v);
    [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
    [PreserveSig] int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string id, int visible);
  }

  static IMMDeviceEnumerator Enum() { return (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"))); }

  static string Str(IPropertyStore s, string fmt, int pid) {
    var k = new PROPERTYKEY { fmtid = new Guid(fmt), pid = pid }; PROPVARIANT v;
    if (s.GetValue(ref k, out v) != 0) return "";
    // copy the text, then free Windows' copy (19 Oct 2026: never freed, ~0.7 MB a minute with audio-follow's 2 s
    // look at every audio device)
    string r = v.vt == 31 ? Marshal.PtrToStringUni(v.p) : "";
    PropVariantClear(ref v);
    return r;
  }
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pv);

  static uint U32(IPropertyStore s, string fmt, int pid) {
    var k = new PROPERTYKEY { fmtid = new Guid(fmt), pid = pid }; PROPVARIANT v;
    if (s.GetValue(ref k, out v) != 0) return 0;
    uint r = v.vt == 19 ? (uint)(v.a & 0xFFFFFFFF) : 0;
    PropVariantClear(ref v);
    return r;
  }

  // Every USB headset Windows has now (20 Oct 2026: any headset's sound features without knowing its maker): a USB
  // device with an active headphones or headset output (Windows' form factor 3 / 5) and an active mic. One entry per
  // USB vendor:product, with its sound devices.
  public static List<Dictionary<string, object>> Headsets() {
    var by = new Dictionary<string, Dictionary<string, object>>();
    var e = Enum();
    for (int flow = 0; flow < 2; flow++) {
      IMMDeviceCollection c; if (e.EnumAudioEndpoints(flow, 1, out c) != 0) continue;   // active ones only
      uint n; c.GetCount(out n);
      for (uint i = 0; i < n; i++) {
        IMMDevice d; c.Item(i, out d);
        string id; d.GetId(out id);
        IPropertyStore s; if (d.OpenPropertyStore(0, out s) != 0) continue;
        var inst = Str(s, "b3f8fa53-0004-438e-9003-51a46e139bfc", 2);
        var m = System.Text.RegularExpressions.Regex.Match(inst, @"USB\\VID_([0-9A-F]{4})&PID_([0-9A-F]{4})", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        if (!m.Success) continue;
        var usb = ("VID_" + m.Groups[1].Value + "&PID_" + m.Groups[2].Value).ToUpperInvariant();
        Dictionary<string, object> h;
        if (!by.TryGetValue(usb, out h)) {
          h = new Dictionary<string, object> { { "usb", usb }, { "device", Str(s, "026e516e-b814-414b-83cd-856d6fef4822", 2) }, { "playback", new List<object>() }, { "recording", new List<object>() }, { "headphones", false } };
          by[usb] = h;
        }
        uint ff = U32(s, "1da5d803-d492-4edd-8c23-e0c0ffee7f0e", 0);
        if (flow == 0 && (ff == 3 || ff == 5)) h["headphones"] = true;
        ((List<object>)h[flow == 0 ? "playback" : "recording"]).Add(new Dictionary<string, object> { { "id", id }, { "name", Str(s, "a45c254e-df1c-4efd-8020-67d146a850e0", 2) }, { "formFactor", ff } });
      }
    }
    var r = new List<Dictionary<string, object>>();
    foreach (var h in by.Values) if ((bool)h["headphones"] && ((List<object>)h["recording"]).Count > 0) r.Add(h);
    return r;
  }

  // "flow|id|state|name|instance path" for every endpoint (any state) whose USB instance path contains `match`.
  public static string[] List(string match) {
    var r = new List<string>(); var e = Enum();
    for (int flow = 0; flow < 2; flow++) {
      IMMDeviceCollection c; if (e.EnumAudioEndpoints(flow, 0xF, out c) != 0) continue;
      uint n; c.GetCount(out n);
      for (uint i = 0; i < n; i++) {
        IMMDevice d; c.Item(i, out d);
        string id; d.GetId(out id); int st; d.GetState(out st);
        IPropertyStore s; if (d.OpenPropertyStore(0, out s) != 0) continue;
        var inst = Str(s, "b3f8fa53-0004-438e-9003-51a46e139bfc", 2);
        if (inst.IndexOf(match, StringComparison.OrdinalIgnoreCase) < 0) continue;
        r.Add((flow == 0 ? "playback" : "recording") + "|" + id + "|" + st + "|" + Str(s, "a45c254e-df1c-4efd-8020-67d146a850e0", 2) + "|" + inst);
      }
    }
    return r.ToArray();
  }

  // The current default endpoint id for a flow (0 playback, 1 recording), console role.
  public static string Default(int flow) {
    IMMDevice d; if (Enum().GetDefaultAudioEndpoint(flow, 0, out d) != 0) return null;
    string id; d.GetId(out id); return id;
  }

  // Enables or disables one endpoint (Sound settings' "Disable" / "Enable"); returns its state after (1 active,
  // 2 disabled, 4 not present, 8 unplugged).
  public static int SetEnabled(string id, bool on) {
    var p = (IPolicyConfig)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")));
    Marshal.ThrowExceptionForHR(p.SetEndpointVisibility(id, on ? 1 : 0));
    var e = Enum(); IMMDeviceCollection c; e.EnumAudioEndpoints(0, 0xF, out c); // playback
    foreach (var flow in new[] { 0, 1 }) {
      e.EnumAudioEndpoints(flow, 0xF, out c); uint n; c.GetCount(out n);
      for (uint i = 0; i < n; i++) { IMMDevice d; c.Item(i, out d); string did; d.GetId(out did); if (did == id) { int st; d.GetState(out st); return st; } }
    }
    return -1;
  }

  // Makes one endpoint the default for all three roles, then reads the default back.
  // A speaker's format in Windows (Sound > Advanced: channels, rate, bits), and setting it (14 Dec 2026: the HS80's
  // cable comes up through Corsair's driver as 7.1 at 96 kHz, its receiver as stereo at 48 kHz). As the Rust helper.
  static IPolicyConfig Policy() { return (IPolicyConfig)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9"))); }
  public static Dictionary<string, object> Format(string id) {
    IntPtr box = Marshal.AllocCoTaskMem(IntPtr.Size);
    try {
      Marshal.WriteIntPtr(box, IntPtr.Zero);
      int hr = Policy().GetDeviceFormat(id, 0, box);
      if (hr != 0) throw new Exception("could not read the speaker's format (0x" + hr.ToString("X8") + ")");
      IntPtr f = Marshal.ReadIntPtr(box);
      if (f == IntPtr.Zero) return null;
      try { return new Dictionary<string, object> { { "channels", (int)(ushort)Marshal.ReadInt16(f, 2) }, { "rate", Marshal.ReadInt32(f, 4) }, { "bits", (int)(ushort)Marshal.ReadInt16(f, 14) } }; }
      finally { Marshal.FreeCoTaskMem(f); }
    } finally { Marshal.FreeCoTaskMem(box); }
  }
  static IntPtr Wave(int ch, int rate, int bits, bool isFloat) {
    IntPtr m = Marshal.AllocCoTaskMem(40); int block = ch * bits / 8;
    Marshal.WriteInt16(m, 0, unchecked((short)0xFFFE)); Marshal.WriteInt16(m, 2, (short)ch); Marshal.WriteInt32(m, 4, rate);
    Marshal.WriteInt32(m, 8, rate * block); Marshal.WriteInt16(m, 12, (short)block); Marshal.WriteInt16(m, 14, (short)bits);
    Marshal.WriteInt16(m, 16, 22); Marshal.WriteInt16(m, 18, (short)bits); Marshal.WriteInt32(m, 20, ch == 2 ? 0x3 : 0x63F);
    Marshal.Copy(new Guid(isFloat ? "00000003-0000-0010-8000-00aa00389b71" : "00000001-0000-0010-8000-00aa00389b71").ToByteArray(), 0, IntPtr.Add(m, 24), 16);
    return m;
  }
  public static Dictionary<string, object> SetFormat(string id, int ch, int rate, int bits) {
    if (!((ch == 2 || ch == 8) && (rate == 44100 || rate == 48000 || rate == 96000) && (bits == 16 || bits == 24))) throw new Exception("unsupported format");
    IntPtr a = Wave(ch, rate, bits, false), b = Wave(ch, rate, 32, true);
    try { int hr = Policy().SetDeviceFormat(id, a, b); if (hr != 0) throw new Exception("Windows refused the format (0x" + hr.ToString("X8") + ")"); }
    finally { Marshal.FreeCoTaskMem(a); Marshal.FreeCoTaskMem(b); }
    return Format(id);
  }

  public static string SetDefault(string id, int flow) {
    var p = (IPolicyConfig)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")));
    for (int role = 0; role < 3; role++) Marshal.ThrowExceptionForHR(p.SetDefaultEndpoint(id, role));
    return Default(flow);
  }
}
