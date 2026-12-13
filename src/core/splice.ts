/**
 * Replaces stretches of a file, which is all that changing a song's tags comes to: the
 * audio around them is carried over byte for byte.
 */
import { open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** The bytes `from`, found at `at`, are to become `to`. */
export interface Splice { at: number; from: Buffer; to: Buffer }

/** The same splices the other way round, with positions as they are once applied. */
export function invert(splices: readonly Splice[]): Splice[] {
  let moved = 0;
  return splices.map(({ at, from, to }) => {
    const back = { at: at + moved, from: to, to: from };
    moved += to.length - from.length;
    return back;
  });
}

const changed = (path: string) => new Error(`"${path}" has changed since.`);

/**
 * Every `from` must still be there. When no length changes, only those stretches are
 * read and written; otherwise a new copy is made beside the file and swapped in. Either
 * way the result is read back. `splices` are in order and do not overlap.
 */
export async function writeSplices(root: string, path: string, splices: readonly Splice[]): Promise<void> {
  const target = join(root, path);

  if (splices.every((s) => s.from.length === s.to.length)) {
    const handle = await open(target, 'r+');
    try {
      const at = async (position: number, length: number) => {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, position);
        return buffer.subarray(0, bytesRead);
      };
      for (const splice of splices) {
        if (!(await at(splice.at, splice.from.length)).equals(splice.from)) throw changed(path);
      }
      for (const { at: position, to } of splices) await handle.write(to, 0, to.length, position);
      await handle.sync();
      for (const splice of splices) {
        if (!(await at(splice.at, splice.to.length)).equals(splice.to)) throw new Error(`"${path}" was not written correctly.`);
      }
    } finally {
      await handle.close();
    }
    return;
  }

  const file = await readFile(target);
  if (!splices.every(({ at, from }) => file.subarray(at, at + from.length).equals(from))) throw changed(path);
  const parts: Buffer[] = [];
  let done = 0;
  for (const { at, from, to } of splices) {
    parts.push(file.subarray(done, at), to);
    done = at + from.length;
  }
  parts.push(file.subarray(done));
  const whole = Buffer.concat(parts);
  const temp = join(dirname(target), '.rockbox-ui-saving');
  try {
    const handle = await open(temp, 'w');
    try {
      await handle.writeFile(whole);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!(await readFile(temp)).equals(whole)) throw new Error(`"${path}" was not written correctly.`);
    // Swapped in by two renames rather than one: Windows then gives the new file the
    // old one's creation date, which is when the song was added.
    const old = join(dirname(target), `.${basename(target)}.rockbox-ui-replaced`);
    await rename(target, old);
    try {
      await rename(temp, target);
    } catch (error) {
      await rename(old, target);
      throw error;
    }
    await rm(old);
  } finally {
    await rm(temp, { force: true });
  }
}
