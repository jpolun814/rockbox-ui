/**
 * Finds songs stored more than once. Read-only.
 *
 * Two files can only hold the same audio if their length in samples and their format
 * match, which is read from each file's header. Only files that share those are read in
 * full. Where the stored audio is byte for byte the same, they are copies whatever their
 * tags say. Where it is not, the same sound may still have been packed differently, which
 * only decoding can tell: those are returned as "unsure" for the audio engine to settle.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { DuplicateCopy, DuplicateScan } from '../shared/types.js';

interface Layout {
  /** Files with different values here cannot hold the same audio. */
  shape: string;
  sampleRate: number;
  channels: number;
  /** The part of the file that is sound rather than tags and pictures. */
  start: number;
  end: number;
  /** Whether decoding could still match two files whose stored audio differs. */
  decodable: boolean;
}

async function layout(file: string, size: number): Promise<Layout | null> {
  const handle = await open(file, 'r');
  const read = async (position: number, length: number) => {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  };
  try {
    let position = 0;
    const lead = await read(0, 10);
    if (lead.length === 10 && lead.toString('latin1', 0, 3) === 'ID3') {
      position = 10 + ((lead[6]! << 21) | (lead[7]! << 14) | (lead[8]! << 7) | lead[9]!);
    }
    if ((await read(position, 4)).toString('latin1') !== 'fLaC') {
      const name = file.toLowerCase();
      if (name.endsWith('.flac')) return null;
      // Other formats are matched only when the whole files are the same.
      if (!name.endsWith('.mp3')) {
        const shape = `${name.slice(name.lastIndexOf('.'))} ${size}`;
        return { shape, sampleRate: 0, channels: 0, start: 0, end: size, decodable: false };
      }
      // An MP3's old-style tag is its last 128 bytes.
      const tail = size >= 128 && (await read(size - 128, 3)).toString('latin1') === 'TAG';
      const end = tail ? size - 128 : size;
      return { shape: `mp3 ${end - position}`, sampleRate: 0, channels: 0, start: position, end, decodable: false };
    }
    position += 4;
    let info: Buffer | null = null;
    for (let last = false; !last; ) {
      const header = await read(position, 4);
      if (header.length < 4) return null;
      last = (header[0]! & 0x80) !== 0;
      const length = header.readUIntBE(1, 3);
      if ((header[0]! & 0x7f) === 0) info = await read(position + 4, length);
      position += 4 + length;
    }
    if (!info || info.length < 18) return null;
    // 20 bits sample rate, 3 bits channels-1, 5 bits depth-1, 36 bits length.
    const packed = info.readBigUInt64BE(10);
    const sampleRate = Number(packed >> 44n);
    const channels = Number((packed >> 41n) & 7n) + 1;
    if (!(packed & 0xfffffffffn)) return null;
    return { shape: `flac ${packed}`, sampleRate, channels, start: position, end: size, decodable: true };
  } finally {
    await handle.close();
  }
}

async function hashes(file: string, { start, end }: Layout): Promise<{ file: string; audio: string }> {
  const whole = createHash('sha256');
  const audio = createHash('sha256');
  let position = 0;
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
    whole.update(chunk);
    const from = Math.max(0, start - position);
    const to = Math.min(chunk.length, end - position);
    if (to > from) audio.update(chunk.subarray(from, to));
    position += chunk.length;
  }
  return { file: whole.digest('hex'), audio: audio.digest('hex') };
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return [...groups.values()];
}

export async function findDuplicates(
  root: string,
  paths: readonly string[],
  onProgress: (done: number, total: number) => void = () => {},
): Promise<DuplicateScan> {
  const headers: { path: string; size: number; mtimeMs: number; layout: Layout }[] = [];
  let skipped = 0;
  for (const [index, path] of paths.entries()) {
    try {
      const { size, mtimeMs } = await stat(join(root, path));
      const found = await layout(join(root, path), size);
      if (found) headers.push({ path, size, mtimeMs, layout: found });
      else skipped++;
    } catch {
      skipped++;
    }
    onProgress(index + 1, paths.length * 2);
  }

  const alike = groupBy(headers, (h) => h.layout.shape).filter((group) => group.length > 1);
  const total = alike.reduce((sum, group) => sum + group.length, 0);
  const scan: DuplicateScan = { groups: [], unsure: [], skipped };
  let done = 0;
  for (const group of alike) {
    const copies: (DuplicateCopy & { audio: string })[] = [];
    for (const { path, size, mtimeMs, layout: shape } of group) {
      try {
        const hash = await hashes(join(root, path), shape);
        copies.push({ path, size, mtimeMs, fileHash: hash.file, audio: hash.audio });
      } catch {
        scan.skipped++;
      }
      // The second half of the bar.
      onProgress(paths.length + Math.round((++done / total) * paths.length), paths.length * 2);
    }
    const sounds = groupBy(copies, (c) => c.audio).map((same) => same.map(({ audio: _, ...copy }) => copy));
    const { decodable, sampleRate, channels } = group[0]!.layout;
    if (sounds.length > 1 && decodable) scan.unsure.push({ sampleRate, channels, sounds });
    else scan.groups.push(...sounds.filter((s) => s.length > 1));
  }
  return scan;
}
