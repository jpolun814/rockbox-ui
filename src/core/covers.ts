/** Finds songs whose cover the player cannot show. Nothing in this file writes. */
import { open, readdir } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { albumKey } from '../shared/browse.js';
import { canTag } from '../shared/formats.js';
import { LARGEST_COVER, pictureInfo, type PictureInfo } from '../shared/pictures.js';
import type { CoverProblem, Track } from '../shared/types.js';
import { readMeta } from './tags.js';

/** Why the player would not show this picture stored in `path`, or null when it would. */
function hidden(info: PictureInfo, path: string): string | null {
  if (info.format === 'png') return 'The cover is a PNG, which the player does not show';
  if (info.format !== 'jpeg') return 'The cover is a kind of picture the player does not show';
  if (info.progressive) return 'The cover is a "progressive" JPEG, which the player does not show';
  if (!info.jfif && /\.(m4a|m4b|mp4)$/i.test(path)) return 'The cover is a kind of JPEG the player misses in M4A files';
  return null;
}

async function start(path: string): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    // Far enough in to pass any notes a camera or editor put first.
    const buffer = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

type Lister = (folder: string) => Promise<Map<string, string>>;

/** A folder's files, by lower-cased name, as the card ignores letter case. */
export function folders(root: string): Lister {
  const seen = new Map<string, Promise<Map<string, string>>>();
  return (folder) => {
    let found = seen.get(folder);
    if (!found) {
      found = readdir(join(root, folder)).then(
        (names) => new Map(names.map((n) => [n.toLowerCase(), n])), () => new Map<string, string>());
      seen.set(folder, found);
    }
    return found;
  };
}

/** Rockbox replaces the characters a file name cannot hold. */
const fileName = (text: string) => text.replace(/[\\/:<>?*|]/g, '_').replace(/"/g, "'");

/** Picture files the player would look at for this song (apps/recorder/albumart.c). */
async function beside(list: Lister, track: Track): Promise<string[]> {
  const folder = posix.dirname(track.path) === '.' ? '' : posix.dirname(track.path);
  const parent = posix.dirname(folder) === '.' ? '' : posix.dirname(folder);
  const stem = posix.basename(track.path, posix.extname(track.path));
  const album = track.album ? fileName(track.album) : '';
  const places: [string, string[]][] = [
    [folder, [stem, album, 'cover']],
    ['.rockbox/albumart', [album ? fileName(`${track.albumArtist}-${track.album}`) : '']],
  ];
  if (folder) places.push([parent, [album, 'cover']]);
  const found: string[] = [];
  for (const [where, stems] of places) {
    const names = await list(where);
    const wanted = stems.filter(Boolean).flatMap((s) => ['jpeg', 'jpg', 'bmp'].map((e) => `${s}.${e}`));
    if (where === folder) wanted.push('folder.jpg');
    for (const name of wanted) {
      const real = names.get(name.toLowerCase());
      if (real) found.push(posix.join(where, real));
    }
  }
  return found;
}

/** A picture in the song's folder that the app shows, whether or not the player would. */
export async function folderPicture(list: Lister, path: string): Promise<string | null> {
  if (!path.includes('/')) return null;
  const folder = posix.dirname(path);
  const name = [...(await list(folder)).values()].find((n) => /^(cover|folder|front)\.(jpe?g|png)$/i.test(n));
  return name ? posix.join(folder, name) : null;
}

type Finding = Omit<CoverProblem, 'paths' | 'album' | 'artist'>;

async function judge(root: string, list: Lister, track: Track): Promise<Finding | null> {
  const { shown } = await readMeta(root, track.path);
  let reason: string | null = null;
  if (shown) {
    const info = pictureInfo(shown.data);
    reason = hidden(info, track.path);
    if (!reason) {
      return Math.max(info.width, info.height) > LARGEST_COVER
        ? { kind: 'large', reason: `The cover is larger than the player needs (${info.width} by ${info.height})`, fixable: true }
        : null;
    }
  }
  // The player falls back to a picture file when it cannot use the one in the song.
  for (const file of await beside(list, track)) {
    if (/\.bmp$/i.test(file)) return null;
    const info = pictureInfo(await start(join(root, file)));
    if (info.format === 'jpeg' && !info.progressive) return null;
  }
  if (reason) return { kind: 'hidden', reason, fixable: true };
  const other = await folderPicture(list, track.path);
  return other
    ? { kind: 'hidden', reason: `The player cannot use ${posix.basename(other)} in the song's folder`, fixable: true }
    : { kind: 'missing', reason: 'No cover', fixable: false };
}

/** The problems with these songs' covers, one entry for each album and kind of problem. */
export async function checkCovers(
  root: string,
  tracks: readonly Track[],
  onProgress: (done: number, total: number) => void = () => {},
): Promise<{ problems: CoverProblem[]; unread: number }> {
  const songs = tracks.filter((t) => canTag(t.path));
  const list = folders(root);
  const findings = new Array<Finding | null>(songs.length);
  let next = 0;
  let done = 0;
  let unread = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < songs.length) {
      const index = next++;
      findings[index] = await judge(root, list, songs[index]!).catch(() => {
        unread++;
        return null;
      });
      onProgress(++done, songs.length);
    }
  }));
  const grouped = new Map<string, CoverProblem>();
  songs.forEach((track, index) => {
    const finding = findings[index];
    if (!finding) return;
    const key = `${albumKey(track)}|${finding.reason}`;
    const group = grouped.get(key);
    if (group) group.paths.push(track.path);
    else grouped.set(key, { ...finding, album: track.album, artist: track.albumArtist, paths: [track.path] });
  });
  const problems = [...grouped.values()].sort((a, b) => a.album.localeCompare(b.album) || a.artist.localeCompare(b.artist));
  return { problems, unread };
}
