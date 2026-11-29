/** Playlist files going to and from the computer. Nothing here touches the card. */
import type { ImportedEntry, Track } from '../shared/types.js';
import { candidates } from '../shared/repair.js';
import { cardPath, parsePlaylist, pathKey } from './playlist.js';

/** An ordinary .m3u8 with paths from the top of the card, which other players understand too. */
export function exportText(
  entries: readonly { raw: string; path: string | null }[],
  tracks: readonly Track[],
): string {
  const known = new Map(tracks.map((t) => [t.path, t]));
  const lines = entries.flatMap(({ raw, path }) => {
    const track = path === null ? undefined : known.get(path);
    if (!track) return [raw];
    const name = [track.artist, track.title].filter(Boolean).join(' - ');
    return [`#EXTINF:${Math.round(track.duration ?? -1)},${name}`, `/${track.path}`];
  });
  return ['#EXTM3U', ...lines].map((line) => `${line}\n`).join('');
}

/** Matches each line of a playlist file to a song on this card, where one clearly fits. */
export function matchEntries(text: string, tracks: readonly Track[]): ImportedEntry[] {
  const known = new Map(tracks.map((t) => [pathKey(t.path), t.path]));
  return parsePlaylist(text).lines.map(({ raw }) => {
    const path = cardPath(raw, '');
    const exact = path === null ? undefined : known.get(pathKey(path));
    if (exact !== undefined) return { raw, path: exact };
    const [only, ...others] = candidates(raw, tracks);
    return { raw, path: only && !others.length ? only.path : null };
  });
}

/** .m3u files are often not UTF-8. */
export function decodePlaylist(data: Buffer): string {
  const text = data.toString('utf8');
  return text.includes(String.fromCharCode(0xfffd)) ? data.toString('latin1') : text;
}
