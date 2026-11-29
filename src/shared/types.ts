/** Shapes passed between the file-handling side and the screens. Types only. */

export interface Track {
  /** Path from the card's root with forward slashes, e.g. "Album/01 Song.flac". */
  path: string;
  title: string;
  artist: string;
  /** The album's artist, or the song's artist when the file names none. */
  albumArtist: string;
  album: string;
  trackNo: number | null;
  discNo: number | null;
  /** Seconds. */
  duration: number | null;
  /** False when the file's tags could not be read. */
  readable: boolean;
}

export interface PlaylistEntry {
  /** The line as written in the playlist file. */
  raw: string;
  /** Matching Track.path, or null when the file is not on the card. */
  path: string | null;
  /** Comment lines ("#...") written above it, which move with it. */
  comments: string[];
}

export interface Playlist {
  fileName: string;
  name: string;
  entries: PlaylistEntry[];
  /** The file exactly as read, to notice if it changes before a save. */
  text: string;
  /** True when the file is not valid UTF-8, so rewriting it could damage names. */
  readOnly: boolean;
}

export interface PlaylistChange {
  /** Existing file name, or null for a new playlist. */
  file: string | null;
  /** The text that file had when it was read. */
  base: string | null;
  /** Name without extension, or null to delete. */
  name: string | null;
  entries: { raw: string; comments: string[] }[];
}

export type SaveResult =
  | { kind: 'saved'; backup: string | null }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string };

/** A song file as it was when the card was checked for duplicates. */
export interface DuplicateCopy {
  path: string;
  size: number;
  mtimeMs: number;
  /** Equal for byte-for-byte identical files. */
  fileHash: string;
}

export interface DuplicateScan {
  /** Each group holds the same audio. */
  groups: DuplicateCopy[][];
  /** Same length and format, stored differently: decoding settles whether they match. */
  unsure: { sampleRate: number; channels: number; sounds: DuplicateCopy[][] }[];
  /** Files that could not be checked. */
  skipped: number;
}

export interface DuplicateChoice {
  keep: DuplicateCopy;
  remove: DuplicateCopy[];
}

/** What importing would do with a file in one place. "skip" is never copied there. */
export type ImportStatus = 'add' | 'have' | 'differs' | 'skip';

export interface ImportFile {
  zip: string;
  /** Where it goes, from the top of the card or the Music folder. */
  path: string;
  size: number;
  card: ImportStatus;
  music: ImportStatus;
}

export interface ImportPlan {
  root: string;
  music: string;
  files: ImportFile[];
  cardBytes: number;
  cardFree: number;
  problems: string[];
  /** False while importing to this card is switched off. */
  allowed: boolean;
}

export type ImportOutcome = { kind: 'done' | 'failed'; message: string } | { kind: 'cancelled' };

export interface Library {
  root: string;
  tracks: Track[];
  playlists: Playlist[];
  /** Where the player keeps playlists, from the card's root. */
  playlistFolder: string;
  /** False while saving to this card is switched off. */
  canSave: boolean;
  /** False while removing songs from this card is switched off. */
  canRemove: boolean;
}

export type CardState =
  | { kind: 'none' }
  | { kind: 'loading'; root: string; done: number; total: number }
  | { kind: 'ready'; library: Library }
  | { kind: 'error'; message: string };

export interface CardApi {
  getState(): Promise<CardState>;
  onState(listener: (state: CardState) => void): void;
  chooseFolder(): Promise<void>;
  rescan(): Promise<void>;
  save(changes: PlaylistChange[], summary: string[]): Promise<SaveResult>;
  /** Tells the app whether closing the window would lose edits. */
  setUnsaved(unsaved: boolean): void;
  findDuplicates(): Promise<DuplicateScan>;
  onDuplicateProgress(listener: (done: number, total: number) => void): void;
  removeDuplicates(choices: DuplicateChoice[]): Promise<SaveResult>;
  /** Asks for zip files and says what importing them would do. */
  chooseZips(): Promise<ImportPlan | null>;
  runImport(): Promise<ImportOutcome>;
  /** Picks another Music folder; resolves with the new preview, if the choice changed. */
  chooseMusicFolder(): Promise<ImportPlan | null>;
  onImportProgress(listener: (done: number, total: number) => void): void;
}
