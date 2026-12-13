/**
 * Renames a song on the card, and takes everything that knows it by name along:
 * playlists, the player's database (so play counts and ratings stay), its play log,
 * and lyrics or a picture named after the song.
 */
import { readdir, readFile, rename, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { nameProblem } from '../shared/edit.js';
import { isAudio } from '../shared/formats.js';
import type { PlaylistChange } from '../shared/types.js';
import { checkDatabaseRename, renameInDatabase } from './history.js';
import { cardPath, parsePlaylist, pathKey } from './playlist.js';
import { renameInLogs } from './playlog.js';
import { playlistFiles } from './remove.js';
import { playlistFolder } from './rockbox.js';
import { savePlaylists } from './save.js';

const exists = (path: string) => stat(path).then(() => true, () => false);

/** The playlist changes that point every mention of one path at another. */
async function repoint(root: string, from: string, to: string): Promise<PlaylistChange[]> {
  const catalog = await playlistFolder(root);
  const changes: PlaylistChange[] = [];
  for (const file of await playlistFiles(root)) {
    const folder = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    const text = await readFile(join(root, file), 'utf8');
    let used = false;
    const entries = parsePlaylist(text).lines.map(({ raw, comments }) => {
      const path = cardPath(raw, folder);
      if (path === null || pathKey(path) !== pathKey(from)) return { raw, comments };
      used = true;
      const volume = raw.match(/^\/<[^>]+>\//)?.[0] ?? '/';
      return { raw: volume + to, comments };
    });
    if (!used) continue;
    if (folder.toLowerCase() !== catalog.toLowerCase() || text.includes(String.fromCharCode(0xfffd))) {
      throw new Error(`The playlist "${file}" uses this song and cannot be updated safely.`);
    }
    const name = posix.basename(file).replace(/\.m3u8?$/i, '');
    changes.push({ file: posix.basename(file), base: text, name, entries });
  }
  return changes;
}

/** The new path for a song given a new name, keeping its folder and type. */
export function renamedPath(from: string, name: string): string {
  const typed = name.trim();
  if (!typed) throw new Error('Give the file a name.');
  const problem = nameProblem(typed, []);
  if (problem) throw new Error(problem);
  return posix.join(posix.dirname(from), typed + posix.extname(from));
}

/** Playlists and the database are copied to `backup` before they change. */
export async function renameSong(root: string, from: string, to: string, backup: string): Promise<void> {
  if (cardPath(`/${from}`, '') !== from || !isAudio(from)) throw new Error(`"${from}" is not a song on the card.`);
  if (!(await exists(join(root, from)))) throw new Error(`"${from}" is no longer on the card.`);
  // The card ignores letter case, so a change of case only finds the file itself.
  if (pathKey(from) !== pathKey(to) && (await exists(join(root, to)))) {
    throw new Error(`There is already a file called "${posix.basename(to)}".`);
  }
  // Everything that could refuse is asked before anything changes.
  const changes = await repoint(root, from, to);
  await checkDatabaseRename(root);

  await rename(join(root, from), join(root, to));
  try {
    await renameInDatabase(root, from, to, backup);
    if (changes.length) await savePlaylists(join(root, await playlistFolder(root)), changes, backup);
  } catch (error) {
    await rename(join(root, to), join(root, from));
    await renameInDatabase(root, to, from, join(backup, 'undone'));
    throw error;
  }

  const stem = (path: string) => path.slice(0, path.length - posix.extname(path).length);
  const beside = await readdir(join(root, posix.dirname(from)));
  // Left alone when another song shares the old name, as they may belong to that one.
  const shared = beside.some((name) => isAudio(name)
    && pathKey(stem(name)) === pathKey(stem(posix.basename(from)))
    && pathKey(name) !== pathKey(posix.basename(to)));
  for (const extension of shared ? [] : ['.lrc', '.jpg', '.jpeg', '.bmp']) {
    const source = stem(from) + extension;
    const target = stem(to) + extension;
    if (!(await exists(join(root, source)))) continue;
    if (pathKey(source) === pathKey(target) || !(await exists(join(root, target)))) {
      await rename(join(root, source), join(root, target));
    }
  }
  // The log only feeds the Listening page, so failing here does not undo the rename.
  await renameInLogs(root, from, to).catch(() => {});
}
