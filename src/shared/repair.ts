/** Finds the songs that missing playlist entries probably meant. Nothing here touches the card. */
import type { PlaylistEntry, Track } from './types.js';

const parts = (path: string): string[] =>
  path.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..' && !/^<.*>$/.test(p));

const lower = (text: string): string => text.normalize('NFC').toLowerCase();
const stem = (name: string): string => name.replace(/\.[^.]+$/, '');
/** Ignores a leading track number, punctuation and spacing. */
const loose = (name: string): string =>
  lower(name).replace(/^\d+[\s._-]+/, '').replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Songs that could be the one at this missing line, closest kind of match only: the same
 * file name, then the same name in another format, then the same title. Among those, ones
 * in a folder of the same name win.
 */
export function candidates(line: string, tracks: readonly Track[]): Track[] {
  const wanted = parts(line);
  const file = wanted.at(-1);
  if (!file) return [];
  const folder = lower(wanted.at(-2) ?? '');
  const name = (track: Track) => parts(track.path).at(-1)!;
  const tests: ((track: Track) => boolean)[] = [
    (t) => lower(name(t)) === lower(file),
    (t) => lower(stem(name(t))) === lower(stem(file)),
    (t) => !!loose(stem(file)) && [stem(name(t)), t.title].some((n) => loose(n) === loose(stem(file))),
  ];
  for (const test of tests) {
    const found = tracks.filter(test);
    if (!found.length) continue;
    const nearby = found.filter((t) => lower(parts(t.path).at(-2) ?? '') === folder);
    return nearby.length ? nearby : found;
  }
  return [];
}

/** For each missing entry with exactly one candidate: its position and that song. */
export function repairs(entries: readonly PlaylistEntry[], tracks: readonly Track[]): Map<number, Track> {
  const found = new Map<number, Track>();
  entries.forEach((entry, position) => {
    if (entry.path !== null) return;
    const [only, ...others] = candidates(entry.raw, tracks);
    if (only && !others.length) found.set(position, only);
  });
  return found;
}

/** The entries with the songs at these positions pointed somewhere else. */
export const replaceAt = (
  entries: readonly PlaylistEntry[],
  paths: ReadonlyMap<number, string>,
  prefix: string,
): PlaylistEntry[] =>
  entries.map((entry, position) => {
    const path = paths.get(position);
    return path === undefined ? entry : { raw: prefix + path, path, comments: entry.comments };
  });
