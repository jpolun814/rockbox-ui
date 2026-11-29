/** Small cover pictures: from inside the song, or else an image in its folder. Read-only. */
import { nativeImage } from 'electron';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseFile } from 'music-metadata';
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

export function coverFor(root: string, track: Track, large = false): Promise<Buffer | null> {
  const width = large ? LARGE : SMALL;
  const folder = track.path.slice(0, track.path.lastIndexOf('/') + 1);
  const key = `${root}|${folder}|${albumKey(track)}|${width}`;
  let found = cache.get(key);
  if (!found) {
    found = limited(() => read(root, track.path, width)).catch(() => null);
    cache.set(key, found);
  }
  return found;
}

export const forgetCovers = (): void => cache.clear();
