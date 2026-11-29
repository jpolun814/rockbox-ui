/** Playlist editing as plain data. Nothing here touches the card or the screen. */
import type { Playlist, PlaylistChange, PlaylistEntry } from './types.js';

/** A playlist that differs, or may differ, from what is on the card. */
export interface Draft {
  /** The file name for an existing playlist, "new:1" and so on for a new one. */
  id: string;
  /** The playlist as it was read from the card; null for a new one. */
  original: Playlist | null;
  name: string;
  entries: PlaylistEntry[];
  deleted: boolean;
}

export const draftOf = (playlist: Playlist): Draft => ({
  id: playlist.fileName,
  original: playlist,
  name: playlist.name,
  entries: playlist.entries,
  deleted: false,
});

const entryKey = (entry: PlaylistEntry): string => entry.path ?? entry.raw;

/** Positions of every second or later copy. */
export function repeatPositions(entries: readonly PlaylistEntry[]): Set<number> {
  const seen = new Set<string>();
  const repeats = new Set<number>();
  entries.forEach((entry, index) => {
    if (seen.has(entryKey(entry))) repeats.add(index);
    seen.add(entryKey(entry));
  });
  return repeats;
}

export const removeAt = (entries: readonly PlaylistEntry[], positions: ReadonlySet<number>) =>
  entries.filter((_, index) => !positions.has(index));

export const removeRepeats = (entries: readonly PlaylistEntry[]) =>
  removeAt(entries, repeatPositions(entries));

/** Moves the chosen entries, keeping their order, to sit before position `before`. */
export function moveTo(
  entries: readonly PlaylistEntry[],
  positions: ReadonlySet<number>,
  before: number,
): PlaylistEntry[] {
  const moved = entries.filter((_, index) => positions.has(index));
  const rest = removeAt(entries, positions);
  const at = before - [...positions].filter((p) => p < before).length;
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

/** Which of these songs (card paths) the playlist already holds. */
export function alreadyIn(entries: readonly PlaylistEntry[], paths: readonly string[]): string[] {
  const held = new Set(entries.map((e) => e.path));
  return paths.filter((path) => held.has(path));
}

/** The way the card's playlists point at songs, e.g. "/<microSD0>/". */
export function linePrefix(playlists: readonly Playlist[]): string {
  for (const playlist of playlists) {
    for (const entry of playlist.entries) {
      const match = entry.raw.match(/^\/<[^>]+>\//);
      if (match) return match[0];
    }
  }
  return '/';
}

export const addSongs = (
  entries: readonly PlaylistEntry[],
  paths: readonly string[],
  prefix: string,
): PlaylistEntry[] => [...entries, ...paths.map((path) => ({ raw: prefix + path, path, comments: [] }))];

/** Why a name cannot be used, or null when it can. `taken` holds the other playlists' names. */
export function nameProblem(name: string, taken: readonly string[]): string | null {
  if (!name.trim()) return 'Give the playlist a name.';
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) return 'A name cannot contain \\ / : * ? " < > or |';
  if (name.startsWith('.')) return 'A name cannot start with a full stop.';
  if (name.endsWith('.')) return 'A name cannot end with a full stop.';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) return 'Windows reserves that name.';
  if (name.length > 100) return 'That name is too long.';
  // The card ignores letter case, so "fav" and "Fav" would be one file.
  if (taken.some((other) => other.toLowerCase() === name.toLowerCase())) {
    return 'There is already a playlist with that name.';
  }
  return null;
}

const sameLines = (a: readonly PlaylistEntry[], b: readonly PlaylistEntry[]) =>
  a.length === b.length && a.every((entry, i) => entry.raw === b[i]!.raw);

export function isChanged(draft: Draft): boolean {
  const { original } = draft;
  if (!original) return !draft.deleted;
  return draft.deleted || draft.name !== original.name || !sameLines(draft.entries, original.entries);
}

/** One line per change, shown before saving. */
export function describe(draft: Draft): string {
  const { original, name, entries } = draft;
  const count = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;
  if (!original) return `New playlist "${name}" with ${count(entries.length)}`;
  if (draft.deleted) return `Delete "${original.name}"`;
  const parts: string[] = [];
  if (name !== original.name) parts.push(`renamed to "${name}"`);
  const left = new Map<string, number>();
  for (const entry of original.entries) left.set(entry.raw, (left.get(entry.raw) ?? 0) + 1);
  let added = 0;
  for (const entry of entries) {
    const n = left.get(entry.raw) ?? 0;
    if (n) left.set(entry.raw, n - 1);
    else added++;
  }
  const removed = [...left.values()].reduce((sum, n) => sum + n, 0);
  if (added) parts.push(`${count(added)} added`);
  if (removed) parts.push(`${count(removed)} removed`);
  if (!added && !removed && !sameLines(entries, original.entries)) parts.push('reordered');
  return `"${original.name}": ${parts.join(', ')}`;
}

export const toChange = (draft: Draft): PlaylistChange => ({
  file: draft.original?.fileName ?? null,
  base: draft.original?.text ?? null,
  name: draft.deleted ? null : draft.name,
  entries: draft.entries.map(({ raw, comments }) => ({ raw, comments })),
});
