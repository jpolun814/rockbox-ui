/** Reading and changing the tags of any format the app can write. */
import { open, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { canTag } from '../shared/formats.js';
import type { Meta, TagEdit } from './edits.js';
import { flacMeta, planFlac } from './flac.js';
import { id3Length, id3Meta, planId3 } from './id3.js';
import { mp4Meta, planMp4 } from './mp4.js';
import type { Splice } from './splice.js';

export type { Meta, Picture, Shown, TagEdit } from './edits.js';

/** Vorbis names are printable ASCII without "=", which every format can hold. */
const NAME = /^[ -<>-}]+$/;
/** These have boxes of their own, and the picture is changed as a picture. */
const RESERVED = new Set([
  'TITLE', 'ARTIST', 'ALBUM', 'ALBUMARTIST', 'ALBUM ARTIST', 'ALBUM_ARTIST', 'GENRE', 'DATE', 'YEAR',
  'TRACKNUMBER', 'DISCNUMBER', 'COMPOSER', 'METADATA_BLOCK_PICTURE',
]);

export interface FileChange { path: string; splices: Splice[] }

const kind = (path: string) => {
  const extension = extname(path).toLowerCase();
  return extension === '.flac' ? 'flac' : extension === '.mp3' ? 'mp3' : 'mp4';
};

/** A FLAC file from its start to past its headers, or all of it if it makes no sense. */
async function flacHead(file: string): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    for (let length = 65536; ; length *= 4) {
      const head = Buffer.alloc(Math.min(length, size));
      await handle.read(head, 0, head.length, 0);
      if (head.length === size) return head;
      try {
        flacMeta(head);
        return head;
      } catch {
        // The headers run on further than this.
      }
    }
  } finally {
    await handle.close();
  }
}

/** Works out a change without writing it, or null when it changes nothing. */
export async function planTags(root: string, path: string, edit: TagEdit): Promise<FileChange | null> {
  if (!canTag(path)) throw new Error(`Tags cannot be changed in this kind of file: "${path}".`);
  for (const given of Object.keys(edit.other ?? {})) {
    const name = given.trim().toUpperCase();
    if (!NAME.test(name)) throw new Error(`"${given}" cannot be used as a tag name.`);
    if (RESERVED.has(name)) throw new Error(`"${given}" has a box of its own above.`);
  }
  const type = kind(path);
  // Only the front of a FLAC file is looked at, which spares reading all of a large one.
  const file = type === 'flac' ? await flacHead(join(root, path)) : await readFile(join(root, path));
  const plan = { flac: planFlac, mp3: planId3, mp4: planMp4 }[type];
  const splices = plan(file, edit);
  return splices && { path, splices };
}

/** The other tags and the shown picture, reading no more of the file than holds them. */
export async function readMeta(root: string, path: string): Promise<Meta> {
  if (!canTag(path)) return { other: [], shown: null };
  const handle = await open(join(root, path), 'r');
  try {
    const { size } = await handle.stat();
    const read = async (at: number, length: number) => {
      const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - at)));
      await handle.read(buffer, 0, buffer.length, at);
      return buffer;
    };
    const type = kind(path);
    if (type === 'mp3') return id3Meta(await read(0, id3Length(await read(0, 10))));
    if (type === 'flac') return flacMeta(await flacHead(join(root, path)));
    for (let at = 0; at + 8 <= size;) {
      const head = await read(at, 16);
      let length = head.readUInt32BE(0);
      if (length === 1) length = Number(head.readBigUInt64BE(8));
      else if (length === 0) length = size - at;
      if (length < 8) break;
      if (head.toString('latin1', 4, 8) === 'moov') return mp4Meta(await read(at, length));
      at += length;
    }
    throw new Error(`The tags of "${path}" could not be read.`);
  } finally {
    await handle.close();
  }
}
