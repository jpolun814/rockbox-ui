/** Shapes passed between the file-handling side and the screens. Types only. */

import type { Play } from './listening.js';
import type { Loudness } from './loudness.js';
import type { Suggestion } from './suggest.js';
import type { Design, FontHeights } from './theme.js';

/** A theme found on the card. */
export interface CardTheme {
  name: string;
  /** True when it was made here, and so can be opened and changed. */
  editable: boolean;
}

export interface SavedTheme {
  design: Design;
  /** The background picture's file, if it has one. */
  picture: Uint8Array | null;
}

/** A line of a playlist file brought in from the computer. */
export interface ImportedEntry {
  raw: string;
  /** The song on this card it matches, if any. */
  path: string | null;
}

/** What the player's database remembers about a song. */
export interface History {
  plays: number;
  /** Total time it has played, in milliseconds. */
  listened: number;
  /** 0 to 10, as the player shows it; 0 is none. */
  rating: number;
  /** How many songs have been played since this one last was; null if never. */
  playsSince: number | null;
}

export interface Track {
  /** Absent when the song is not in the player's database. */
  history?: History;
  genres: string[];
  year: number | null;
  composer: string;
  label: string;
  /** When the file arrived on the card, in milliseconds. */
  added: number;
  size: number;
  /** When the file was last written, in milliseconds. */
  modified: number;
  /** "FLAC", "MP3" and so on. */
  format: string;
  sampleRate: number | null;
  bitDepth: number | null;
  /** Bits per second. */
  bitrate: number | null;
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
  /** Set for Apple Lossless, which the computer cannot decode to measure. */
  unmeasurable?: true;
  /** True when the file says how loud it is, so the player can even out the volume. */
  gain: boolean;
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
  /** `undoable` when part of the work was done before it failed. */
  | { kind: 'failed'; message: string; undoable?: boolean };

export type TagName =
  | 'title' | 'artist' | 'album' | 'albumArtist' | 'genre' | 'year' | 'trackNo' | 'discNo' | 'composer';

/** The fields to change; an empty one is removed, and those left out stay as they are. */
export type TagChange = Partial<Record<TagName, string>>;

export interface SongEdit {
  paths: string[];
  tags: TagChange;
  /** A new cover picture (JPEG or PNG), null to remove it, or left out to keep it. */
  cover?: Uint8Array | null;
  /** Other tags by name, each replaced by these values; none removes it. */
  other?: Record<string, string[]>;
  /** A new file name without its extension, for a single song. */
  name?: string;
}

/** Songs of one album whose covers have the same thing wrong with them. */
export interface CoverProblem {
  album: string;
  artist: string;
  paths: string[];
  /** "hidden" when the player shows nothing, "large" when bigger than it needs. */
  kind: 'hidden' | 'large' | 'missing';
  reason: string;
  /** False when there is no picture to make a new cover from. */
  fixable: boolean;
}

/** How a change to many songs went. */
export interface BulkResult {
  /** Songs that were changed, and so can be put back. */
  changed: number;
  /** Songs that could not be changed, each with why. */
  failed: string[];
}

export type UndoResult =
  /** `changed` names playlists left as they are, having been changed since. */
  | { kind: 'restored'; changed: string[] }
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

export interface Library {
  root: string;
  tracks: Track[];
  playlists: Playlist[];
  /** Where the player keeps playlists, from the card's root. */
  playlistFolder: string;
  /** True when the card is a drive that can be ejected. */
  canEject: boolean;
  /** True when the player has a database, where play counts and ratings are kept. */
  hasDatabase: boolean;
  /** True when the player is set to record plays. */
  recording: boolean;
  /** True when the player is set to keep a log of each play. */
  logging: boolean;
  /** True when the player brings its database up to date as it starts. */
  autoUpdate: boolean;
  /** True when the player is set to ignore the volume information in songs. */
  gainOff: boolean;
  /** Goes up when a cover changes, so that pictures are loaded again. */
  artVersion?: number;
}

export type CardState =
  | { kind: 'none'; ejected?: boolean }
  | { kind: 'loading'; root: string; done: number; total: number }
  | { kind: 'ready'; library: Library }
  | { kind: 'error'; message: string };

export interface BackupState {
  /** Where the backup goes, once a folder has been chosen. */
  folder: string | null;
  /** When a backup last finished, in milliseconds. */
  last: number | null;
  /** Files the backup lacks or holds an older copy of. */
  files: number;
  bytes: number;
  /** Why the folder cannot be looked at, such as its drive being unplugged. */
  problem: string | null;
}

/** A newer version of the app, if there is one. */
export type UpdateState =
  | { kind: 'none' }
  /** `manual` where the app cannot replace itself, and it has to be downloaded by hand. */
  | { kind: 'available'; version: string; manual: boolean }
  | { kind: 'downloading'; version: string; percent: number }
  | { kind: 'ready'; version: string };

/** How far listening for smart playlists has got. */
export interface SmartState {
  /** false where the sound model cannot run. */
  available: boolean;
  on: boolean;
  /** Percent of the model fetched, while it is being fetched. */
  download: number | null;
  total: number;
  once: number;
  twice: number;
  /** Songs that cannot be listened to. */
  unheard: number;
  paused: boolean;
  /** What listening is waiting for, such as "for the backup to finish". */
  waiting: string | null;
  working: boolean;
  problem: string;
}

export interface CardApi {
  smartState(): Promise<SmartState>;
  onSmart(listener: (state: SmartState) => void): void;
  /** Asks first, as it downloads the model. */
  turnOnSmart(): Promise<void>;
  pauseSmart(paused: boolean): Promise<void>;
  /** Listening eases off while a song is playing. */
  playingSmart(playing: boolean): void;
  /** Paths of the songs that best fit a description. */
  searchSmart(text: string, count: number): Promise<string[]>;
  /** Songs that would suit a playlist holding these paths. */
  suggestSongs(paths: string[], count: number): Promise<Suggestion[]>;
  getUpdate(): Promise<UpdateState>;
  onUpdate(listener: (state: UpdateState) => void): void;
  /** Downloads, installs or opens the download page; resolves with any problem to show. */
  takeUpdate(): Promise<string | null>;
  getState(): Promise<CardState>;
  onState(listener: (state: CardState) => void): void;
  chooseFolder(): Promise<void>;
  rescan(): Promise<void>;
  save(changes: PlaylistChange[]): Promise<SaveResult>;
  /** Tells the app whether closing the window would lose edits. */
  setUnsaved(unsaved: boolean): void;
  findDuplicates(): Promise<DuplicateScan>;
  onDuplicateProgress(listener: (done: number, total: number) => void): void;
  /** Asks first. */
  removeDuplicates(choices: DuplicateChoice[]): Promise<SaveResult | { kind: 'cancelled' }>;
  /** Looks at the cover of every song, or only of these. */
  checkCovers(paths?: string[]): Promise<{ problems: CoverProblem[]; unread: number }>;
  /** Gives these songs covers the player can show. */
  fixCovers(paths: string[]): Promise<BulkResult>;
  cancelCovers(): Promise<void>;
  onCoverProgress(listener: (done: number, total: number) => void): void;
  /** How loud a FLAC or MP3 song is; null for other formats. */
  measureSong(path: string): Promise<Loudness | null>;
  /** Writes volume information; writes with the same `run` are undone together. */
  writeGain(run: number, songs: { path: string; tags: Record<string, string[]> }[]): Promise<BulkResult>;
  /** Every other tag in each file, as name and value. */
  readTags(paths: string[]): Promise<[string, string][][]>;
  /** Changes tags, cover or file name. */
  editSongs(edit: SongEdit): Promise<SaveResult>;
  /** Undoes the last removal or edit. */
  undo(): Promise<UndoResult>;
  /** Free and total bytes on the card's drive. */
  getSpace(): Promise<{ free: number; total: number } | null>;
  /** Resolves with why it could not be ejected, or null once it has been. */
  eject(): Promise<string | null>;
  /** Saves a copy of a playlist on the computer; resolves with where, or null if cancelled. */
  exportPlaylist(name: string, entries: ImportedEntry[]): Promise<string | null>;
  /** Asks for a playlist file; null if cancelled. */
  importPlaylist(): Promise<{ name: string; entries: ImportedEntry[] } | null>;
  /** Rates songs, 0 to 10, in the player's database. */
  rate(paths: string[], rating: number): Promise<SaveResult>;
  /** Has the player record plays from its next start. */
  turnOnRecording(): Promise<SaveResult>;
  /** Has the player log each play from its next start. */
  turnOnLogging(): Promise<SaveResult>;
  /** Has the player update its database at each start, from its next one. */
  turnOnAutoUpdate(): Promise<SaveResult>;
  /** The sound fingerprints kept from earlier duplicate checks. */
  soundMarks(): Promise<Record<string, string>>;
  saveSoundMarks(marks: Record<string, string>): Promise<void>;
  /** Every play in the player's log. */
  plays(): Promise<Play[]>;
  backupState(): Promise<BackupState>;
  /** Asks for the folder; false if cancelled. */
  chooseBackup(): Promise<boolean>;
  runBackup(): Promise<{ copied: number; failed: string[]; cancelled: boolean }>;
  cancelBackup(): Promise<void>;
  openBackup(): Promise<void>;
  onBackupProgress(listener: (done: number, total: number, path: string) => void): void;
  /** The card's themes, and its fonts with their heights. */
  themes(): Promise<{ themes: CardTheme[]; fonts: FontHeights }>;
  themeFont(file: string): Promise<Uint8Array>;
  openTheme(name: string): Promise<SavedTheme>;
  /** `picture` holds the background's pixels, screen-sized RGBA. */
  saveTheme(design: Design, picture: Uint8Array | null): Promise<SaveResult>;
}
