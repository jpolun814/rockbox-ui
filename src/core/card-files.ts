/**
 * What the app keeps about a card, on the card itself, in a folder of its own inside
 * .rockbox.
 */
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFlushed } from './save.js';

export const FOLDER = '.rockbox/rockbox-ui';

/** What was read from each song, so the card opens quickly. */
export const SONGS = 'library.json';
/** A fingerprint of the sound of songs compared while looking for duplicates. */
export const MARKS = 'duplicates.json';
/** Songs given a cover of their own. */
export const COVERS = 'covers.json';
/** What smart playlists have heard. */
export const SOUNDS = 'sounds.bin';

export const cardFile = (root: string, name: string) => join(root, FOLDER, name);

export const makeFolder = async (root: string): Promise<void> => {
  await mkdir(join(root, FOLDER), { recursive: true });
};

/** Whole or not at all, and flushed, as the card may be pulled straight afterwards. */
export async function writeCardFile(root: string, name: string, text: string): Promise<void> {
  await makeFolder(root);
  const file = cardFile(root, name);
  await writeFlushed(`${file}.new`, text);
  await rename(`${file}.new`, file);
}
