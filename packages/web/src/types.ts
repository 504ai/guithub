export interface User {
  id: string;
  username: string;
  displayName: string;
  email: string;
  isAdmin: boolean;
}

export type BandRole = 'manager' | 'member' | 'fan';

export interface Owner {
  kind: 'user' | 'band';
  name: string;
}

export interface Band {
  slug: string;
  name: string;
  role: BandRole;
}

export interface BandMember {
  username: string;
  displayName: string;
  role: BandRole;
}

/** An account a band manager could add: never the email. */
export interface UserMatch {
  username: string;
  displayName: string;
}

export interface OwnerPage {
  owner: Owner & { displayName: string; role?: BandRole };
  members?: BandMember[];
  songs: Song[];
}

export interface Song {
  id: string;
  slug: string;
  owner: Owner;
  title: string;
  artist: string;
  createdAt: string;
  updatedAt: string;
  headCommit: string | null;
  versionCount: number;
  trackCount: number;
  barCount: number;
}

export interface Version {
  commit: string;
  shortCommit: string;
  authorName: string;
  authorEmail: string;
  date: string;
  message: string;
  /** A system commit that converted an old song for editing. */
  conversion?: boolean;
}

export interface TrackMetadata {
  index: number;
  name: string;
  shortName: string;
  path: string;
  barCount: number;
  tuning: number[];
  tuningName: string;
  capo: number;
  midiProgram: number;
  isPercussion: boolean;
  stringCount: number;
}

export interface SongMetadata {
  tabvc: number;
  title: string;
  subTitle: string;
  artist: string;
  album: string;
  tempo: number;
  barCount: number;
  tracks: TrackMetadata[];
}

export interface CanonicalSong {
  songJson: string;
  structure: string[];
  tracks: { path: string; name: string; index: number; lines: string[] }[];
}

export interface Provenance {
  originalFilename: string;
  originalBytes: number;
  originalSha256: string;
  uploadedAt: string;
  canonicalFormat: number;
}

export type ChangeKind = 'added' | 'removed' | 'modified' | 'moved';

export interface NoteChange {
  kind: ChangeKind;
  description: string;
}

export interface BeatChange {
  kind: ChangeKind;
  beforeIndex: number | null;
  afterIndex: number | null;
  notes: NoteChange[];
  description: string;
}

export interface VoiceChange {
  label: string;
  beats: BeatChange[];
}

export interface BarChange {
  kind: ChangeKind;
  beforeIndex: number | null;
  afterIndex: number | null;
  beforeLine: string | null;
  afterLine: string | null;
  attrs: string[];
  voices: VoiceChange[];
  summary: string;
}

export interface TrackDiff {
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'unchanged';
  name: string;
  previousName: string | null;
  path: string | null;
  previousPath: string | null;
  bars: BarChange[];
  barsAdded: number;
  barsRemoved: number;
  barsModified: number;
  barsMoved: number;
}

export interface FieldChange {
  field: string;
  before: string;
  after: string;
}

export interface SongDiff {
  metadata: FieldChange[];
  structure: BarChange[];
  tracks: TrackDiff[];
  hasChanges: boolean;
}

export interface BlameLine {
  bar: number;
  commit: string;
  shortCommit: string;
  authorName: string;
  authorEmail: string;
  date: string;
  summary: string;
  content: string;
}

export interface PasswordReset {
  readonly id: string;
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly issuedBy: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly used: boolean;
  readonly usedAt: string | null;
}

export interface Invite {
  id: string;
  label: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  used: boolean;
  usedAt: string | null;
  band: string | null;
  role: BandRole | null;
}

/** What the viewer may do with a song; the server decides, the UI only hides. */
export type Access = 'read' | 'write' | 'manage';
