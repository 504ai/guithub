import { createHash } from 'node:crypto';
import * as alphaTab from '@coderline/alphatab';
import {
  canonicalizeScore,
  barFileContent,
  exportAlphaTex,
  importAlphaTex,
  soundsSame,
  toAlphaTex,
  parseTrackFile,
  STRUCTURE_PATH,
  type CanonicalSong,
  type CanonicalTrack,
  type SongMetadata
} from '@guithub/core';
import {
  commitTree,
  resolveRef,
  updateRef,
  writeBlob,
  writeTree,
  type CommitIdentity,
  type TreeEntry
} from './git.js';
import { listFilesAt, readFileAt, readTextAt } from './history.js';

export const MAIN_REF = 'refs/heads/main';
export const SONG_JSON = 'song.json';
export const VERSION_JSON = 'version.json';
/** The editable alphaTex form of a version. Absent on versions stored before the editor. */
export const ATEX_PATH = 'song.atex';

/** Author of the commits that convert an old song for editing. Display only: the DB says which commits they are. */
export const CONVERSION_AUTHOR = { name: 'GuitHub', email: 'conversion@guithub.invalid' } as const;

export type VersionSource = 'upload' | 'edit' | 'conversion';

/** Formats alphaTab can import. Anything else is rejected before it reaches storage. */
export const ACCEPTED_EXTENSIONS = [
  '.gp',
  '.gp3',
  '.gp4',
  '.gp5',
  '.gpx',
  '.musicxml',
  '.xml',
  '.mxl',
  '.cap',
  '.capx'
] as const;

// alphaTab logs import failures to the console. We surface those to the user as a
// clean UploadError instead, so keep the library quiet.
alphaTab.Logger.logLevel = alphaTab.LogLevel.None;

export class UploadError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 409 = 400
  ) {
    super(message);
    this.name = 'UploadError';
  }
}

/** Provenance for a single version, written alongside the music. */
export interface VersionProvenance {
  readonly originalFilename: string;
  readonly originalBytes: number;
  readonly originalSha256: string;
  readonly uploadedAt: string;
  readonly canonicalFormat: number;
  /** Absent on versions stored before the editor existed (all uploads). */
  readonly source?: VersionSource;
  /** For an edit: the version the editor started from. */
  readonly baseCommit?: string;
  /** Whether the stored alphaTex plays differently from the uploaded file. */
  readonly soundChanged?: boolean;
}

export interface CommitVersionInput {
  readonly repoDir: string;
  readonly bytes: Buffer;
  readonly filename: string;
  readonly message: string;
  readonly author: CommitIdentity;
  readonly when?: Date;
  readonly source?: VersionSource;
  /** Refuse with 409 unless the song's tip is still this commit (edits started from it); null: the song has no versions. */
  readonly expectedParent?: string | null;
}

export interface CommitVersionResult {
  readonly commit: string;
  readonly canonical: CanonicalSong;
  readonly metadata: SongMetadata;
  /** Null for an edit, which has no uploaded file. */
  readonly originalPath: string | null;
  /** False when alphaTab cannot write this score as alphaTex, so it cannot be edited. */
  readonly editable: boolean;
  readonly soundChanged: boolean;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** alphaTex for a song started from scratch: one guitar track in standard tuning, one empty bar. */
export function blankAlphaTex(title: string, artist: string): string {
  const score = importAlphaTex('. \\track "Guitar" \\tuning e4 b3 g3 d3 a2 e2 \\instrument 25 \\ts 4 4 :1 r |');
  // Set on the model, not spliced into the text, so the exporter escapes them.
  score.title = title;
  score.artist = artist;
  return exportAlphaTex(score);
}

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot < 0 ? '' : filename.slice(dot).toLowerCase();
}

export function parseScore(bytes: Buffer, filename: string): alphaTab.model.Score {
  const extension = extensionOf(filename);
  if (extension !== '.atex' && !(ACCEPTED_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new UploadError(
      `Unsupported file type "${extension || filename}". Accepted formats: ${ACCEPTED_EXTENSIONS.join(', ')}.`
    );
  }
  try {
    if (extension === '.atex') return importAlphaTex(bytes.toString('utf8'));
    return alphaTab.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new UploadError(
      `Could not read "${filename}" as a tab file. It may be corrupt or saved in an unsupported version. (${detail})`
    );
  }
}

// ---------------------------------------------------------------------------
// Committing a version
// ---------------------------------------------------------------------------

/**
 * Parses, canonicalises, verifies and commits one uploaded file.
 *
 * The verification step re-parses the exact bytes about to be stored and
 * re-canonicalises them, asserting the result is identical. Canonical output is the
 * basis of every diff and every blame line in the song's history, so a
 * nondeterministic canonicaliser would silently corrupt that history. Better to
 * refuse the upload.
 */
export async function commitVersion(input: CommitVersionInput): Promise<CommitVersionResult> {
  const { repoDir, bytes, filename, message, author } = input;
  const when = input.when ?? new Date();
  const source = input.source ?? 'upload';
  const isAlphaTex = extensionOf(filename) === '.atex';

  const score = parseScore(bytes, filename);
  // The stored alphaTex is alphaTab's own rewrite of the score, never the client's text,
  // so the editor (which round-trips through the same exporter) and history agree.
  const converted = toAlphaTex(score);
  if (!converted && source !== 'upload') {
    throw new UploadError(
      'GuitHub cannot store this score as editable text (alphaTab could not convert it), so it was not saved.'
    );
  }
  // The editor only sends alphaTab's own output. If reading it back changes it, alphaTex
  // misread something (e.g. a tempo before a drum note eats the note): refuse, don't store the loss.
  if (converted && source === 'edit' && converted.text !== bytes.toString('utf8')) {
    throw new UploadError(
      "alphaTab reads this edit back differently from how it was written, so saving it would change other parts of the song. Undo the last change and try it another way."
    );
  }

  // Canonical text comes from the alphaTex whenever there is one, so an upload and a
  // later edit of the same bars produce identical lines.
  const canonical = canonicalizeScore(converted ? converted.score : score);
  if (converted) {
    assertIdentical(canonical, canonicalizeScore(importAlphaTex(converted.text)));
    // A second export must change nothing, or every save would add stray changed bars.
    const again = toAlphaTex(converted.score);
    if (!again) throw new UploadError('Refusing to store this score: alphaTab could not re-read its own output. This is a bug in GuitHub.');
    assertIdentical(canonical, canonicalizeScore(again.score));
  } else {
    assertIdentical(canonical, canonicalizeScore(parseScore(bytes, filename)));
  }

  const soundChanged = converted !== null && !isAlphaTex && !soundsSame(score, converted.score);
  const originalPath = isAlphaTex && source === 'edit' ? null : `original${extensionOf(filename)}`;
  const provenance: VersionProvenance = {
    originalFilename: filename,
    originalBytes: bytes.length,
    originalSha256: createHash('sha256').update(bytes).digest('hex'),
    uploadedAt: when.toISOString(),
    canonicalFormat: JSON.parse(canonical.songJson).tabvc as number,
    source,
    ...(source === 'edit' && input.expectedParent ? { baseCommit: input.expectedParent } : {}),
    ...(soundChanged ? { soundChanged } : {})
  };

  const files = new Map<string, Buffer>();
  files.set(SONG_JSON, Buffer.from(canonical.songJson, 'utf8'));
  files.set(VERSION_JSON, Buffer.from(`${JSON.stringify(provenance, null, 2)}
`, 'utf8'));
  files.set(STRUCTURE_PATH, Buffer.from(barFileContent(canonical.structure), 'utf8'));
  if (originalPath) files.set(originalPath, bytes);
  if (converted) files.set(ATEX_PATH, Buffer.from(converted.text, 'utf8'));
  for (const track of canonical.tracks) {
    files.set(track.path, Buffer.from(barFileContent(track.lines), 'utf8'));
  }

  const treeHash = await buildTree(repoDir, files);
  const parent = await resolveRef(repoDir, MAIN_REF);
  if (input.expectedParent !== undefined && parent !== input.expectedParent) {
    throw new UploadError(
      'This song has a newer version than the one you started editing, so your edits were not saved.',
      409
    );
  }

  const commitMessage = message.trim().length > 0 ? message.trim() : 'Updated tab';
  const commit = await commitTree(
    repoDir,
    treeHash,
    parent ? [parent] : [],
    `${commitMessage}\n`,
    author,
    when
  );

  // Compare-and-swap against the tip we read: a concurrent upload fails loudly
  // rather than silently discarding someone's version.
  try {
    await updateRef(repoDir, MAIN_REF, commit, parent);
  } catch (error) {
    // Only a moved tip means someone else won the race. Anything else (a stale
    // lock file, a full disk) is a real fault and must surface as one.
    if ((await resolveRef(repoDir, MAIN_REF)) === parent) throw error;
    throw new UploadError(
      'Someone else uploaded a version of this song at the same moment, so yours was not saved. Upload it again.',
      409
    );
  }

  return {
    commit,
    canonical,
    metadata: JSON.parse(canonical.songJson) as SongMetadata,
    originalPath,
    editable: converted !== null,
    soundChanged
  };
}

function assertIdentical(a: CanonicalSong, b: CanonicalSong): void {
  const problems: string[] = [];
  if (a.songJson !== b.songJson) problems.push('song.json');
  if (a.structure.join('\n') !== b.structure.join('\n')) problems.push(STRUCTURE_PATH);
  if (a.tracks.length !== b.tracks.length) problems.push('track count');
  for (let i = 0; i < a.tracks.length; i++) {
    const first = a.tracks[i];
    const second = b.tracks[i];
    if (!first || !second) continue;
    if (first.path !== second.path || first.lines.join('\n') !== second.lines.join('\n')) {
      problems.push(first.path);
    }
  }
  if (problems.length > 0) {
    throw new UploadError(
      `Refusing to store this file: reading it twice produced different results (${problems.join(', ')}). This is a bug in GuitHub, not in your file.`
    );
  }
}

/** Writes blobs and the nested trees they live in, returning the root tree hash. */
async function buildTree(repoDir: string, files: ReadonlyMap<string, Buffer>): Promise<string> {
  const root: DirNode = { dirs: new Map(), blobs: new Map() };
  for (const [path, content] of files) {
    const segments = path.split('/');
    let node = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const name = segments[i]!;
      let child = node.dirs.get(name);
      if (!child) {
        child = { dirs: new Map(), blobs: new Map() };
        node.dirs.set(name, child);
      }
      node = child;
    }
    node.blobs.set(segments[segments.length - 1]!, content);
  }
  return writeNode(repoDir, root);
}

interface DirNode {
  readonly dirs: Map<string, DirNode>;
  readonly blobs: Map<string, Buffer>;
}

async function writeNode(repoDir: string, node: DirNode): Promise<string> {
  const entries: TreeEntry[] = [];
  for (const [name, content] of node.blobs) {
    entries.push({ mode: '100644', type: 'blob', hash: await writeBlob(repoDir, content), name });
  }
  for (const [name, child] of node.dirs) {
    entries.push({ mode: '040000', type: 'tree', hash: await writeNode(repoDir, child), name });
  }
  return writeTree(repoDir, entries);
}

// ---------------------------------------------------------------------------
// Reading a stored version back
// ---------------------------------------------------------------------------

/**
 * Rebuilds the canonical form of a stored version from the committed text files.
 * Reading the text rather than re-parsing the binary is deliberate: the diff must
 * describe what history actually recorded, even if the canonicaliser has since changed.
 */
export async function readCanonicalAt(
  repoDir: string,
  commit: string
): Promise<CanonicalSong | null> {
  const songJson = await readTextAt(repoDir, commit, SONG_JSON);
  if (songJson === null) return null;
  const metadata = JSON.parse(songJson) as SongMetadata;
  const structureText = (await readTextAt(repoDir, commit, STRUCTURE_PATH)) ?? '';

  const tracks: CanonicalTrack[] = [];
  for (const track of metadata.tracks) {
    const content = await readTextAt(repoDir, commit, track.path);
    tracks.push({
      path: track.path,
      name: track.name,
      index: track.index,
      lines: content === null ? [] : parseTrackFile(content)
    });
  }

  return { songJson, structure: parseTrackFile(structureText), tracks };
}

export async function readProvenanceAt(
  repoDir: string,
  commit: string
): Promise<VersionProvenance | null> {
  const text = await readTextAt(repoDir, commit, VERSION_JSON);
  return text === null ? null : (JSON.parse(text) as VersionProvenance);
}

export async function readAlphaTexAt(repoDir: string, commit: string): Promise<string | null> {
  return readTextAt(repoDir, commit, ATEX_PATH);
}

/**
 * The exact bytes that were uploaded for this version, and their filename. An edit has
 * no upload, so its alphaTex is the file.
 */
export async function readOriginalAt(
  repoDir: string,
  commit: string
): Promise<{ bytes: Buffer; filename: string } | null> {
  const provenance = await readProvenanceAt(repoDir, commit);
  const files = await listFilesAt(repoDir, commit);
  const originalPath =
    files.find(path => path.startsWith('original.')) ?? files.find(path => path === ATEX_PATH);
  if (!originalPath) return null;
  const bytes = await readFileAt(repoDir, commit, originalPath);
  if (!bytes) return null;
  return { bytes, filename: provenance?.originalFilename ?? originalPath };
}
