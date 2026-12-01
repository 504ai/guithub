// Converts every tab file under a folder to alphaTex and back, and compares the MIDI notes they produce.
// Usage: node scripts/atex-roundtrip.mjs <folder>  (build core first)
import * as at from '@coderline/alphatab';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const walk = (d) => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const rt = (s) => { const imp = new at.importer.AlphaTexImporter(); imp.initFromString(new at.exporter.AlphaTexExporter().exportToString(s), new at.Settings()); return imp.readScore(); };
// what you hear: note on/off per track, by tick, key, velocity. Channels/programs ignored.
const heard = (score) => {
  const mf = new at.midi.MidiFile(); const g = new at.midi.MidiFileGenerator(score, new at.Settings(), new at.midi.AlphaSynthMidiFileHandler(mf)); g.generate();
  const ev = mf.events.filter(e => e.noteKey !== undefined).map(e => `${e.tick}:${e.type}:${e.noteKey}:${e.noteVelocity ?? ''}`);
  ev.sort(); return ev;
};
let same = 0, diff = [], threw = 0, n = 0;
for (const f of walk(process.argv[2]).filter(f => /\.(gp\d?|gpx)$/i.test(f))) {
  let s1, s2; try { s1 = at.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(readFileSync(f))); } catch { continue; }
  n++; try { s2 = rt(s1); } catch { threw++; continue; }
  const a = heard(s1), b = heard(s2);
  if (a.join() === b.join()) { same++; continue; }
  const sa = new Set(a), sb = new Set(b);
  diff.push({ f: f.split(/[\/]/).pop(), lost: a.filter(x => !sb.has(x)).length, added: b.filter(x => !sa.has(x)).length, total: a.length, ex: a.find(x => !sb.has(x)) });
}
console.log(`readable ${n}: same MIDI notes ${same}, different ${diff.length}, alphaTex failed ${threw}`);
diff.sort((x, y) => y.lost / y.total - x.lost / x.total);
for (const d of diff.slice(0, 12)) console.log(`  ${d.f}: ${d.lost} lost / ${d.added} added of ${d.total} events  e.g. ${d.ex}`);
const pct = diff.map(d => d.lost / d.total); console.log('median lost share among differing:', pct.sort()[Math.floor(pct.length / 2)]?.toFixed(3));
