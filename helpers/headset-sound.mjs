// Sound to the headset when it turns on (27 Oct 2026, Shawn: "only i want to be in place so it switches to the headset
// when its turned on nothing else"). When the headset goes from off (asleep or missing) to connected, Windows' default
// speaker and mic become the headset's, all three roles (the helper's set-default, helpers/audio-default.cs SetDefault).
// Nothing else: no switching back when it turns off (Windows picks the next device itself), no polling (it runs only on
// the agent's device changes), nothing on DeviceHub's start, on a blip under 10 s, or when the headset is the default
// already. Settings "Switch sound to the headset when it turns on" (settings.json "headsetSoundSwitch", on unless false).
const FLOWS = ['playback', 'recording'];

// call(action, body): the Corsair helper (helpers/corsair.js handle); log(text, kind); readSettings() -> settings.json
export function headsetSound({ call, log, readSettings, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)), blipMs = 10000, startMs = 30000, tries = [0, 2000, 5000], cableTries = [0, 2000, 5000, 8000, 15000] }) {
  const started = now();
  let offSince = null, busy = false;

  // the headset's live sound devices, per flow: the cable's when it is live (as helpers/audio-follow.js), else the receiver's
  async function endpoints(usb) {
    const r = await call('hs80-endpoints', usb ? { usb } : {});
    const want = {};
    for (const flow of FLOWS) {
      const live = (r.endpoints || []).filter((e) => e.flow === flow && e.state === 1);
      want[flow] = live.find((e) => e.wired) || live.find((e) => e.wireless) || live[0] || null;
    }
    return { want, defaults: r.defaults || {}, all: r.endpoints || [] };
  }

  // The cable's sound as the receiver's (14 Dec 2026, Shawn: no right ear after the headset died or was plugged in
  // while playing). Corsair's driver brings the cable up as 7.1 at 96 kHz, the receiver as stereo at 48 kHz: the cable
  // is set to the receiver's stereo 48 kHz 24-bit, read back. Windows keeps it, so this happens once per PC.
  async function stereo(ep) {
    if (!ep) return null;
    let was;
    try { was = (await call('device-format', { id: ep.id })).format; } catch { return null; }
    if (!was || !(was.channels > 2)) return null;
    let now = null;
    try { now = (await call('set-format', { id: ep.id, channels: 2, rate: 48000, bits: 24 })).format; } catch {}
    const ok = !!now && now.channels === 2 && now.rate === 48000;
    if (ok) log(`Headset cable set to stereo like the receiver (was ${was.channels} channels at ${Math.round(was.rate / 1000)} kHz)`, 'info');
    else log('Could not set the headset cable to stereo', 'bad');
    return ok;
  }

  // A game keeps the sound device it opened, so it went quiet on the receiver after a plug-in. Apps on the headset's
  // other connection are moved along with the default (only those: apps on the monitors stay where they are).
  async function carry(to, endpoints) {
    const moved = [];
    if (!to) return moved;
    for (const e of endpoints || []) {
      if (e.flow !== 'playback' || e.id === to.id || e.state !== 1) continue;
      try { for (const n of (await call('follow', { id: to.id, from: e.id })).moved || []) if (!moved.includes(n)) moved.push(n); } catch {}
    }
    return moved;
  }
  const said = (name, moved, apps) => `Sound moved to ${name}${apps.length ? `, with ${apps.join(', ')}` : ''}`;

  async function move(dev) {
    if (busy) return null;
    busy = true;
    try {
      // a USB headset other than the HS80 by its USB id; a jack headset has no "on" and is left alone
      const usb = dev?.adapter?.generic?.usb;
      if (usb && !/^VID_[0-9A-F]{4}&PID_[0-9A-F]{4}$/i.test(usb)) return null;
      // Windows may list the headset's sound devices a moment after the headset answers: a few looks, then give up
      let found = null;
      for (const ms of tries) {
        if (ms) await wait(ms);
        try { found = await endpoints(usb); } catch { found = null; }
        if (found && (found.want.playback || found.want.recording)) break;
      }
      if (!found || !(found.want.playback || found.want.recording)) return null;
      if (found.want.playback?.wired) await stereo(found.want.playback);
      const moved = [], failed = [];
      for (const [i, flow] of FLOWS.entries()) {
        const w = found.want[flow];
        if (!w || found.defaults[flow] === w.id) continue;
        let ok = false;
        try { ok = (await call('set-default', { id: w.id, flow: i })).now === w.id; } catch {}
        (ok ? moved : failed).push(w);
      }
      const name = (found.want.playback || found.want.recording).name || dev?.adapter?.title || 'the headset';
      const apps = found.want.playback && found.all ? await carry(found.want.playback, found.all) : [];
      if (failed.length) log(`Could not move sound to ${name}`, 'bad');
      else if (moved.length || apps.length) log(said(name, moved, apps), 'good');
      return { moved: moved.map((e) => e.id), failed: failed.map((e) => e.id), apps };
    } finally { busy = false; }
  }

  // every headset change from the agent (core.onChange): only an off -> on that lasted 10 s or more switches
  function seen(dev) {
    const s = dev?.status;
    if (s === 'asleep' || s === 'missing') { if (offSince == null) offSince = now(); return null; }
    if (s !== 'connected') return null;   // connecting, error, idle: neither on nor off
    const was = offSince;
    offSince = null;
    if (was == null || now() - was < blipMs) return null;
    return turnedOn(dev);
  }
  // The HS80 switched on with its receiver plugged in all along: the receiver stays "connected", so the headset's own
  // silence tells it (helpers/hs80-direct.js onBack, after 10 s or more without an answer)
  function turnedOn(dev) {
    if (now() - started < startMs) return null;
    let set = {};
    try { set = readSettings() || {}; } catch {}
    if (set.headsetSoundSwitch === false) return null;
    return move(dev);
  }

  // The HS80's cable plugged in or pulled out (16 Nov 2026, Shawn: "All I want is to not have to physically switch my
  // mic when I plug it in"). The headset stays on through a plug, so seen() never fires; Windows' device-change
  // messages call this instead. Only the default speaker and mic move (to the cable, or back to the receiver): nothing
  // is disabled and nothing polls (audio-follow.js did both and was switched off on 19 Oct). The first look only learns
  // where the cable is; a change moves the defaults once, so a pick by hand in between is left alone.
  let onCable = null, cableBusy = false;
  async function cable() {
    if (cableBusy) return null;
    cableBusy = true;
    try {
      let set = {};
      try { set = readSettings() || {}; } catch {}
      if (set.headsetSoundSwitch === false) return null;
      // Windows lists the cable's sound devices a moment after its device message: a few looks before "no change"
      // (14 Dec 2026: Corsair's driver listed the cable's sound devices more than 7 s after the plug, and it was missed;
      // the looks now go on for 30 s)
      let r = null, now = onCable;
      for (const ms of cableTries) {
        if (ms) await wait(ms);
        try { r = await call('hs80-endpoints', {}); } catch { r = null; }
        if (!r) continue;
        now = (r.endpoints || []).some((e) => e.wired && e.state === 1);
        if (onCable === null || now !== onCable) break;
      }
      if (!r) return null;
      const was = onCable;
      onCable = now;
      // on the cable (also at the first look): its sound as the receiver's, before anything plays on it
      if (now && (was === null || was !== now)) await stereo((r.endpoints || []).find((e) => e.flow === 'playback' && e.wired && e.state === 1));
      if (was === null || was === now) return null;
      const moved = [], failed = [];
      let name = null;
      for (const [i, flow] of FLOWS.entries()) {
        const live = (r.endpoints || []).filter((e) => e.flow === flow && e.state === 1);
        const w = now ? live.find((e) => e.wired) : live.find((e) => e.wireless);
        if (!w) continue;
        name = name || w.name;
        if ((r.defaults || {})[flow] === w.id) continue;
        let ok = false;
        try { ok = (await call('set-default', { id: w.id, flow: i })).now === w.id; } catch {}
        (ok ? moved : failed).push(w);
      }
      const to = (r.endpoints || []).find((e) => e.flow === 'playback' && e.state === 1 && (now ? e.wired : e.wireless));
      const apps = await carry(to, r.endpoints);
      name = name || to?.name;
      if (failed.length) log(`Could not move sound to ${name}`, 'bad');
      else if (moved.length || apps.length) log(said(name, moved, apps), 'good');
      return { moved: moved.map((e) => e.id), failed: failed.map((e) => e.id), apps };
    } finally { cableBusy = false; }
  }

  return { seen, turnedOn, move, cable };
}
