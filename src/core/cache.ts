/**
 * A list, kept on the card, of what was read from each song, so that a card seen
 * before can be shown at once and then only its new and changed songs read.
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Track } from '../shared/types.js';
import { cardFile, SONGS, writeCardFile } from './card-files.js';
import { findAudio, readTracks } from './library.js';

/** Goes up whenever more or different things are read from a song. */
const VERSION = 1;

/** What each card's list holds, so that it is only written when it would change. */
const held = new Map<string, string>();

/** The songs as last read from this card, or null if there is nothing usable. */
export async function loadTracks(root: string): Promise<Track[] | null> {
  try {
    const text = await readFile(cardFile(root, SONGS), 'utf8');
    const saved = JSON.parse(text) as { version: number; tracks: Track[] };
    if (saved.version !== VERSION) return null;
    held.set(root, text);
    return saved.tracks;
  } catch {
    return null;
  }
}

export async function saveTracks(root: string, tracks: readonly Track[]): Promise<void> {
  // Play counts and ratings are the player's to keep, and are read fresh each time.
  const text = JSON.stringify({ version: VERSION, tracks: tracks.map(({ history, ...track }) => track) });
  if (held.get(root) === text) return;
  await writeCardFile(root, SONGS, text);
  held.set(root, text);
}

const HOUR = 3_600_000;
/**
 * Cards keep the local time, so after the clocks change, or on a computer in another
 * time zone, every file seems to have moved by the same whole number of hours.
 */
const sameTime = (a: number, b: number) => {
  const apart = Math.abs(a - b);
  // Within a millisecond, as computers keep finer times than they can set.
  return Math.abs(apart - Math.round(apart / HOUR) * HOUR) <= 1 && apart <= 26 * HOUR;
};

export interface Changes {
  /** Songs that are new, or not as they were. */
  read: Track[];
  gone: string[];
}

/** What differs between the card and the songs as they were. Only those are read. */
export async function findChanges(root: string, tracks: readonly Track[]): Promise<Changes> {
  const paths = await findAudio(root);
  const known = new Map(tracks.map((t) => [t.path, t]));
  const changed: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < paths.length) {
      const path = paths[next++]!;
      const was = known.get(path);
      const now = was && (await stat(join(root, path)).catch(() => null));
      if (!was || !now || now.size !== was.size || !sameTime(now.mtimeMs, was.modified)) changed.push(path);
    }
  }));
  const there = new Set(paths);
  return { read: await readTracks(root, changed), gone: tracks.filter((t) => !there.has(t.path)).map((t) => t.path) };
}

/** The list with the changes made to it, everything else left as it is now. */
export function applyChanges(tracks: readonly Track[], { read, gone }: Changes): Track[] {
  const fresh = new Map(read.map((t) => [t.path, t]));
  const dropped = new Set(gone);
  const kept = tracks.filter((t) => !dropped.has(t.path)).map((t) => {
    const now = fresh.get(t.path);
    fresh.delete(t.path);
    return now ?? t;
  });
  return [...kept, ...fresh.values()];
}
