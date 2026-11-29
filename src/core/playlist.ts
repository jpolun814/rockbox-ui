import { posix } from 'node:path';
import type { PlaylistEntry } from '../shared/types.js';

/** The byte-order mark some editors put at the start of a file. */
const BOM = String.fromCharCode(0xfeff);

export interface ParsedPlaylist {
  bom: boolean;
  eol: '\n' | '\r\n';
  /** "#EXTM3U", which belongs to the file rather than to its first song. */
  header: string[];
  lines: { raw: string; comments: string[] }[];
  /** Comment lines after the last song. */
  footer: string[];
}

/** Splits an .m3u / .m3u8 file into songs and everything that has to survive a rewrite. */
export function parsePlaylist(text: string): ParsedPlaylist {
  const bom = text.startsWith(BOM);
  const parsed: ParsedPlaylist = {
    bom, eol: text.includes('\r\n') ? '\r\n' : '\n', header: [], lines: [], footer: [],
  };
  let comments: string[] = [];
  for (const line of text.slice(bom ? 1 : 0).split(/\r?\n/)) {
    if (line.trim() === '') continue;
    if (line.startsWith('#EXTM3U') && !parsed.lines.length && !comments.length) parsed.header.push(line);
    else if (line.startsWith('#')) comments.push(line);
    else {
      parsed.lines.push({ raw: line, comments });
      comments = [];
    }
  }
  parsed.footer = comments;
  return parsed;
}

/** Builds file contents, keeping the style of `like` (the file being replaced), if any. */
export function writePlaylist(
  lines: readonly { raw: string; comments: string[] }[],
  like: ParsedPlaylist = parsePlaylist(''),
): string {
  const all = [...like.header, ...lines.flatMap((l) => [...l.comments, l.raw]), ...like.footer];
  return (like.bom ? BOM : '') + all.map((line) => line + like.eol).join('');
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
  return parsePlaylist(text).lines.map(({ raw, comments }) => {
    const path = cardPath(raw, playlistDir);
    return { raw, comments, path: path === null ? null : (known.get(pathKey(path)) ?? null) };
  });
}
