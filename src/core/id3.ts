/**
 * The ID3 tags of MP3 files: the ID3v2 tag at the front, and the short ID3v1 one some
 * files also carry at the end. Frames the app does not change are carried over as they are.
 */
import type { TagChange, TagName } from '../shared/types.js';
import type { Meta, Picture, TagEdit } from './edits.js';
import type { Splice } from './splice.js';

interface Frame { id: string; flags: number; data: Buffer }
interface Tag { version: 3 | 4; frames: Frame[]; length: number }

/** Room left after a tag has had to grow, so the next change can be made in place. */
const SPARE = 4096;

const bad = (why = 'Its tags are damaged.') => new Error(`This MP3 file cannot be changed. ${why}`);

const syncsafe = (b: Buffer, at: number) => {
  if ((b[at]! | b[at + 1]! | b[at + 2]! | b[at + 3]!) & 0x80) throw bad();
  return (b[at]! << 21) | (b[at + 1]! << 14) | (b[at + 2]! << 7) | b[at + 3]!;
};
const putSyncsafe = (b: Buffer, value: number, at: number) => {
  for (let i = 0; i < 4; i++) b[at + i] = (value >> (21 - 7 * i)) & 0x7f;
};

/** Takes out the zero bytes "unsynchronisation" put after each 0xFF. */
function resync(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length);
  let n = 0;
  for (let i = 0; i < data.length; i++) {
    out[n++] = data[i]!;
    if (data[i] === 0xff && data[i + 1] === 0) i++;
  }
  return out.subarray(0, n);
}

/** The three-letter names of ID3v2.2, and what they became. */
const OLD: Record<string, string> = {
  TT1: 'TIT1', TT2: 'TIT2', TT3: 'TIT3', TP1: 'TPE1', TP2: 'TPE2', TP3: 'TPE3', TAL: 'TALB', TCO: 'TCON',
  TYE: 'TYER', TDA: 'TDAT', TRK: 'TRCK', TPA: 'TPOS', TCM: 'TCOM', TXT: 'TEXT', TPB: 'TPUB', TEN: 'TENC',
  TBP: 'TBPM', TCR: 'TCOP', TSS: 'TSSE', TLE: 'TLEN', TLA: 'TLAN', TCP: 'TCMP', TST: 'TSOT', TSA: 'TSOA',
  TSP: 'TSOP', TS2: 'TSO2', TSC: 'TSOC', TXX: 'TXXX', COM: 'COMM', ULT: 'USLT', UFI: 'UFID', PIC: 'APIC',
  CNT: 'PCNT', POP: 'POPM', WXX: 'WXXX', WAR: 'WOAR', GEO: 'GEOB',
};

/** An ID3v2.2 picture names its type in three letters rather than a MIME type. */
const oldPicture = (data: Buffer) => Buffer.concat([
  data.subarray(0, 1),
  Buffer.from(data.toString('latin1', 1, 4) === 'PNG' ? 'image/png\0' : 'image/jpeg\0', 'latin1'),
  data.subarray(4),
]);

/** How many bytes the tag at the front takes, from its first ten; 0 when there is none. */
export function id3Length(head: Buffer): number {
  if (head.length < 10 || head.toString('latin1', 0, 3) !== 'ID3') return 0;
  return 10 + syncsafe(head, 6) + (head[3] === 4 && head[5]! & 0x10 ? 10 : 0);
}

function parse(file: Buffer): Tag {
  const length = id3Length(file);
  if (!length) return { version: 3, frames: [], length: 0 };
  const major = file[3]!;
  const flags = file[5]!;
  if (major < 2 || major > 4 || (major === 2 && flags & 0x40) || length > file.length) throw bad();
  let body = file.subarray(10, 10 + syncsafe(file, 6));
  if (flags & 0x80 && major < 4) body = resync(body);
  let at = 0;
  if (major > 2 && flags & 0x40) at = major === 3 ? 4 + body.readUInt32BE(0) : syncsafe(body, 0);
  const frames: Frame[] = [];
  const header = major === 2 ? 6 : 10;
  while (at + header <= body.length && body[at] !== 0) {
    const name = body.toString('latin1', at, at + (major === 2 ? 3 : 4));
    if (!/^[A-Z0-9]+$/.test(name)) throw bad();
    const size = major === 2 ? body.readUIntBE(at + 3, 3) : major === 3 ? body.readUInt32BE(at + 4) : syncsafe(body, at + 4);
    let marks = major === 2 ? 0 : body.readUInt16BE(at + 8);
    if (at + header + size > body.length) throw bad();
    let data = body.subarray(at + header, at + header + size);
    if (major === 4 && (flags & 0x80 || marks & 0x02)) {
      data = resync(data);
      marks &= ~0x02;
    }
    const id = major === 2 ? OLD[name] : name;
    if (!id) throw bad(`It uses a very old kind of tag, "${name}".`);
    frames.push({ id, flags: marks, data: major === 2 && name === 'PIC' ? oldPicture(data) : data });
    at += header + size;
  }
  return { version: major === 4 ? 4 : 3, frames, length };
}

function build({ version, frames, length }: Tag): Buffer {
  const parts = frames.map(({ id, flags, data }) => {
    const head = Buffer.alloc(10);
    head.write(id, 0, 'latin1');
    if (version === 4) putSyncsafe(head, data.length, 4);
    else head.writeUInt32BE(data.length, 4);
    head.writeUInt16BE(flags, 8);
    return Buffer.concat([head, data]);
  });
  const used = parts.reduce((sum, p) => sum + p.length, 10);
  const total = used <= length ? length : used + SPARE;
  if (total - 10 >= 1 << 28) throw new Error('That picture is too large for an MP3 file.');
  const head = Buffer.from([0x49, 0x44, 0x33, version, 0, 0, 0, 0, 0, 0]);
  putSyncsafe(head, total - 10, 6);
  return Buffer.concat([head, ...parts, Buffer.alloc(total - used)]);
}

/* ---------- Text ---------- */

/** Splits at the first end-of-string mark, which is two zero bytes in UTF-16. */
function cut(data: Buffer, encoding: number): [Buffer, Buffer] {
  const wide = encoding === 1 || encoding === 2;
  for (let i = 0; i + (wide ? 1 : 0) < data.length; i += wide ? 2 : 1) {
    if (data[i] === 0 && (!wide || data[i + 1] === 0)) return [data.subarray(0, i), data.subarray(i + (wide ? 2 : 1))];
  }
  return [data, Buffer.alloc(0)];
}

function decode(data: Buffer, encoding: number): string {
  if (encoding === 0) return data.toString('latin1');
  if (encoding === 3) return data.toString('utf8');
  const big = encoding === 2 || (data[0] === 0xfe && data[1] === 0xff);
  const marked = (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff);
  const units = Buffer.from(data.subarray(marked ? 2 : 0, data.length - (data.length % 2)));
  return (big ? units.swap16() : units).toString('utf16le');
}

function strings(data: Buffer, encoding: number): string[] {
  const found: string[] = [];
  for (let rest = data; rest.length;) {
    const [one, after] = cut(rest, encoding);
    found.push(decode(one, encoding));
    rest = after;
  }
  return found;
}

/** The plainest encoding that holds all of these, for this version of the tag. */
function encodingFor(version: number, values: readonly string[]): number {
  if (values.every((v) => /^[\x00-\x7f]*$/.test(v))) return 0;
  return version === 4 ? 3 : 1;
}

const encode = (text: string, encoding: number) =>
  encoding === 1 ? Buffer.from(`﻿${text}`, 'utf16le') : Buffer.from(text, encoding === 0 ? 'latin1' : 'utf8');

const gap = (encoding: number) => Buffer.alloc(encoding === 1 ? 2 : 1);

/** Strings one after another, separated but not ended. */
const joined = (values: readonly string[], encoding: number) =>
  Buffer.concat(values.flatMap((v, i) => (i ? [gap(encoding), encode(v, encoding)] : [encode(v, encoding)])));

function textFrame(version: number, id: string, values: readonly string[]): Frame {
  const encoding = encodingFor(version, values);
  return { id, flags: 0, data: Buffer.concat([Buffer.from([encoding]), joined(values, encoding)]) };
}

function userFrame(version: number, name: string, value: string): Frame {
  const encoding = encodingFor(version, [name, value]);
  return { id: 'TXXX', flags: 0, data: Buffer.concat([Buffer.from([encoding]), joined([name, value], encoding)]) };
}

function commentFrame(version: number, value: string): Frame {
  const encoding = encodingFor(version, [value]);
  const data = Buffer.concat([Buffer.from([encoding]), Buffer.from('eng'), joined(['', value], encoding)]);
  return { id: 'COMM', flags: 0, data };
}

/** The name and value of a frame that holds text, under the name the app shows. */
function named(frame: Frame): { name: string; values: string[] } | null {
  const { id, data, flags } = frame;
  // Compressed or encrypted frames are kept but not read.
  if (flags & 0xff || !data.length) return null;
  const encoding = data[0]!;
  if (id === 'TXXX') {
    const [description, rest] = cut(data.subarray(1), encoding);
    return { name: decode(description, encoding).toUpperCase(), values: strings(rest, encoding).slice(0, 1) };
  }
  if (id === 'COMM') {
    const [description, rest] = cut(data.subarray(4), encoding);
    // Comments with a description of their own hold other programs' notes.
    if (description.length && decode(description, encoding)) return null;
    return { name: 'COMMENT', values: strings(rest, encoding).slice(0, 1) };
  }
  if (id[0] !== 'T') return null;
  return { name: SHOWN_AS[id] ?? id, values: strings(data.subarray(1), encoding) };
}

const SHOWN_AS: Record<string, string> = {
  TIT1: 'GROUPING', TPUB: 'LABEL', TBPM: 'BPM', TCOP: 'COPYRIGHT', TENC: 'ENCODEDBY', TSSE: 'ENCODER',
  TEXT: 'LYRICIST', TPE3: 'CONDUCTOR', TPE4: 'REMIXER', TSRC: 'ISRC', TLAN: 'LANGUAGE', TCMP: 'COMPILATION',
  TSOP: 'ARTISTSORT', TSOA: 'ALBUMSORT', TSOT: 'TITLESORT', TSO2: 'ALBUMARTISTSORT', TSOC: 'COMPOSERSORT',
  TMOO: 'MOOD', TIT3: 'SUBTITLE', TKEY: 'INITIALKEY',
};
const FRAME_FOR = new Map(Object.entries(SHOWN_AS).map(([id, name]) => [name, id]));

/** The frames each field goes by. The first is the one written. */
const FIELDS: Record<TagName, string[]> = {
  title: ['TIT2'], artist: ['TPE1'], album: ['TALB'], albumArtist: ['TPE2'], genre: ['TCON'],
  year: ['TDRC', 'TYER', 'TDAT'], trackNo: ['TRCK'], discNo: ['TPOS'], composer: ['TCOM'],
};
const MAIN = new Set(Object.values(FIELDS).flat());
/** Programs that have no album artist frame write one of these instead. */
const ALBUM_ARTIST = new Set(['ALBUM ARTIST', 'ALBUMARTIST', 'ALBUM_ARTIST']);

/** Puts `added` where the first frame taken out was. */
function replace(frames: Frame[], gone: (frame: Frame) => boolean, added: Frame[]): Frame[] {
  const at = frames.findIndex(gone);
  const kept = frames.filter((f) => !gone(f));
  kept.splice(at < 0 ? kept.length : Math.min(at, kept.length), 0, ...added);
  return kept;
}

function setFields(version: number, frames: Frame[], change: TagChange): Frame[] {
  for (const [field, value] of Object.entries(change) as [TagName, string][]) {
    const ids = FIELDS[field];
    const old = frames.find((f) => f.id === ids[0]);
    const total = old && (field === 'trackNo' || field === 'discNo')
      ? named(old)?.values[0]?.match(/^\s*\d+(\/\d+)\s*$/)?.[1] ?? '' : '';
    const values = (field === 'genre' ? value.split(',') : [value]).map((v) => v.trim()).filter(Boolean);
    const id = field === 'year' ? (version === 4 ? 'TDRC' : 'TYER') : ids[0]!;
    frames = replace(
      frames,
      (f) => ids.includes(f.id) || (field === 'albumArtist' && f.id === 'TXXX' && ALBUM_ARTIST.has(named(f)?.name ?? '')),
      values.length ? [textFrame(version, id, total ? [values[0]! + total] : values)] : [],
    );
  }
  return frames;
}

function setOther(version: number, frames: Frame[], other: Record<string, string[]>): Frame[] {
  for (const [given, all] of Object.entries(other)) {
    const name = given.trim().toUpperCase();
    const values = all.filter((v) => v.trim());
    const frameId = FRAME_FOR.get(name) ?? (MAIN.has(name) ? undefined : /^T(?!XXX)[A-Z0-9]{3}$/.test(name) ? name : undefined);
    const id = name === 'COMMENT' ? 'COMM' : frameId ?? 'TXXX';
    const made = !values.length ? []
      : id === 'COMM' ? values.map((v) => commentFrame(version, v))
      : id === 'TXXX' ? values.map((v) => userFrame(version, name.startsWith('REPLAYGAIN_') ? name.toLowerCase() : name, v))
      : [textFrame(version, id, values)];
    // Stored volume adjustments of the other kind would be read first, so they go too.
    const adjustment = name.startsWith('REPLAYGAIN_');
    frames = replace(frames, (f) => named(f)?.name === name || (adjustment && f.id === 'RVA2'), made);
  }
  return frames;
}

/* ---------- Pictures ---------- */

function pictureFrame({ data }: Picture): Buffer {
  // No text encoding to speak of, "front cover", and no description.
  return Buffer.concat([Buffer.from([0]), Buffer.from('image/jpeg\0', 'latin1'), Buffer.from([3, 0]), data]);
}

function pictureParts(item: Buffer): { type: number; data: Buffer } {
  const [, afterMime] = cut(item.subarray(1), 0);
  const [, data] = cut(afterMime.subarray(1), item[0]!);
  return { type: afterMime[0] ?? 0, data };
}

function setPictures(frames: Frame[], { picture, shown }: TagEdit): Frame[] {
  if (picture !== undefined) {
    // A new cover replaces the front and unlabelled pictures; back covers and the like stay.
    const gone = (f: Frame) => f.id === 'APIC' && (picture === null || [0, 3].includes(pictureParts(f.data).type));
    frames = frames.filter((f) => !gone(f));
    if (picture) {
      const at = frames.findIndex((f) => f.id === 'APIC');
      frames.splice(at < 0 ? frames.length : at, 0, { id: 'APIC', flags: 0, data: pictureFrame(picture) });
    }
  }
  if (shown !== undefined) {
    const at = frames.findIndex((f) => f.id === 'APIC');
    const made = shown ? [{ id: 'APIC', flags: 0, data: 'item' in shown ? shown.item : pictureFrame(shown) }] : [];
    frames.splice(at < 0 ? frames.length : at, at < 0 ? 0 : 1, ...made);
  }
  return frames;
}

/* ---------- ID3v1 ---------- */

/** Where each field sits in the 128 bytes at the end. */
const SHORT: Partial<Record<TagName, [number, number]>> = { title: [3, 30], artist: [33, 30], album: [63, 30], year: [93, 4] };

const shortText = (tail: Buffer, at: number, length: number) =>
  tail.toString('latin1', at, at + length).split('\0')[0]!.trim();

/** The frames that say what an ID3v1 tag says, for a file that has only that. */
function fromShort(tail: Buffer): Frame[] {
  const texts: [string, string][] = [
    ['TIT2', shortText(tail, 3, 30)], ['TPE1', shortText(tail, 33, 30)], ['TALB', shortText(tail, 63, 30)],
    ['TYER', shortText(tail, 93, 4)], ['TRCK', tail[125] === 0 && tail[126] ? String(tail[126]) : ''],
    ['TCON', tail[127] === 255 ? '' : `(${tail[127]})`],
  ];
  const frames = texts.filter(([, v]) => v).map(([id, v]) => textFrame(3, id, [v]));
  const comment = shortText(tail, 97, tail[125] === 0 ? 28 : 30);
  return comment ? [...frames, commentFrame(3, comment)] : frames;
}

/** Keeps the short tag in step, so that a changed or removed value cannot resurface from it. */
function changeShort(old: Buffer, { tags = {}, other = {} }: TagEdit): Buffer {
  const tail = Buffer.from(old);
  const put = (text: string, at: number, length: number) => {
    tail.fill(0, at, at + length);
    tail.write(text.replace(/[^\x00-\xff]/g, '?'), at, length, 'latin1');
  };
  for (const [field, [at, length]] of Object.entries(SHORT)) {
    const value = tags[field as TagName];
    if (value !== undefined) put(value, at, length);
  }
  const comment = Object.entries(other).find(([name]) => name.toUpperCase() === 'COMMENT');
  if (comment) put(comment[1][0] ?? '', 97, tail[125] === 0 && tail[126] ? 28 : 30);
  if (tags.trackNo !== undefined) {
    const number = Number(tags.trackNo);
    // Byte 125 being zero is what says byte 126 is a track number.
    if (tail[125] !== 0) tail[125] = 0;
    tail[126] = number > 0 && number < 256 ? number : 0;
  }
  // Genres here are numbers from a fixed list, so a changed one is left unsaid.
  if (tags.genre !== undefined) tail[127] = 255;
  return tail;
}

const shortAt = (file: Buffer, front: number) =>
  file.length - 128 >= front && file.toString('latin1', file.length - 128, file.length - 125) === 'TAG'
    ? file.length - 128 : -1;

/** The change to a whole file, or null when it changes nothing. */
export function planId3(file: Buffer, edit: TagEdit): Splice[] | null {
  const tag = parse(file);
  const end = shortAt(file, tag.length);
  const { tags = {}, other = {} } = edit;
  const start = tag.length || end < 0 ? tag.frames : fromShort(file.subarray(end));
  const frames = setPictures(setOther(tag.version, setFields(tag.version, [...start], tags), other), edit);
  const splices: Splice[] = [];
  const same = frames.length === start.length
    && frames.every((f, i) => f.id === start[i]!.id && f.data.equals(start[i]!.data));
  if (!same) {
    const from = Buffer.from(file.subarray(0, tag.length));
    // A file with no tag is not given an empty one.
    const to = frames.length || tag.length ? build({ ...tag, frames }) : Buffer.alloc(0);
    if (!to.equals(from)) splices.push({ at: 0, from, to });
  }
  if (end >= 0) {
    const old = Buffer.from(file.subarray(end));
    const next = changeShort(old, edit);
    if (!next.equals(old)) splices.push({ at: end, from: old, to: next });
  }
  return splices.length ? splices : null;
}

/** Reads from the start of a file; `head` must hold the whole tag. */
export function id3Meta(head: Buffer): Meta {
  const { frames } = parse(head);
  const other: [string, string][] = [];
  for (const frame of frames) {
    const found = named(frame);
    if (!found || MAIN.has(frame.id) || (frame.id === 'TXXX' && ALBUM_ARTIST.has(found.name))) continue;
    for (const value of found.values) other.push([found.name, value]);
  }
  const picture = frames.find((f) => f.id === 'APIC');
  return { other, shown: picture ? { data: pictureParts(picture.data).data, item: picture.data } : null };
}
