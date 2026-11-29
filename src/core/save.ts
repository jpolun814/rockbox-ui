/** The only code that writes to a card. It writes playlist files and nothing else. */
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { PlaylistChange } from '../shared/types.js';
import { nameProblem } from '../shared/edit.js';
import { parsePlaylist, writePlaylist } from './playlist.js';

/**
 * Turned on after the card's owner tried saving on the practice card. When off,
 * only a practice card, which carries a marker file, can be saved to.
 */
const REAL_CARD_SAVING = true;
export const PRACTICE_MARKER = '.rockbox/rockbox-ui-practice';

export async function canSave(root: string): Promise<boolean> {
  return REAL_CARD_SAVING || stat(join(root, PRACTICE_MARKER)).then(() => true, () => false);
}

const TEMP = '.rockbox-ui-saving';
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Writes and flushes, so that pulling the card straight afterwards loses nothing. */
async function writeFlushed(path: string, text: string): Promise<void> {
  const handle = await open(path, 'w');
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Applies all the changes, or none if any of them no longer fits what is on the card.
 * Every file that will be replaced or removed is first copied to `backupFolder`.
 * Returns that folder, or null when there was nothing to back up.
 */
export async function savePlaylists(
  folder: string,
  changes: readonly PlaylistChange[],
  backupFolder: string,
): Promise<string | null> {
  await mkdir(folder, { recursive: true });
  const present = await readdir(folder);
  const replaced = changes.flatMap((c) => (c.file === null ? [] : [c.file]));

  // 1. Check everything before touching anything.
  const targets: string[] = [];
  const plan: { from: string | null; to: string | null; text: string }[] = [];
  for (const change of changes) {
    let current: string | null = null;
    if (change.file !== null) {
      if (!present.includes(change.file)) throw new Error(`"${change.file}" is no longer on the card.`);
      current = await readFile(join(folder, change.file), 'utf8');
      if (current !== change.base) {
        throw new Error(`"${change.file}" has changed on the card since it was opened.`);
      }
      if (current.includes('�')) throw new Error(`"${change.file}" is not UTF-8 text.`);
    }
    if (change.name === null) {
      plan.push({ from: change.file, to: null, text: '' });
      continue;
    }
    const oldName = change.file?.slice(0, -extname(change.file).length);
    let to: string;
    if (change.file !== null && change.name === oldName) {
      to = change.file;
    } else {
      const problem = nameProblem(change.name, []);
      if (problem) throw new Error(`"${change.name}": ${problem}`);
      to = change.name + (change.file === null ? '.m3u8' : extname(change.file));
    }
    const clash =
      targets.some((t) => same(t, to)) ||
      present.some((name) => same(name, to) && !replaced.some((r) => same(r, name)));
    if (clash) throw new Error(`There is already a file called "${to}".`);
    targets.push(to);
    const like = current === null ? undefined : parsePlaylist(current);
    plan.push({ from: change.file, to, text: writePlaylist(change.entries, like) });
  }

  // 2. Back up.
  if (replaced.length) {
    await mkdir(backupFolder, { recursive: true });
    for (const file of replaced) await copyFile(join(folder, file), join(backupFolder, file));
  }

  // 3. Write new contents beside the old files, so a full or pulled card harms nothing.
  const writes = plan.filter((p) => p.to !== null);
  const temp = (index: number) => join(folder, `${TEMP}-${index}`);
  try {
    for (const [index, item] of writes.entries()) await writeFlushed(temp(index), item.text);
  } catch (error) {
    await Promise.all(writes.map((_, index) => rm(temp(index), { force: true })));
    throw error;
  }

  // 4. Swap them in. Old names go first: on this card "fav" and "Fav" are one file.
  for (const item of plan) {
    if (item.from !== null && item.from !== item.to) await rm(join(folder, item.from));
  }
  for (const [index, item] of writes.entries()) await rename(temp(index), join(folder, item.to!));

  return replaced.length ? backupFolder : null;
}
