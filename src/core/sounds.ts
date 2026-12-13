/**
 * What has been heard, kept in one file on the card so that no computer has to listen
 * again. The player ignores it. A line of JSON lists the songs, and their numbers follow.
 */
import { open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { SIZE, type Sound } from '../shared/smart.js';
import { FOLDER, makeFolder, SOUNDS } from './card-files.js';

export const FILE = `${FOLDER}/${SOUNDS}`;
/** Numbers from another model, or heard another way, mean nothing here. */
export const MODEL = 'larger_clap_music_and_speech q8, 1';

export async function readSounds(root: string): Promise<Map<string, Sound>> {
  const found = new Map<string, Sound>();
  let data: Buffer;
  try {
    data = await readFile(join(root, FILE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return found;
    throw error;
  }
  const end = data.indexOf(10);
  let head: { model: string; songs: [string, number, 1 | 2][] };
  try {
    head = JSON.parse(data.toString('utf8', 0, end)) as typeof head;
    if (head.model !== MODEL || data.length < end + 1 + head.songs.length * SIZE * 4) return found;
  } catch {
    // A file cut short or from something else is worth no more than none.
    return found;
  }
  head.songs.forEach(([path, size, stage], index) => {
    const vector = new Float32Array(SIZE);
    for (let i = 0; i < SIZE; i++) vector[i] = data.readFloatLE(end + 1 + (index * SIZE + i) * 4);
    found.set(path, { size, stage, vector });
  });
  return found;
}

export async function writeSounds(root: string, sounds: ReadonlyMap<string, Sound>): Promise<void> {
  const songs = [...sounds];
  const head = Buffer.from(`${JSON.stringify({ model: MODEL, songs: songs.map(([path, s]) => [path, s.size, s.stage]) })}\n`);
  const numbers = Buffer.alloc(songs.length * SIZE * 4);
  songs.forEach(([, sound], index) => {
    for (let i = 0; i < SIZE; i++) numbers.writeFloatLE(sound.vector[i]!, (index * SIZE + i) * 4);
  });
  await makeFolder(root);
  const target = join(root, FILE);
  // Whole or not at all: hours of listening are in it.
  const handle = await open(`${target}.new`, 'w');
  try {
    await handle.writeFile(Buffer.concat([head, numbers]));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(`${target}.new`, target);
}
