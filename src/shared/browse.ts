import type { Track } from './types.js';

export type GroupKind = 'album' | 'artist' | 'genre' | 'year';

/** Tells apart two albums that happen to share a name. */
export const albumKey = (track: Track): string => JSON.stringify([track.albumArtist, track.album]);

/** A song counts for an artist when it is theirs, or sits on an album of theirs. */
export const isByArtist = (track: Track, artist: string): boolean =>
  track.artist === artist || track.albumArtist === artist;

export function belongs(track: Track, kind: GroupKind, key: string): boolean {
  if (kind === 'album') return albumKey(track) === key;
  if (kind === 'artist') return isByArtist(track, key);
  if (kind === 'genre') return track.genres.includes(key);
  return String(track.year) === key;
}

export interface Group {
  key: string;
  name: string;
  /** The album's artist, or how much music there is. */
  detail: string;
  /** A song whose cover stands for the group. */
  path: string;
  artist: string;
  year: number | null;
  /** When its newest song arrived on the card. */
  added: number;
}

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const byName = (a: Group, b: Group) => compare(a.name, b.name) || compare(a.detail, b.detail);
const several = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;

export function albumsOf(tracks: readonly Track[]): Group[] {
  const albums = new Map<string, Group>();
  for (const track of tracks) {
    if (!track.album) continue;
    const key = albumKey(track);
    const album = albums.get(key);
    if (!album) {
      albums.set(key, {
        key, name: track.album, detail: track.albumArtist, path: track.path,
        artist: track.albumArtist, year: track.year, added: track.added,
      });
    } else {
      album.year ??= track.year;
      album.added = Math.max(album.added, track.added);
    }
  }
  return [...albums.values()].sort(byName);
}

export type AlbumOrder = 'name' | 'artist' | 'year' | 'added';

export function sortAlbums(albums: readonly Group[], order: AlbumOrder): Group[] {
  const by: Record<AlbumOrder, (a: Group, b: Group) => number> = {
    name: byName,
    artist: (a, b) => compare(a.artist, b.artist) || (a.year ?? 0) - (b.year ?? 0) || byName(a, b),
    // Newest first for both of these.
    year: (a, b) => (b.year ?? 0) - (a.year ?? 0) || byName(a, b),
    added: (a, b) => b.added - a.added || byName(a, b),
  };
  return [...albums].sort(by[order]);
}

/** Collects songs under each name `names` gives them. */
function collect(tracks: readonly Track[], names: (track: Track) => string[]): Map<string, Track[]> {
  const found = new Map<string, Track[]>();
  for (const track of tracks) {
    for (const name of names(track)) {
      if (!name) continue;
      const group = found.get(name);
      if (group) group.push(track);
      else found.set(name, [track]);
    }
  }
  return found;
}

function groupOf(name: string, songs: Track[], detail: string): Group {
  return {
    key: name, name, detail, path: songs[0]!.path, artist: '', year: null,
    added: Math.max(...songs.map((t) => t.added)),
  };
}

/** Album artists only, so that every guest appearance does not become its own entry. */
export function artistsOf(tracks: readonly Track[]): Group[] {
  return [...collect(tracks, (t) => [t.albumArtist])]
    .map(([name, songs]) =>
      groupOf(name, songs, several(new Set(songs.map((t) => t.album).filter(Boolean)).size, 'album')))
    .sort(byName);
}

export function genresOf(tracks: readonly Track[]): Group[] {
  return [...collect(tracks, (t) => t.genres)]
    .map(([name, songs]) => groupOf(name, songs, several(songs.length, 'song')))
    .sort(byName);
}

/** Newest year first. */
export function yearsOf(tracks: readonly Track[]): Group[] {
  return [...collect(tracks, (t) => (t.year ? [String(t.year)] : []))]
    .map(([name, songs]) => groupOf(name, songs, several(songs.length, 'song')))
    .sort((a, b) => Number(b.key) - Number(a.key));
}
