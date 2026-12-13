/**
 * Changes the tags and cover picture inside FLAC files. Only the descriptive blocks
 * before the audio are rewritten; the audio is carried over byte for byte.
 */
import { open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { TagChange, TagName } from '../shared/types.js';

const STREAMINFO = 0;
const PADDING = 1;
const COMMENT = 4;
const PICTURE = 6;
/** Room left after a file has had to grow, so the next change can be made in place. */
const SPARE = 8192;
const LARGEST = 0xffffff;

export interface Picture { data: Buffer; width: number; height: number }

interface Block { type: number; data: Buffer }

/** The names each field goes by. The first is the one written. */
const KEYS: Record<TagName, string[]> = {
  title: ['TITLE'],
  artist: ['ARTIST'],
  album: ['ALBUM'],
  albumArtist: ['ALBUMARTIST', 'ALBUM ARTIST', 'ALBUM_ARTIST'],
  genre: ['GENRE'],
  year: ['DATE', 'YEAR'],
  trackNo: ['TRACKNUMBER'],
  discNo: ['DISCNUMBER'],
  composer: ['COMPOSER'],
};

/** Vorbis names are printable ASCII, without the "=" that ends them. */
const NAME = /^[ -<>-}]+$/;
const MAIN = new Set(Object.values(KEYS).flat());

/** An ID3 tag if one was stuck on the front, then the blocks, up to the audio. */
function parse(file: Buffer): { prefix: Buffer; blocks: Block[]; audioStart: number } {
  const bad = () => new Error('This is not a FLAC file the app can change.');
  let at = 0;
  if (file.toString('latin1', 0, 3) === 'ID3' && file.length > 10) {
    const size = (file[6]! << 21) | (file[7]! << 14) | (file[8]! << 7) | file[9]!;
    at = 10 + size + (file[5]! & 0x10 ? 10 : 0);
  }
  const prefix = file.subarray(0, at);
  if (file.toString('latin1', at, at + 4) !== 'fLaC') throw bad();
  at += 4;
  const blocks: Block[] = [];
  for (let last = false; !last;) {
    if (at + 4 > file.length) throw bad();
    last = !!(file[at]! & 0x80);
    const length = file.readUIntBE(at + 1, 3);
    if (at + 4 + length > file.length) throw bad();
    blocks.push({ type: file[at]! & 0x7f, data: file.subarray(at + 4, at + 4 + length) });
    at += 4 + length;
  }
  if (blocks[0]?.type !== STREAMINFO) throw bad();
  return { prefix, blocks, audioStart: at };
}

/** The new bytes to go before the audio, the same length as the old ones whenever they fit. */
function build(prefix: Buffer, blocks: readonly Block[], oldLength: number): Buffer {
  const kept = blocks.filter((b) => b.type !== PADDING);
  if (kept.some((b) => b.data.length > LARGEST)) throw new Error('That picture is too large for a FLAC file.');
  const used = prefix.length + 4 + kept.reduce((sum, b) => sum + 4 + b.data.length, 0);
  const room = oldLength - used;
  if (room !== 0) {
    const size = room >= 4 && room - 4 <= LARGEST ? room - 4 : SPARE;
    kept.push({ type: PADDING, data: Buffer.alloc(size) });
  }
  const parts = [prefix, Buffer.from('fLaC')];
  kept.forEach((block, i) => {
    const head = Buffer.alloc(4);
    head[0] = block.type | (i === kept.length - 1 ? 0x80 : 0);
    head.writeUIntBE(block.data.length, 1, 3);
    parts.push(head, block.data);
  });
  return Buffer.concat(parts);
}

const sized = (text: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(text.length);
  return Buffer.concat([length, text]);
};

/** The comment block with the changed fields replaced, and every other comment as it was. */
function comments(old: Buffer | undefined, change: TagChange, other: Record<string, string[]>): Buffer {
  let at = 0;
  const next = () => {
    const length = old!.readUInt32LE(at);
    const text = old!.subarray(at + 4, at + 4 + length);
    at += 4 + length;
    return text;
  };
  const vendor = old ? next() : Buffer.from('Rockbox UI');
  let entries: Buffer[] = [];
  if (old) {
    const count = old.readUInt32LE(at);
    at += 4;
    entries = Array.from({ length: count }, next);
  }
  const keyOf = (entry: Buffer) => entry.toString('utf8').split('=')[0]!.toUpperCase();
  for (const [name, value] of Object.entries(change) as [TagName, string][]) {
    const keys = KEYS[name];
    const found = entries.findIndex((e) => keys.includes(keyOf(e)));
    // "3/12" keeps its total when only the number changes.
    const total = found >= 0 && (name === 'trackNo' || name === 'discNo')
      ? entries[found]!.toString('utf8').match(/=\s*\d+(\/\d+)\s*$/)?.[1] ?? '' : '';
    const values = (name === 'genre' ? value.split(',') : [value]).map((v) => v.trim()).filter(Boolean);
    const added = values.map((v) => Buffer.from(`${keys[0]}=${v}${total}`, 'utf8'));
    const rest = entries.filter((e) => !keys.includes(keyOf(e)));
    rest.splice(found < 0 ? rest.length : Math.min(found, rest.length), 0, ...added);
    entries = rest;
  }
  for (const [given, values] of Object.entries(other)) {
    const key = given.trim().toUpperCase();
    if (!NAME.test(key)) throw new Error(`"${given}" cannot be used as a tag name.`);
    // These have boxes of their own, and the picture is changed as a picture.
    if (MAIN.has(key) || key === 'METADATA_BLOCK_PICTURE') throw new Error(`"${given}" has a box of its own above.`);
    const found = entries.findIndex((e) => keyOf(e) === key);
    const rest = entries.filter((e) => keyOf(e) !== key);
    const added = values.filter((v) => v.trim()).map((v) => Buffer.from(`${key}=${v}`, 'utf8'));
    rest.splice(found < 0 ? rest.length : Math.min(found, rest.length), 0, ...added);
    entries = rest;
  }
  const count = Buffer.alloc(4);
  count.writeUInt32LE(entries.length);
  return Buffer.concat([sized(vendor), count, ...entries.map(sized)]);
}

/** The tags in a comment block, without those that have boxes of their own. */
function listed(block: Buffer): [string, string][] {
  let at = 4 + block.readUInt32LE(0);
  const count = block.readUInt32LE(at);
  at += 4;
  const tags: [string, string][] = [];
  for (let i = 0; i < count; i++) {
    const length = block.readUInt32LE(at);
    const text = block.toString('utf8', at + 4, at + 4 + length);
    at += 4 + length;
    const split = text.indexOf('=');
    const key = text.slice(0, split).toUpperCase();
    if (split > 0 && !MAIN.has(key) && key !== 'METADATA_BLOCK_PICTURE') tags.push([key, text.slice(split + 1)]);
  }
  return tags;
}

/** Every other tag in a file. Only as much of the file is read as holds them. */
export async function readTags(root: string, path: string): Promise<[string, string][]> {
  if (!/\.flac$/i.test(path)) return [];
  const handle = await open(join(root, path), 'r');
  try {
    const { size } = await handle.stat();
    for (let length = 65536; ; length *= 4) {
      const head = Buffer.alloc(Math.min(length, size));
      await handle.read(head, 0, head.length, 0);
      try {
        const block = parse(head).blocks.find((b) => b.type === COMMENT);
        return block ? listed(block.data) : [];
      } catch (error) {
        if (head.length === size) throw error;
      }
    }
  } finally {
    await handle.close();
  }
}

function pictureBlock({ data, width, height }: Picture): Buffer {
  const numbers = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => bytes.writeUInt32BE(v, i * 4));
    return bytes;
  };
  const mime = Buffer.from('image/jpeg');
  // 3 is "front cover"; no description; 24 bit colour.
  return Buffer.concat([numbers(3, mime.length), mime, numbers(0, width, height, 24, 0, data.length), data]);
}

function changed(
  blocks: readonly Block[], change: TagChange, picture: Picture | null | undefined, other: Record<string, string[]>,
): Block[] {
  let result = [...blocks];
  if (Object.keys(change).length || Object.keys(other).length) {
    const at = result.findIndex((b) => b.type === COMMENT);
    const block = { type: COMMENT, data: comments(result[at]?.data, change, other) };
    if (at < 0) result.splice(1, 0, block);
    else result[at] = block;
  }
  if (picture !== undefined) {
    // A new cover replaces the front and unlabelled pictures; back covers and the like stay.
    result = result.filter((b) => b.type !== PICTURE || (picture !== null && ![0, 3].includes(b.data.readUInt32BE(0))));
    // First among pictures, as the player and most programs show only the first.
    if (picture) {
      const first = result.findIndex((b) => b.type === PICTURE);
      result.splice(first < 0 ? result.length : first, 0, { type: PICTURE, data: pictureBlock(picture) });
    }
  }
  return result;
}

/** What goes before the audio, before and after one change to one file. */
export interface HeaderChange { path: string; before: Buffer; after: Buffer }

/** Works out the change without writing it, or null when it changes nothing. */
export async function planTags(
  root: string, path: string, change: TagChange, picture: Picture | null | undefined,
  other: Record<string, string[]> = {},
): Promise<HeaderChange | null> {
  if (!/\.flac$/i.test(path)) throw new Error(`Only FLAC files can be changed, and "${path}" is not one.`);
  const file = await readFile(join(root, path));
  const { prefix, blocks, audioStart } = parse(file);
  const before = Buffer.from(file.subarray(0, audioStart));
  const after = build(prefix, changed(blocks, change, picture, other), audioStart);
  return after.equals(before) ? null : { path, before, after };
}

/**
 * Replaces what goes before the audio. `from` must still be there. When the length is
 * the same only those bytes are written; otherwise a new copy is made beside the file
 * and swapped in. Either way the result is read back.
 */
export async function writeHeader(root: string, path: string, from: Buffer, to: Buffer): Promise<void> {
  const target = join(root, path);
  const file = await readFile(target);
  if (!file.subarray(0, from.length).equals(from)) throw new Error(`"${path}" has changed since.`);

  if (from.length === to.length) {
    const handle = await open(target, 'r+');
    try {
      await handle.write(to, 0, to.length, 0);
      await handle.sync();
      const written = Buffer.alloc(to.length);
      await handle.read(written, 0, to.length, 0);
      if (!written.equals(to)) throw new Error(`"${path}" was not written correctly.`);
    } finally {
      await handle.close();
    }
    return;
  }

  const whole = Buffer.concat([to, file.subarray(from.length)]);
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
