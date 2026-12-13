/**
 * Copies the card to a folder on the computer. The card is only ever read.
 *
 * Nothing in the backup is ever deleted or written over: when a file on the card has
 * changed, the older copy is moved into "Earlier versions" first, so a file that has
 * been damaged on the card cannot take the place of a good one.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, realpath, rename, rm, stat, statfs, utimes, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { FOLDER, MARKS, SONGS } from './card-files.js';

/** Where the copy of the card sits inside the backup folder. */
export const COPY = 'Card';
export const EARLIER = 'Earlier versions';
const MARKER = 'rockbox-ui-backup.txt';

/** Folders and files that computers leave on drives for themselves. */
const SYSTEM = /^(System Volume Information|\$RECYCLE\.BIN|\.Trashes|\.Trash-\d+|\.Spotlight-V100|\.fseventsd|\.TemporaryItems|FOUND\.\d+|\._.*|\.DS_Store|Thumbs\.db|desktop\.ini)$/i;

export interface BackupFile {
  /** From the top of the card, with forward slashes. */
  path: string;
  size: number;
  /** When the card says it was last changed, in milliseconds. */
  time: number;
  /**
   * "new" has no copy yet; "changed" differs in size; "check" has the same size but
   * another time, so only reading both can tell.
   */
  why: 'new' | 'changed' | 'check';
}

export interface BackupPlan {
  files: BackupFile[];
  /** Bytes of the files that are new or changed. */
  bytes: number;
  /** Files already safely there. */
  kept: number;
}

export interface BackupResult {
  copied: number;
  /** Files that could not be copied, with why. */
  failed: string[];
  cancelled: boolean;
}

const inside = (parent: string, child: string): boolean => {
  const from = relative(parent, child);
  return from === '' || (!from.startsWith(`..${sep}`) && from !== '..' && !isAbsolute(from));
};

/** The folder to back up into, for the one the user picked. */
export async function backupFolder(card: string, picked: string): Promise<string> {
  const [from, to] = await Promise.all([realpath(card), realpath(picked)]);
  if (inside(from, to)) throw new Error('Choose a folder on your computer or another drive, not on the card.');
  const names = await readdir(to);
  // A folder with other things in it gets a folder of its own inside.
  const folder = !names.length || names.includes(MARKER) ? to : join(to, 'Rockbox backup');
  if (inside(folder, from)) throw new Error('That folder holds the card itself.');
  return folder;
}

async function walk(root: string, under: string, found: { path: string; size: number; time: number }[]): Promise<void> {
  for (const entry of await readdir(join(root, under), { withFileTypes: true })) {
    if (SYSTEM.test(entry.name)) continue;
    // Worked out from the songs, so there is nothing to keep, and they change often.
    if (under === FOLDER && (entry.name === SONGS || entry.name === MARKS)) continue;
    const path = under ? `${under}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await walk(root, path, found);
    else if (entry.isFile()) {
      const info = await stat(join(root, path));
      found.push({ path, size: info.size, time: info.mtimeMs });
    }
  }
}

/** What a backup would copy now. */
export async function planBackup(card: string, folder: string): Promise<BackupPlan> {
  const all: { path: string; size: number; time: number }[] = [];
  await walk(card, '', all);
  const files: BackupFile[] = [];
  for (const file of all) {
    const copy = await stat(join(folder, COPY, file.path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    // Cards keep times to the nearest two seconds.
    const why = !copy ? 'new' : copy.size !== file.size ? 'changed' : Math.abs(copy.mtimeMs - file.time) > 2000 ? 'check' : null;
    if (why) files.push({ ...file, why });
  }
  return {
    files,
    bytes: files.reduce((sum, f) => sum + (f.why === 'check' ? 0 : f.size), 0),
    kept: all.length - files.length,
  };
}

async function hashOf(path: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Copies beside the target, and only takes its place once the copy reads back the same. */
async function copyChecked(from: string, part: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(
    createReadStream(from),
    async function* (source) {
      for await (const chunk of source) {
        hash.update(chunk as Buffer);
        yield chunk;
      }
    },
    createWriteStream(part),
    { signal },
  );
  const handle = await open(part, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  const read = hash.digest('hex');
  if ((await hashOf(part, signal)) !== read) throw new Error('the copy does not match the card');
  return read;
}

export async function runBackup(
  card: string,
  folder: string,
  plan: BackupPlan,
  options: { stamp: string; signal?: AbortSignal; progress?: (done: number, total: number, path: string) => void },
): Promise<BackupResult> {
  const { signal, progress, stamp } = options;
  await mkdir(folder, { recursive: true });
  const space = await statfs(folder);
  if (plan.bytes > space.bavail * space.bsize) throw new Error('There is not enough room in that folder.');
  await writeFile(
    join(folder, MARKER),
    `Backup of a Rockbox card, made by Rockbox UI.\n"${COPY}" holds the card as it was at the last backup, `
    + `plus anything since removed from it.\n"${EARLIER}" holds older copies of files that later changed.\n`,
    'utf8',
  );
  const total = plan.files.reduce((sum, f) => sum + f.size, 0);
  let done = 0;
  const result: BackupResult = { copied: 0, failed: [], cancelled: false };
  for (const file of plan.files) {
    if (signal?.aborted) break;
    progress?.(done, total, file.path);
    const from = join(card, file.path);
    const target = join(folder, COPY, file.path);
    const part = `${target}.part-of-backup`;
    const when = new Date(file.time);
    try {
      await mkdir(dirname(target), { recursive: true });
      if (file.why === 'check' && (await hashOf(from, signal)) === (await hashOf(target, signal))) {
        // The same file with another time: note the time, so it is not read again.
        await utimes(target, when, when);
      } else {
        await copyChecked(from, part, signal);
        await utimes(part, when, when);
        if (file.why !== 'new') {
          const aside = join(folder, EARLIER, stamp, file.path);
          await mkdir(dirname(aside), { recursive: true });
          await rename(target, aside);
        }
        await rename(part, target);
        result.copied++;
      }
    } catch (error) {
      // Only ever the unfinished copy this run made.
      await rm(part, { force: true });
      if (signal?.aborted) break;
      result.failed.push(`${file.path}: ${(error as Error).message}`);
      // With the card gone, every other file would fail the same way.
      if (!(await stat(card).then(() => true, () => false))) break;
    }
    done += file.size;
  }
  result.cancelled = !!signal?.aborted;
  return result;
}
