/**
 * Unpacks downloaded zips into the Music folder and onto the card.
 * It only ever adds files: nothing that already exists is replaced, in either place.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open as openFile, rename, rm, stat, statfs } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { isAudio } from '../shared/formats.js';
import type { ImportFile, ImportPlan, ImportStatus } from '../shared/types.js';
import { PRACTICE_MARKER } from './save.js';

/** Stays off for a real card until its owner has tried importing on the practice card. */
const REAL_CARD_IMPORT = false;

/** Besides songs, the card gets cover pictures. The Music folder gets everything. */
const forCard = (path: string): boolean => isAudio(path) || /\.(jpe?g|png)$/i.test(path);
const TEMP = '.rockbox-ui-importing';

const exists = (path: string) => stat(path).then(() => true, () => false);
const isPractice = (root: string) => exists(join(root, PRACTICE_MARKER));

export const canImport = async (root: string): Promise<boolean> =>
  REAL_CARD_IMPORT || isPractice(root);

/** A practice card keeps its own pretend Music folder beside it, away from the real one. */
export async function musicFolderFor(root: string, realMusic: string): Promise<string> {
  return (await isPractice(root)) ? `${root.replace(/[\\/]+$/, '')}-music` : realMusic;
}

/**
 * The path a zip entry may be written to, or null to leave it out.
 * Refuses anything that could land outside the chosen folder.
 */
export function safeName(name: string): string | null {
  const parts = name.replace(/\\/g, '/').split('/').filter((p) => p !== '');
  if (!parts.length || name.endsWith('/') || name.startsWith('/')) return null;
  // Dot names include "..", and the extras that macOS adds to zips.
  if (parts.some((p) => p.startsWith('.') || p === '__MACOSX' || /^[a-z]:$/i.test(p))) return null;
  // Characters and endings that neither the card nor Windows can hold.
  return parts.map((p) => p.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || '_').join('/');
}

/** Zips do not always say how their names are encoded; UTF-8 is by far the most likely. */
function entryName(entry: Entry): string {
  const raw = entry.fileName as unknown as Buffer;
  const text = raw.toString('utf8');
  return text.includes(String.fromCharCode(0xfffd)) ? raw.toString('latin1') : text;
}

/** Calls `visit` for each entry in turn. */
function eachEntry(path: string, visit: (entry: Entry, zip: ZipFile) => Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, decodeStrings: false, autoClose: true }, (error, zip) => {
      if (error) return reject(error);
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', (entry: Entry) => {
        visit(entry, zip).then(() => zip.readEntry(), (problem) => {
          zip.close();
          reject(problem);
        });
      });
      zip.readEntry();
    });
  });
}

async function fileCrc(path: string): Promise<number> {
  let value = 0;
  for await (const chunk of createReadStream(path)) value = crc32(chunk as Buffer, value);
  return value;
}

async function statusAt(path: string, entry: Entry): Promise<ImportStatus> {
  const found = await stat(path).catch(() => null);
  if (!found) return 'add';
  if (!found.isFile() || found.size !== entry.uncompressedSize) return 'differs';
  return (await fileCrc(path)) === entry.crc32 ? 'have' : 'differs';
}

export async function planImport(
  zips: readonly string[],
  root: string,
  music: string,
): Promise<ImportPlan> {
  const files: ImportFile[] = [];
  const problems: string[] = [];
  const claimed = new Set<string>();
  for (const zip of zips) {
    const found: ImportFile[] = [];
    try {
      await eachEntry(zip, async (entry) => {
        const path = safeName(entryName(entry));
        // The card ignores letter case.
        if (path === null || claimed.has(path.toLowerCase())) return;
        claimed.add(path.toLowerCase());
        found.push({
          zip,
          path,
          size: entry.uncompressedSize,
          card: forCard(path) ? await statusAt(join(root, path), entry) : 'skip',
          music: await statusAt(join(music, path), entry),
        });
      });
    } catch (error) {
      problems.push(`${basename(zip)} could not be read: ${(error as Error).message}`);
      continue;
    }
    if (found.some((f) => isAudio(f.path))) files.push(...found);
    else problems.push(`${basename(zip)} has no songs in it.`);
  }
  const cardBytes = files.reduce((sum, f) => sum + (f.card === 'add' ? f.size : 0), 0);
  const space = await statfs(root);
  const cardFree = space.bavail * space.bsize;
  if (cardBytes > cardFree) problems.push('There is not enough room on the card.');
  files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  return { root, music, files, cardBytes, cardFree, problems, allowed: await canImport(root) };
}

/** Writes beside the target and renames when complete, so a half-written song never stays. */
async function writeNew(source: NodeJS.ReadableStream, target: string, entry: Entry): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temp = join(dirname(target), TEMP);
  let crc = 0;
  let size = 0;
  try {
    await pipeline(source, new Transform({
      transform(chunk: Buffer, _encoding, done) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        done(null, chunk);
      },
    }), createWriteStream(temp));
    if (crc !== entry.crc32 || size !== entry.uncompressedSize) {
      throw new Error(`"${basename(target)}" is damaged in the zip.`);
    }
    const handle = await openFile(temp, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Looked at again here, because renaming would replace whatever had appeared.
    if (await exists(target)) throw new Error(`"${target}" appeared during the import.`);
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

export interface ImportResult {
  /** Songs newly on the card, as paths from its root. */
  cardSongs: string[];
  cardFiles: number;
  musicFiles: number;
}

export async function runImport(
  plan: ImportPlan,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<ImportResult> {
  if (!(await canImport(plan.root))) throw new Error('Importing to this card is switched off.');
  if (plan.cardBytes > plan.cardFree) throw new Error('There is not enough room on the card.');
  const result: ImportResult = { cardSongs: [], cardFiles: 0, musicFiles: 0 };
  const total = plan.files.reduce((n, f) => n + Number(f.music === 'add') + Number(f.card === 'add'), 0);
  let done = 0;
  // The Music folder first: it is where purchases are kept safe.
  for (const place of ['music', 'card'] as const) {
    const base = place === 'music' ? plan.music : plan.root;
    for (const zip of new Set(plan.files.map((f) => f.zip))) {
      const wanted = new Map(
        plan.files.filter((f) => f.zip === zip && f[place] === 'add').map((f) => [f.path, f]),
      );
      if (!wanted.size) continue;
      await eachEntry(zip, async (entry, archive) => {
        const path = safeName(entryName(entry));
        const file = path === null ? undefined : wanted.get(path);
        if (!file) return;
        wanted.delete(file.path);
        const source = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
          archive.openReadStream(entry, (error, stream) => (error ? reject(error) : resolve(stream)));
        });
        await writeNew(source, join(base, file.path), entry);
        if (place === 'music') result.musicFiles++;
        else {
          result.cardFiles++;
          if (isAudio(file.path)) result.cardSongs.push(file.path);
        }
        onProgress(++done, total);
      });
      if (wanted.size) throw new Error(`${basename(zip)} changed since it was chosen.`);
    }
  }
  return result;
}
