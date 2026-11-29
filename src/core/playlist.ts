import { posix } from 'node:path';
import type { PlaylistEntry } from '../shared/types.js';

/** The song lines of an .m3u / .m3u8 file, without comments and blank lines. */
export function playlistLines(text: string): string[] {
  return text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !line.startsWith('#'));
}

/**
 * Turns a playlist line into a path from the card's root.
 * Rockbox writes "/<microSD0>/Album/Song.flac"; other tools write "/Album/Song.flac"
 * or a path relative to the playlist's own folder.
 * Returns null for a path that leads outside the card.
 */
export function cardPath(line: string, playlistDir: string): string | null {
  const slashed = line.trim().replace(/\\/g, '/');
  const fromRoot = slashed.startsWith('/')
    ? slashed.slice(1).replace(/^<[^>]+>\/?/, '')
    : posix.join(playlistDir, slashed);
  const normal = posix.normalize(fromRoot);
  return normal === '..' || normal.startsWith('../') ? null : normal;
}

/** The card is FAT32, so names match regardless of letter case. */
export const pathKey = (path: string): string => path.normalize('NFC').toLowerCase();

export function resolveEntries(
  text: string,
  playlistDir: string,
  known: ReadonlyMap<string, string>,
): PlaylistEntry[] {
  return playlistLines(text).map((raw) => {
    const path = cardPath(raw, playlistDir);
    return { raw, path: path === null ? null : (known.get(pathKey(path)) ?? null) };
  });
}
