/** Cover pictures: from inside the song, or else an image in its folder. */
import { nativeImage } from 'electron';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseFile } from 'music-metadata';
import { cardFile, COVERS, writeCardFile } from '../core/card-files.js';
import { albumKey } from '../shared/browse.js';
import type { Track } from '../shared/types.js';

/** Rows need small pictures; covers shown big need more detail. */
const SMALL = 96;
const LARGE = 360;
// Songs of one album share a cover, so each album is read once.
const cache = new Map<string, Promise<Buffer | null>>();
// A few at a time, so that pictures never crowd out the music being streamed.
let running = 0;
const waiting: (() => void)[] = [];

async function limited<T>(job: () => Promise<T>): Promise<T> {
  while (running >= 3) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await job();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function shrink(data: Buffer, width: number): Buffer | null {
  const image = nativeImage.createFromBuffer(data);
  if (image.isEmpty()) return null;
  return image.resize({ width, quality: 'good' }).toJPEG(85);
}

async function read(root: string, path: string, width: number): Promise<Buffer | null> {
  const file = join(root, path);
  const picture = await parseFile(file).then((m) => m.common.picture?.[0], () => undefined);
  if (picture) {
    const small = shrink(Buffer.from(picture.data), width);
    if (small) return small;
  }
  // A picture beside the loose songs at the top of the card would not be theirs.
  if (!path.includes('/')) return null;
  const names = await readdir(dirname(file)).catch(() => []);
  const image = names.find((name) => /^(cover|folder|front)\.(jpe?g|png)$/i.test(name));
  return image ? shrink(await readFile(join(dirname(file), image)), width) : null;
}

/** Songs given a cover of their own here, so it is not taken to be the whole album's. */
let own = new Set<string>();
let ownRoot = '';

export async function loadOwnCovers(root: string): Promise<void> {
  ownRoot = root;
  own = new Set(await readFile(cardFile(root, COVERS), 'utf8').then((t) => JSON.parse(t) as string[]).catch(() => []));
}

export async function setOwnCovers(add: readonly string[], drop: readonly string[]): Promise<void> {
  const before = JSON.stringify([...own]);
  for (const path of drop) own.delete(path);
  for (const path of add) own.add(path);
  const after = JSON.stringify([...own]);
  if (ownRoot && after !== before) await writeCardFile(ownRoot, COVERS, after).catch(() => {});
}

export const hasOwnCover = (path: string): boolean => own.has(path);

/** A picture as the player can show it: a JPEG of the ordinary kind, not too large. */
export function prepareCover(data: Buffer): { data: Buffer; width: number; height: number } {
  const image = nativeImage.createFromBuffer(data);
  if (image.isEmpty()) throw new Error('That picture could not be read. Choose a JPEG or PNG.');
  const { width, height } = image.getSize();
  const largest = 1000;
  // "Progressive" JPEGs, marked FF C2, are not shown by the player.
  const ordinary = data[0] === 0xff && data[1] === 0xd8 && data.includes(Buffer.from([0xff, 0xc0]))
    && !data.includes(Buffer.from([0xff, 0xc2]));
  if (ordinary && width <= largest && height <= largest) return { data, width, height };
  const scale = Math.min(1, largest / Math.max(width, height));
  const resized = scale < 1
    ? image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }) : image;
  return { data: resized.toJPEG(92), ...resized.getSize() };
}

export function coverFor(root: string, track: Track, large = false): Promise<Buffer | null> {
  const width = large ? LARGE : SMALL;
  const folder = track.path.slice(0, track.path.lastIndexOf('/') + 1);
  const key = `${root}|${own.has(track.path) ? track.path : `${folder}|${albumKey(track)}`}|${width}`;
  let found = cache.get(key);
  if (!found) {
    found = limited(() => read(root, track.path, width)).catch(() => null);
    cache.set(key, found);
  }
  return found;
}

export const forgetCovers = (): void => cache.clear();
