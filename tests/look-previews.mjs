// The Appearance tiles' light drawings (28 Dec 2026, public/ui/art.js previewArt): every layer a look shows is still in
// its tile, for this PC's own drawings and the generic ones, and they stay few enough that a theme change on Settings
// is as quick as elsewhere (they were 2,790 elements).
import { openPage } from './lib/page-harness.mjs';
const p = await openPage('settings', () => undefined);
let bad = [], total = 0, looks = 0;
try {
  const r = await p.ev(`(async () => {
    const art = await import('/ui/art.js'), theme = await import('/core/theme.js');
    const own = { mouse: { seen: true, adapter: { title: 'Pulsar' } }, headset: { seen: true, adapter: { title: 'HS80' } }, keyboard: { seen: true, adapter: { title: 'P75' } } };
    const box = document.createElement('div'); document.body.append(box);
    const shown = (svg) => new Set([...svg.querySelectorAll('*')].filter((e) => { if (e.closest('defs, clipPath')) return false; for (let x = e; x !== svg.parentNode; x = x.parentNode) if (getComputedStyle(x).display === 'none') return false; return true; }).map((e) => (e.getAttribute('class') || '').split(' ')[0]).filter(Boolean));
    const out = [], looks = theme.ART_STYLES.map((x) => x[0]); let total = 0;
    for (const bg of ['graphite', 'milk', 'old-school']) { theme.applyTheme({ themeBg: bg });
      for (const look of looks) for (const which of ['own', 'generic']) for (const kind of ['mouse', 'headset', 'keyboard']) {
        const tile = (svg) => { const t = document.createElement('div'); t.className = 'art-preview'; t.dataset.artPreview = look; t.append(svg); box.replaceChildren(t); return svg; };
        const d = which === 'own' ? own[kind] : null;
        const full = shown(tile(art.slotArt(kind, d))), svg = tile(art.previewArt(look, kind, d)), light = shown(svg);
        if (bg === 'graphite' && which === 'own') total += svg.querySelectorAll('*').length;
        for (const c of full) if (!light.has(c)) out.push(look + ' ' + which + ' ' + kind + ' lost ' + c);
      } }
    return JSON.stringify({ out, total, looks: looks.length });
  })()`);
  ({ out: bad, total, looks } = JSON.parse(r));
} catch (e) { bad.push(e.message); }
p.close();
if (total > 800) bad.push(`${total} elements in the tiles`);
if (looks < 9) bad.push(`only ${looks} looks checked`);
if (bad.length) { console.error(`FAIL look-previews:\n- ${[...new Set(bad)].slice(0, 20).join('\n- ')}`); process.exit(1); }
console.log(`look-previews: ${looks} looks, nothing lost, ${total} elements`);
process.exit(0);
