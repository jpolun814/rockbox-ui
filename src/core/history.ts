/**
 * Play counts and ratings, which Rockbox keeps in its database on the card rather than
 * in the songs. The only things written here are a song's rating and file name, in that database, and
 * the setting that makes Rockbox record these, in its "fixed" settings file.
 *
 * Layout, from Rockbox 4.0's apps/tagcache.c: database_idx.tcd is a 24 byte header
 * (magic, size, count, serial, commit, dirty) and then one entry per song of 23 numbers
 * and a flag. Number 4 is where the song's file name sits in database_4.tcd.
 */
import { copyFile, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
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
export const AUTOUPDATE = 'tagcache_autoupdate';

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

/** Throws when the card's database is in no state to have a name changed in it. */
export async function checkDatabaseRename(root: string): Promise<void> {
  if ((await load(root))?.dirty) throw new Error("The player's database is unfinished. Update it on the player first.");
}

/**
 * Gives a song's entry in the database its new path, so that the player and the app
 * still know its play count and rating. Nothing is done for a song the database lacks.
 *
 * database_4.tcd holds the names one after another, each as its length, the entry it
 * belongs to and the text. Rockbox insists that each entry points exactly at its name,
 * so every entry after a name that changed length is moved along with it.
 */
export async function renameInDatabase(root: string, from: string, to: string, backupFolder: string): Promise<void> {
  const database = await load(root);
  const at = database?.entries.get(pathKey(from));
  if (!database || at === undefined) return;
  const { data, little } = database;
  const folder = join(root, '.rockbox');
  const names = await readFile(join(folder, NAMES));
  const seek = number(data, little, at + FILENAME * 4);
  const write = (buffer: Buffer, value: number, offset: number) =>
    little ? buffer.writeInt32LE(value, offset) : buffer.writeInt32BE(value, offset);

  // Every name the header counts must be there and fit, or names would move unnoticed.
  const unreadable = () => new Error("The player's database could not be read.");
  if (names.length < 12) throw unreadable();
  const starts = new Set<number>();
  let offset = 12;
  for (let left = number(names, little, 8); left > 0; left--) {
    if (offset + 8 > names.length) throw unreadable();
    const length = number(names, little, offset);
    if (length <= 0 || offset + 8 + length > names.length) throw unreadable();
    starts.add(offset);
    offset += 8 + length;
  }
  if (!starts.has(seek)) throw unreadable();
  const length = number(names, little, seek);
  const old = names.toString('utf8', seek + 8, seek + 8 + length).split('\0')[0]!;
  const text = Buffer.from(`${old.match(/^\/(<[^>]*>\/)?/)?.[0] ?? '/'}${to}\0`, 'utf8');
  const head = Buffer.from(names.subarray(seek, seek + 8));
  write(head, text.length, 0);
  const renamed = Buffer.concat([names.subarray(0, seek), head, text, names.subarray(seek + 8 + length)]);
  write(renamed, renamed.length - 12, 4);

  const master = Buffer.from(data);
  const moved = text.length - length;
  for (let entry = HEADER; entry < master.length; entry += ENTRY) {
    // A deleted entry holds a fingerprint of its old name here, not a position.
    if (number(data, little, entry + FLAG * 4) & DELETED) continue;
    const name = number(data, little, entry + FILENAME * 4);
    if (name > seek && starts.has(name)) write(master, name + moved, entry + FILENAME * 4);
  }

  await mkdir(backupFolder, { recursive: true });
  for (const file of [MASTER, NAMES]) await copyFile(join(folder, file), join(backupFolder, file));
  const replace = async (file: string, contents: Buffer) => {
    const temp = join(folder, `${file}.rockbox-ui-saving`);
    const handle = await open(temp, 'w');
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, join(folder, file));
  };
  // Marked unfinished while the two files disagree, so a pulled card is not misread.
  const unfinished = Buffer.from(data);
  write(unfinished, 1, 20);
  try {
    await replace(MASTER, unfinished);
    await replace(NAMES, renamed);
    await replace(MASTER, master);
  } catch (error) {
    await replace(NAMES, names);
    await replace(MASTER, data);
    throw error;
  }
  // The player's saved copy of the database in memory would still hold the old name.
  await rm(join(folder, 'database_state.tcd'), { force: true });
}

const settingsFile = (root: string, name: string) =>
  readFile(join(root, '.rockbox', name), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });

const line = (setting: string) => new RegExp(`^${setting}:[ \\t]*(\\S+)[ \\t]*\\r?$`, 'gm');

/** A setting's value, if it has been set. Fixed settings overrule ordinary ones. */
async function value(root: string, setting: string): Promise<string | undefined> {
  const text = `${await settingsFile(root, 'config.cfg')}\n${await settingsFile(root, 'fixed.cfg')}`;
  return [...text.matchAll(line(setting))].at(-1)?.[1];
}

export const isOn = async (root: string, setting: string): Promise<boolean> => (await value(root, setting)) === 'on';

/** True when the player is set not to use volume information, which it does as it comes. */
export const gainOff = async (root: string): Promise<boolean> => (await value(root, 'replaygain type')) === 'off';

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
