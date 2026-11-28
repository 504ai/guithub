import * as alphaTab from '@coderline/alphatab';

/** The score as alphaTex text: the stored, editable form of every version. */
export function exportAlphaTex(score: alphaTab.model.Score): string {
  return new alphaTab.exporter.AlphaTexExporter().exportToString(score);
}

/** Parses alphaTex text. Throws with alphaTab's first diagnostic when the text is invalid. */
export function importAlphaTex(text: string): alphaTab.model.Score {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(text, new alphaTab.Settings());
  try {
    return importer.readScore();
  } catch (error) {
    const first = [
      ...(importer.lexerDiagnostics?.items ?? []),
      ...(importer.parserDiagnostics?.items ?? []),
      ...(importer.semanticDiagnostics?.items ?? [])
    ][0];
    throw new Error(first ? `alphaTex line ${first.start?.line}: ${first.message.slice(0, 200)}` : String(error));
  }
}

/**
 * Converts a score to alphaTex and reads it back, or returns null when alphaTab cannot
 * (e.g. its exporter writes drum grace notes it then refuses to read).
 */
export function toAlphaTex(
  score: alphaTab.model.Score
): { text: string; score: alphaTab.model.Score } | null {
  try {
    const text = exportAlphaTex(score);
    return { text, score: importAlphaTex(text) };
  } catch {
    return null;
  }
}

/**
 * Whether two scores sound the same: every note-on/off event (tick, pitch, velocity)
 * matches. MIDI channels and programs are ignored; they are renumbered on conversion.
 */
export function soundsSame(a: alphaTab.model.Score, b: alphaTab.model.Score): boolean {
  const events = (score: alphaTab.model.Score): string => {
    const file = new alphaTab.midi.MidiFile();
    const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(file);
    new alphaTab.midi.MidiFileGenerator(score, new alphaTab.Settings(), handler).generate();
    const out: string[] = [];
    for (const e of file.events) {
      if (e instanceof alphaTab.midi.NoteEvent) out.push(`${e.tick}:${e.type}:${e.noteKey}:${e.noteVelocity}`);
    }
    return out.sort().join(',');
  };
  return events(a) === events(b);
}
