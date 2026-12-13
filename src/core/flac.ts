/**
 * The tags and cover picture inside FLAC files. Only the descriptive blocks before the
 * audio are rewritten.
 */
import type { TagChange, TagName } from '../shared/types.js';
import type { Meta, Picture, TagEdit } from './edits.js';
import type { Splice } from './splice.js';

const STREAMINFO = 0;
const PADDING = 1;
const COMMENT = 4;
const PICTURE = 6;
/** Room left after a file has had to grow, so the next change can be made in place. */
const SPARE = 8192;
const LARGEST = 0xffffff;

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

/** Where the picture's own bytes are within a picture block. */
function pictureData(block: Buffer): Buffer {
  let at = 4;
  at += 4 + block.readUInt32BE(at);
  at += 4 + block.readUInt32BE(at) + 16;
  return block.subarray(at + 4, at + 4 + block.readUInt32BE(at));
}

function changed(blocks: readonly Block[], { tags = {}, other = {}, picture, shown }: TagEdit): Block[] {
  let result = [...blocks];
  if (Object.keys(tags).length || Object.keys(other).length) {
    const at = result.findIndex((b) => b.type === COMMENT);
    const block = { type: COMMENT, data: comments(result[at]?.data, tags, other) };
    if (at < 0) result.splice(1, 0, block);
    else result[at] = block;
  }
  const first = () => result.findIndex((b) => b.type === PICTURE);
  const put = (data: Buffer, replace: boolean) => {
    const at = first();
    result.splice(at < 0 ? result.length : at, replace && at >= 0 ? 1 : 0, { type: PICTURE, data });
  };
  if (picture !== undefined) {
    // A new cover replaces the front and unlabelled pictures; back covers and the like stay.
    result = result.filter((b) => b.type !== PICTURE || (picture !== null && ![0, 3].includes(b.data.readUInt32BE(0))));
    // First among pictures, as the player and most programs show only the first.
    if (picture) put(pictureBlock(picture), false);
  }
  if (shown === null && first() >= 0) result.splice(first(), 1);
  if (shown) put('item' in shown ? shown.item : pictureBlock(shown), true);
  return result;
}

/** The change to a whole file, or null when it changes nothing. */
export function planFlac(file: Buffer, edit: TagEdit): Splice[] | null {
  const { prefix, blocks, audioStart } = parse(file);
  const from = Buffer.from(file.subarray(0, audioStart));
  const to = build(prefix, changed(blocks, edit), audioStart);
  return to.equals(from) ? null : [{ at: 0, from, to }];
}

/** Reads from the start of a file; throws if `head` stops before the audio. */
export function flacMeta(head: Buffer): Meta {
  const { blocks } = parse(head);
  const comment = blocks.find((b) => b.type === COMMENT);
  const picture = blocks.find((b) => b.type === PICTURE);
  return {
    other: comment ? listed(comment.data) : [],
    shown: picture ? { data: pictureData(picture.data), item: picture.data } : null,
  };
}
