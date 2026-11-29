import type { Track } from './types.js';

/** Tells apart two albums that happen to share a name. */
export const albumKey = (track: Track): string => JSON.stringify([track.albumArtist, track.album]);

/** A song counts for an artist when it is theirs, or sits on an album of theirs. */
export const isByArtist = (track: Track, artist: string): boolean =>
  track.artist === artist || track.albumArtist === artist;

export interface Group {
  key: string;
  name: string;
  /** The album's artist, or how much of the artist's music there is. */
  detail: string;
  /** A song whose cover stands for the group. */
  path: string;
}

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const byName = (a: Group, b: Group) => compare(a.name, b.name) || compare(a.detail, b.detail);

export function albumsOf(tracks: readonly Track[]): Group[] {
  const albums = new Map<string, Group>();
  for (const track of tracks) {
    const key = albumKey(track);
    if (track.album && !albums.has(key)) {
      albums.set(key, { key, name: track.album, detail: track.albumArtist, path: track.path });
    }
  }
  return [...albums.values()].sort(byName);
}

/** Album artists only, so that every guest appearance does not become its own entry. */
export function artistsOf(tracks: readonly Track[]): Group[] {
  const artists = new Map<string, { path: string; albums: Set<string> }>();
  for (const track of tracks) {
    if (!track.albumArtist) continue;
    let artist = artists.get(track.albumArtist);
    if (!artist) artists.set(track.albumArtist, (artist = { path: track.path, albums: new Set() }));
    if (track.album) artist.albums.add(track.album);
  }
  return [...artists].map(([name, { path, albums }]) => ({
    key: name,
    name,
    detail: `${albums.size} ${albums.size === 1 ? 'album' : 'albums'}`,
    path,
  })).sort(byName);
}
