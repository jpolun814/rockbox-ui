/**
 * The tags of MP4 audio (AAC and Apple Lossless). They live in the "moov" box, which
 * also says where in the file each stretch of audio is, so when that box changes length
 * ahead of the audio those positions are moved along with it.
 */
import type { TagChange, TagName } from '../shared/types.js';
import type { Meta, Picture, TagEdit } from './edits.js';
import type { Splice } from './splice.js';

/** A box: its four-letter type and what is inside. */
export interface Box { type: string; start: number; body: number; end: number }

/** Room left after the box has had to grow, so the next change can be made in place. */
const SPARE = 4096;

const bad = (why = 'Its tags are damaged.') => new Error(`This MP4 file cannot be changed. ${why}`);

export function boxes(data: Buffer, from = 0, to = data.length): Box[] {
  const found: Box[] = [];
  for (let at = from; at + 8 <= to;) {
    let size = data.readUInt32BE(at);
    let header = 8;
    if (size === 1) {
      size = Number(data.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) throw bad();
    found.push({ type: data.toString('latin1', at + 4, at + 8), start: at, body: at + header, end: at + size });
    at += size;
  }
  return found;
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + parts.reduce((sum, p) => sum + p.length, 0));
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, ...parts]);
}

interface Child { type: string; raw: Buffer; body: Buffer }

/** The boxes inside `body`, and whatever few bytes follow them. */
function children(body: Buffer): { list: Child[]; rest: Buffer } {
  const found = boxes(body);
  return {
    list: found.map((b) => ({ type: b.type, raw: body.subarray(b.start, b.end), body: body.subarray(b.body, b.end) })),
    rest: body.subarray(found.at(-1)?.end ?? 0),
  };
}

const isFree = (type: string) => type === 'free' || type === 'skip';

/* ---------- Items of the tag list ---------- */

const TEXT = 1;
const BINARY = 0;
const JPEG = 13;

function dataBox(kind: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(kind);
  return box('data', head, payload);
}

const textItem = (type: string, values: readonly string[]) =>
  box(type, ...values.map((v) => dataBox(TEXT, Buffer.from(v, 'utf8'))));

/** A tag with a name of its own, the way iTunes stores those. */
function freeItem(mean: string, name: string, values: readonly string[]): Buffer {
  const head = Buffer.alloc(4);
  return box('----',
    box('mean', head, Buffer.from(mean, 'utf8')),
    box('name', head, Buffer.from(name, 'utf8')),
    ...values.map((v) => dataBox(TEXT, Buffer.from(v, 'utf8'))));
}

function numberItem(type: 'trkn' | 'disk', number: number, total: number): Buffer {
  const payload = Buffer.alloc(type === 'trkn' ? 8 : 6);
  payload.writeUInt16BE(number, 2);
  payload.writeUInt16BE(total, 4);
  return box(type, dataBox(BINARY, payload));
}

const SHOWN_AS: Record<string, string> = {
  '\xa9cmt': 'COMMENT', '\xa9grp': 'GROUPING', cprt: 'COPYRIGHT', '\xa9too': 'ENCODER', '\xa9lyr': 'LYRICS',
  soar: 'ARTISTSORT', soal: 'ALBUMSORT', sonm: 'TITLESORT', soaa: 'ALBUMARTISTSORT', soco: 'COMPOSERSORT',
  desc: 'DESCRIPTION',
};
const BOX_FOR = new Map(Object.entries(SHOWN_AS).map(([type, name]) => [name, type]));

/** The boxes each field goes by. The first is the one written. */
const FIELDS: Record<TagName, string[]> = {
  title: ['\xa9nam'], artist: ['\xa9ART'], album: ['\xa9alb'], albumArtist: ['aART'],
  genre: ['\xa9gen', 'gnre'], year: ['\xa9day'], trackNo: ['trkn'], discNo: ['disk'], composer: ['\xa9wrt'],
};
const MAIN = new Set(Object.values(FIELDS).flat());

/** The name of a "----" item and who defined it. */
function freeName(item: Child): { mean: string; name: string } {
  const parts = children(item.body).list;
  const text = (type: string) => parts.find((p) => p.type === type)?.body.toString('utf8', 4) ?? '';
  return { mean: text('mean'), name: text('name') };
}

const texts = (item: Child) => children(item.body).list
  .filter((p) => p.type === 'data' && p.body.readUInt32BE(0) === TEXT)
  .map((p) => p.body.toString('utf8', 8));

const nameOf = (item: Child) => (item.type === '----' ? freeName(item).name.toUpperCase() : SHOWN_AS[item.type]);

const asChild = (raw: Buffer): Child => ({ type: raw.toString('latin1', 4, 8), raw, body: raw.subarray(8) });

/** Puts `added` where the first item taken out was. */
function replace(items: Child[], gone: (item: Child) => boolean, added: Buffer[]): Child[] {
  const at = items.findIndex(gone);
  const kept = items.filter((i) => !gone(i));
  kept.splice(at < 0 ? kept.length : Math.min(at, kept.length), 0, ...added.map(asChild));
  return kept;
}

function setFields(items: Child[], change: TagChange): Child[] {
  for (const [field, value] of Object.entries(change) as [TagName, string][]) {
    const types = FIELDS[field];
    const type = types[0]!;
    const trimmed = value.trim();
    let added: Buffer[] = [];
    if (type === 'trkn' || type === 'disk') {
      const old = items.find((i) => i.type === type);
      const data = old && children(old.body).list.find((p) => p.type === 'data');
      const total = data && data.body.length >= 14 ? data.body.readUInt16BE(12) : 0;
      const number = Math.min(0xffff, Number(trimmed) || 0);
      if (number) added = [numberItem(type, number, total)];
    } else {
      const values = (field === 'genre' ? trimmed.split(',') : [trimmed]).map((v) => v.trim()).filter(Boolean);
      if (values.length) added = [textItem(type, values)];
    }
    items = replace(items, (i) => types.includes(i.type), added);
  }
  return items;
}

function setOther(items: Child[], other: Record<string, string[]>): Child[] {
  for (const [given, all] of Object.entries(other)) {
    const name = given.trim().toUpperCase();
    const values = all.filter((v) => v.trim());
    const same = (item: Child) => !MAIN.has(item.type) && nameOf(item) === name;
    const old = items.find(same);
    const kept = old?.type === '----' ? freeName(old) : null;
    const type = BOX_FOR.get(name);
    const added = !values.length ? []
      : type ? [textItem(type, values)]
      : [freeItem(kept?.mean ?? 'com.apple.iTunes', kept?.name
        ?? (name.startsWith('REPLAYGAIN_') ? name.toLowerCase() : name), values)];
    items = replace(items, same, added);
  }
  return items;
}

/* ---------- Pictures ---------- */

// The player only knows a JPEG that starts the JFIF way, as those from prepareCover do.
const pictureData = ({ data }: Picture) => dataBox(JPEG, data);

function setPictures(items: Child[], { picture, shown }: TagEdit): Child[] {
  if (picture !== undefined) {
    items = replace(items, (i) => i.type === 'covr', picture ? [box('covr', pictureData(picture))] : []);
  }
  if (shown !== undefined) {
    const old = items.find((i) => i.type === 'covr');
    const pictures = old ? children(old.body).list.map((p) => p.raw) : [];
    const made = shown ? [('item' in shown ? shown.item : pictureData(shown))] : [];
    pictures.splice(0, 1, ...made);
    items = replace(items, (i) => i.type === 'covr', pictures.length ? [box('covr', ...pictures)] : []);
  }
  return items;
}

/* ---------- The boxes around the list ---------- */

/** "meta" starts with a version and flags, except in some QuickTime files. */
const metaSkip = (body: Buffer) => (body.toString('latin1', 4, 8) === 'hdlr' ? 0 : 4);

const newHandler = () => box('hdlr', Buffer.alloc(8), Buffer.from('mdirappl', 'latin1'), Buffer.alloc(9));

function itemsOf(moov: Buffer): Child[] {
  const udta = children(moov.subarray(8)).list.find((c) => c.type === 'udta');
  const meta = udta && children(udta.body).list.find((c) => c.type === 'meta');
  const list = meta && children(meta.body.subarray(metaSkip(meta.body))).list.find((c) => c.type === 'ilst');
  return list ? children(list.body).list : [];
}

/** `moov` with its tag list replaced, making the boxes around it where there are none. */
function withItems(moov: Buffer, items: Child[]): Buffer {
  const rebuild = (body: Buffer, type: string, make: (old: Buffer | null) => Buffer): Buffer => {
    const { list, rest } = children(body);
    const at = list.findIndex((c) => c.type === type);
    const parts = list.map((c) => c.raw);
    if (at < 0) parts.push(make(null));
    else parts[at] = make(list[at]!.body);
    return Buffer.concat([...parts.filter((p) => !isFree(p.toString('latin1', 4, 8))), rest]);
  };
  const ilst = () => box('ilst', ...items.map((i) => i.raw));
  return box('moov', rebuild(moov.subarray(8), 'udta', (udta) => box('udta', rebuild(udta ?? Buffer.alloc(0), 'meta', (meta) => {
    if (!meta) return box('meta', Buffer.alloc(4), newHandler(), ilst());
    const skip = metaSkip(meta);
    return box('meta', meta.subarray(0, skip), rebuild(meta.subarray(skip), 'ilst', ilst));
  }))));
}

/** Calls `each` with every position in the file that `moov` records. */
export function chunkOffsets(moov: Buffer, each: (at: number, wide: boolean) => void): void {
  const walk = (from: number, to: number) => {
    for (const b of boxes(moov, from, to)) {
      if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(b.type)) walk(b.body, b.end);
      else if (b.type === 'stco' || b.type === 'co64') {
        const wide = b.type === 'co64';
        const count = moov.readUInt32BE(b.body + 4);
        if (b.body + 8 + count * (wide ? 8 : 4) > b.end) throw bad();
        for (let i = 0; i < count; i++) each(b.body + 8 + i * (wide ? 8 : 4), wide);
      }
    }
  };
  walk(0, moov.length);
}

/** Moves every recorded position at or beyond `past` by `by`. */
function shift(moov: Buffer, past: number, by: number): void {
  chunkOffsets(moov, (at, wide) => {
    const value = wide ? Number(moov.readBigUInt64BE(at)) : moov.readUInt32BE(at);
    if (value < past) return;
    if (wide) moov.writeBigUInt64BE(BigInt(value + by), at);
    else if (value + by > 0xffffffff) throw bad('It is too large.');
    else moov.writeUInt32BE(value + by, at);
  });
}

/** The change to a whole file, or null when it changes nothing. */
export function planMp4(file: Buffer, edit: TagEdit): Splice[] | null {
  const top = boxes(file);
  const at = top.findIndex((b) => b.type === 'moov');
  if (at < 0 || top[0]?.type !== 'ftyp') throw bad('It is not laid out as expected.');
  if (top.some((b) => b.type === 'moof')) throw bad('It is stored in fragments.');
  const moov = file.subarray(top[at]!.start, top[at]!.end);
  if (moov.readUInt32BE(0) < 8) throw bad('It is not laid out as expected.');

  const old = itemsOf(moov);
  const items = setPictures(setOther(setFields([...old], edit.tags ?? {}), edit.other ?? {}), edit);
  if (items.length === old.length && items.every((i, n) => i.raw.equals(old[n]!.raw))) return null;

  // Any padding that follows belongs to the stretch being replaced.
  let last = at;
  while (top[last + 1] && isFree(top[last + 1]!.type)) last++;
  const start = top[at]!.start;
  const end = top[last]!.end;
  const next = withItems(moov, items);
  const room = end - start - next.length;
  let to: Buffer;
  if (room === 0) to = next;
  else if (room >= 8) to = Buffer.concat([next, box('free', Buffer.alloc(room - 8))]);
  else {
    to = Buffer.concat([next, box('free', Buffer.alloc(SPARE))]);
    // Changed in place, inside what is about to be written.
    shift(to.subarray(0, next.length), end, to.length - (end - start));
  }
  return [{ at: start, from: Buffer.from(file.subarray(start, end)), to }];
}

/** Reads a "moov" box. */
export function mp4Meta(moov: Buffer): Meta {
  const items = itemsOf(moov);
  const other: [string, string][] = [];
  for (const item of items) {
    const name = MAIN.has(item.type) ? undefined : nameOf(item);
    // iTunes keeps notes of its own here that are no use to anyone.
    if (name && !/^ITUN/.test(name)) for (const value of texts(item)) other.push([name, value]);
  }
  const covr = items.find((i) => i.type === 'covr');
  const first = covr && children(covr.body).list.find((p) => p.type === 'data');
  return { other, shown: first ? { data: first.body.subarray(8), item: first.raw } : null };
}
