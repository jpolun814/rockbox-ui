/**
 * Play counts and ratings, which Rockbox keeps in its database on the card rather than
 * in the songs. The only things written here are a song's rating, in that database, and
 * the setting that makes Rockbox record these, in its "fixed" settings file.
 *
 * Layout, from Rockbox 4.0's apps/tagcache.c: database_idx.tcd is a 24 byte header
 * (magic, size, count, serial, commit, dirty) and then one entry per song of 23 numbers
 * and a flag. Number 4 is where the song's file name sits in database_4.tcd.
 */
import { copyFile, mkdir, open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { History } from '../shared/types.js';
import { pathKey } from './playlist.js';

const MAGIC = 0x54434810;
const HEADER = 24;
const NUMBERS = 23;
const ENTRY = (NUMBERS + 1) * 4;
const FILENAME = 4;
const PLAYCOUNT = 15;
const RATING = 16;
const PLAYTIME = 17;
const LASTPLAYED = 18;
const FLAG = NUMBERS;
const DELETED = 0x1;
/** Rockbox's mark for "these numbers were set", which it keeps when it rebuilds. */
const CHANGED = 0x4;

const MASTER = 'database_idx.tcd';
const NAMES = 'database_4.tcd';
/** Rockbox's names for the settings that keep play counts, and a log of each play. */
export const RECORDING = 'gather runtime data';
export const LOGGING = 'play log';

interface Database {
  data: Buffer;
  little: boolean;
  /** Counts up with every play, so it says how long ago a song was last played. */
  serial: number;
  dirty: boolean;
  /** Where each song's entry starts, by pathKey of its path from the card's root. */
  entries: Map<string, number>;
}

const number = (data: Buffer, little: boolean, at: number) => (little ? data.readInt32LE(at) : data.readInt32BE(at));

/** Null when the card has no database. Throws when it has one that makes no sense. */
async function load(root: string): Promise<Database | null> {
  const folder = join(root, '.rockbox');
  const missing = (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  };
  const data = await readFile(join(folder, MASTER)).catch(missing);
  const names = data && (await readFile(join(folder, NAMES)).catch(missing));
  if (!data || !names) return null;
  const unreadable = () => new Error("The player's database could not be read.");
  if (data.length < HEADER) throw unreadable();
  const little = data.readUInt32LE(0) === MAGIC;
  if (!little && data.readUInt32BE(0) !== MAGIC) throw unreadable();
  const count = number(data, little, 8);
  if (count < 0 || data.length !== HEADER + count * ENTRY) throw unreadable();
  const entries = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const at = HEADER + i * ENTRY;
    if (number(data, little, at + FLAG * 4) & DELETED) continue;
    // A name is its length, an owner, and then the text, ending in a zero byte.
    const name = number(data, little, at + FILENAME * 4);
    if (name < 0 || name + 8 > names.length) continue;
    const length = number(names, little, name);
    if (length <= 0 || name + 8 + length > names.length) continue;
    const text = names.toString('utf8', name + 8, name + 8 + length).split('\0')[0]!;
    // "/<microSD0>/Album/Song.flac" is "Album/Song.flac" from the card's root.
    entries.set(pathKey(text.replace(/^\/(<[^>]*>\/)?/, '')), at);
  }
  return { data, little, serial: number(data, little, 12), dirty: number(data, little, 20) !== 0, entries };
}

/** Each song's history, by pathKey; null when the card has no database to read. */
export async function readHistory(root: string): Promise<Map<string, History> | null> {
  const database = await load(root).catch(() => null);
  if (!database) return null;
  const { data, little, serial, entries } = database;
  const value = (at: number, index: number) => number(data, little, at + index * 4);
  return new Map([...entries].map(([key, at]) => {
    const plays = value(at, PLAYCOUNT);
    return [key, {
      plays,
      listened: Math.max(0, value(at, PLAYTIME)),
      rating: Math.max(0, Math.min(10, value(at, RATING))),
      playsSince: plays > 0 ? Math.max(0, serial - 1 - value(at, LASTPLAYED)) : null,
    }];
  }));
}

/**
 * Sets the rating (0 to 10, 0 being none) of songs, by overwriting just those numbers,
 * so the file never changes size. The database is first copied into `backupFolder`,
 * unless that already holds a copy.
 */
export async function setRating(
  root: string,
  paths: readonly string[],
  rating: number,
  backupFolder: string,
): Promise<void> {
  if (!Number.isInteger(rating) || rating < 0 || rating > 10) throw new Error('That is not a rating.');
  const database = await load(root);
  if (!database) throw new Error('The player has no song database yet.');
  if (database.dirty) throw new Error("The player's database is unfinished. Update it on the player first.");
  const places = paths.map((path) => {
    const at = database.entries.get(pathKey(path));
    if (at === undefined) throw new Error("A song is not in the player's database yet. Update it on the player first.");
    return at;
  });

  const master = join(root, '.rockbox', MASTER);
  await mkdir(backupFolder, { recursive: true });
  await copyFile(master, join(backupFolder, MASTER), 1 /* keep the first copy */).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });

  const { data, little } = database;
  const handle = await open(master, 'r+');
  try {
    for (const at of places) {
      for (const [index, value] of [[RATING, rating], [FLAG, number(data, little, at + FLAG * 4) | CHANGED]] as const) {
        const bytes = Buffer.alloc(4);
        if (little) bytes.writeInt32LE(value);
        else bytes.writeInt32BE(value);
        await handle.write(bytes, 0, 4, at + index * 4);
      }
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
}

const settingsFile = (root: string, name: string) =>
  readFile(join(root, '.rockbox', name), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });

const line = (setting: string) => new RegExp(`^${setting}:[ \\t]*(\\S+)[ \\t]*\\r?$`, 'gm');

/** Whether a setting is on. Rockbox's fixed settings overrule its ordinary ones. */
export async function isOn(root: string, setting: string): Promise<boolean> {
  const text = `${await settingsFile(root, 'config.cfg')}\n${await settingsFile(root, 'fixed.cfg')}`;
  return [...text.matchAll(line(setting))].at(-1)?.[1] === 'on';
}

/**
 * Turns a setting on from the player's next start. The ordinary settings file is no use
 * for this, as a running player writes its own settings over it; fixed.cfg it only reads.
 */
export async function turnOn(root: string, setting: string): Promise<void> {
  const before = await settingsFile(root, 'fixed.cfg');
  const kept = before.replace(line(setting), '').replace(/\n{2,}/g, '\n').replace(/^\n/, '');
  const text = `${kept}${kept && !kept.endsWith('\n') ? '\n' : ''}${setting}: on\n`;
  const target = join(root, '.rockbox', 'fixed.cfg');
  const temp = `${target}.rockbox-ui-saving`;
  const handle = await open(temp, 'w');
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, target);
}
