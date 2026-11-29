/** Shapes passed between the file-handling side and the screens. Types only. */

export interface Track {
  /** Path from the card's root with forward slashes, e.g. "Album/01 Song.flac". */
  path: string;
  title: string;
  artist: string;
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
}

export interface Playlist {
  fileName: string;
  name: string;
  entries: PlaylistEntry[];
}

export interface Library {
  root: string;
  tracks: Track[];
  playlists: Playlist[];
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
}
