/**
 * The only code that deletes songs from a card. A song goes only while another copy of it
 * stays, and only after every playlist that used it points at that copy instead.
 * Each song is first copied to the computer, so that a removal can be undone.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes } from 'node:fs/promises';
import { dirname, extname, join, posix } from 'node:path';
import { isAudio } from '../shared/formats.js';
import type { DuplicateChoice, PlaylistChange } from '../shared/types.js';
import { playlistFolder } from './rockbox.js';
import { cardPath, parsePlaylist, pathKey } from './playlist.js';
import { savePlaylists, writeFlushed } from './save.js';

export interface RemovalPlan {
  /** Paths from the card's root. */
  files: string[];
  changes: PlaylistChange[];
  /** What will happen to the playlists, one line each. */
  summary: string[];
}

export async function playlistFiles(root: string, folder = ''): Promise<string[]> {
  const found: string[] = [];
  for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
    if (item.name.startsWith('.') || item.name.toLowerCase() === 'system volume information') continue;
    const path = folder ? `${folder}/${item.name}` : item.name;
    if (item.isDirectory()) found.push(...(await playlistFiles(root, path)));
    else if (/\.m3u8?$/i.test(item.name)) found.push(path);
  }
  return found;
}

/** Works out everything a removal would do, and refuses if any part of it is unsafe. */
export async function planRemoval(root: string, choices: readonly DuplicateChoice[]): Promise<RemovalPlan> {
  const replacement = new Map<string, string>();
  const keepers = new Set(choices.map((c) => pathKey(c.keep.path)));
  const files: string[] = [];
  for (const { keep, remove } of choices) {
    for (const copy of [keep, ...remove]) {
      if (cardPath(`/${copy.path}`, '') !== copy.path || !isAudio(copy.path)) {
        throw new Error(`"${copy.path}" is not a song on the card.`);
      }
      const now = await stat(join(root, copy.path)).catch(() => null);
      if (!now || now.size !== copy.size || now.mtimeMs !== copy.mtimeMs) {
        throw new Error(`"${copy.path}" has changed since the card was checked. Check again.`);
      }
    }
    for (const copy of remove) {
      const key = pathKey(copy.path);
      if (keepers.has(key) || replacement.has(key)) {
        throw new Error(`"${copy.path}" was chosen both to keep and to remove.`);
      }
      replacement.set(key, keep.path);
      files.push(copy.path);
    }
  }

  const catalog = await playlistFolder(root);
  const changes: PlaylistChange[] = [];
  const summary: string[] = [];
  for (const file of await playlistFiles(root)) {
    const folder = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    const text = await readFile(join(root, file), 'utf8');
    const lines = parsePlaylist(text).lines.map((line) => {
      const path = cardPath(line.raw, folder);
      return { ...line, key: path === null ? null : pathKey(path) };
    });
    const affected = new Set(lines.flatMap((l) => (l.key && replacement.has(l.key) ? [pathKey(replacement.get(l.key)!)] : [])));
    if (!affected.size) continue;
    if (folder.toLowerCase() !== catalog.toLowerCase() || text.includes(String.fromCharCode(0xfffd))) {
      throw new Error(`The playlist "${file}" uses one of these songs and cannot be updated safely.`);
    }
    let moved = 0;
    let dropped = 0;
    const listed = new Set<string>();
    const entries = lines.flatMap(({ raw, comments, key }) => {
      const keep = key ? replacement.get(key) : undefined;
      const target = keep ? pathKey(keep) : key;
      // A list that held both copies would now name one file twice.
      if (target && affected.has(target)) {
        if (listed.has(target)) {
          dropped++;
          return [];
        }
        listed.add(target);
      }
      if (!keep) return [{ raw, comments }];
      moved++;
      const volume = raw.match(/^\/<[^>]+>\//)?.[0] ?? '/';
      return [{ raw: volume + keep, comments }];
    });
    const name = posix.basename(file, extname(file));
    changes.push({ file: posix.basename(file), base: text, name, entries });
    const parts = [];
    if (moved) parts.push(`${moved} ${moved === 1 ? 'entry' : 'entries'} switched to the kept copy`);
    if (dropped) parts.push(`${dropped} ${dropped === 1 ? 'repeat' : 'repeats'} removed`);
    summary.push(`"${name}": ${parts.join(', ')}`);
  }
  return { files, changes, summary };
}

/** What it takes to undo a removal. */
export interface Removal {
  /** Where the copies of the removed songs are, on the computer. */
  folder: string;
  files: { path: string; mtimeMs: number; hash: string }[];
  /** Each playlist that changed, as it was and as it was left. */
  playlists: { file: string; before: string; after: string }[];
}

const hashOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const read = (path: string) => readFile(path).catch(() => null);

/**
 * Copies the songs to `keep`, updates the playlists, then deletes the songs.
 * Throws while nothing has been deleted. After that, a failure is reported in
 * `problem`, so that what did happen can still be undone.
 */
export async function removeDuplicates(
  root: string,
  plan: RemovalPlan,
  playlistBackup: string,
  keep: string,
): Promise<{ removal: Removal; problem: string | null }> {
  const files: Removal['files'] = [];
  for (const path of plan.files) {
    const data = await readFile(join(root, path));
    const { mtimeMs } = await stat(join(root, path));
    const copy = join(keep, path);
    await mkdir(dirname(copy), { recursive: true });
    await writeFlushed(copy, data);
    const hash = hashOf(data);
    if (hashOf(await readFile(copy)) !== hash) throw new Error(`Could not keep a copy of "${path}".`);
    files.push({ path, mtimeMs, hash });
  }

  // Playlists first: if anything stops this, no song has been deleted yet.
  const folder = join(root, await playlistFolder(root));
  if (plan.changes.length) await savePlaylists(folder, plan.changes, playlistBackup);
  const playlists: Removal['playlists'] = [];
  for (const { file, base } of plan.changes) {
    playlists.push({ file: file!, before: base!, after: await readFile(join(folder, file!), 'utf8') });
  }

  let problem: string | null = null;
  try {
    for (const path of plan.files) await rm(join(root, path));
  } catch (error) {
    problem = (error as Error).message;
  }
  return { removal: { folder: keep, files, playlists }, problem };
}

/**
 * Puts the removed songs and the old playlists back. A playlist that has been
 * changed since is left alone and named in the result.
 */
export async function restoreRemoval(root: string, removal: Removal): Promise<{ changed: string[] }> {
  for (const { path, mtimeMs, hash } of removal.files) {
    const target = join(root, path);
    const there = await read(target);
    if (there) {
      if (hashOf(there) !== hash) throw new Error(`There is another file at "${path}" now.`);
      continue;
    }
    const data = await readFile(join(removal.folder, path));
    if (hashOf(data) !== hash) throw new Error(`The copy of "${path}" on the computer has changed.`);
    await mkdir(dirname(target), { recursive: true });
    // Beside the target first, so a full or pulled card leaves no half a song.
    const temp = join(dirname(target), '.rockbox-ui-restoring');
    try {
      await writeFlushed(temp, data);
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
    await utimes(target, new Date(), new Date(mtimeMs));
  }

  const folder = join(root, await playlistFolder(root));
  const changed: string[] = [];
  for (const { file, before, after } of removal.playlists) {
    const now = (await read(join(folder, file)))?.toString('utf8');
    if (now === before) continue;
    if (now !== after) {
      changed.push(file);
      continue;
    }
    const temp = join(folder, '.rockbox-ui-restoring');
    await writeFlushed(temp, before);
    await rename(temp, join(folder, file));
  }
  return { changed };
}
