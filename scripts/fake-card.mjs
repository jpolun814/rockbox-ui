// Makes a pretend card with short generated tones, for development and tests.
// Usage: node scripts/fake-card.mjs <empty or new folder>
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const RATE = 44100;
const BLOCK = 4096;

function crc(bytes, polynomial, bits) {
  let value = 0;
  const top = 1 << (bits - 1);
  const mask = (1 << bits) - 1;
  for (const byte of bytes) {
    value ^= byte << (bits - 8);
    for (let i = 0; i < 8; i++) value = ((value & top ? (value << 1) ^ polynomial : value << 1) & mask);
  }
  return value;
}

/** The frame number, coded the way UTF-8 codes a character. */
function coded(n) {
  if (n < 0x80) return [n];
  if (n < 0x800) return [0xc0 | (n >> 6), 0x80 | (n & 63)];
  return [0xe0 | (n >> 12), 0x80 | ((n >> 6) & 63), 0x80 | (n & 63)];
}

/**
 * A mono 16-bit FLAC file, valid to every decoder. With a pitch it holds an uncompressed
 * tone; without one it is silence, which takes only a few bytes per frame.
 */
export function flac({ seconds, hertz, tags, mark = 0, verbatim = false }) {
  const total = Math.ceil((seconds * RATE) / BLOCK) * BLOCK;
  const info = Buffer.alloc(34);
  info.writeUInt16BE(BLOCK, 0);
  info.writeUInt16BE(BLOCK, 2);
  // 20 bits rate, 3 bits channels-1, 5 bits depth-1, 36 bits sample count.
  info.writeBigUInt64BE((BigInt(RATE) << 44n) | (15n << 36n) | BigInt(total), 10);

  const text = (value) => {
    const body = Buffer.from(value, 'utf8');
    const length = Buffer.alloc(4);
    length.writeUInt32LE(body.length);
    return Buffer.concat([length, body]);
  };
  const entries = Object.entries(tags).map(([key, value]) => text(`${key.toUpperCase()}=${value}`));
  const count = Buffer.alloc(4);
  count.writeUInt32LE(entries.length);
  const comments = Buffer.concat([text('fake-card'), count, ...entries]);

  const header = (type, length) => Buffer.from([type, length >> 16, (length >> 8) & 255, length & 255]);
  const parts = [Buffer.from('fLaC'), header(0, info.length), info, header(0x84, comments.length), comments];

  for (let frame = 0; frame < total / BLOCK; frame++) {
    const head = Buffer.from([0xff, 0xf8, 0xc9, 0x08, ...coded(frame)]);
    // Subframe type 0 is one value repeated; type 1 lists every sample.
    const listed = hertz || verbatim;
    const samples = Buffer.alloc(listed ? 1 + BLOCK * 2 : 3);
    samples[0] = listed ? 0x02 : 0x00;
    // In silence, the first frames spell out "mark" in values far too quiet to hear,
    // so that two silent songs of one length are not the same audio.
    const quiet = frame < 8 ? (mark >>> (frame * 4)) & 15 : 0;
    if (!hertz) for (let at = 1; at < samples.length; at += 2) samples.writeInt16BE(quiet, at);
    for (let i = 0; hertz && i < BLOCK; i++) {
      const t = (frame * BLOCK + i) / RATE;
      samples.writeInt16BE(Math.round(3000 * Math.sin(2 * Math.PI * hertz * t)), 1 + i * 2);
    }
    const body = Buffer.concat([head, Buffer.from([crc(head, 0x07, 8)]), samples]);
    const check = Buffer.alloc(2);
    check.writeUInt16BE(crc(body, 0x8005, 16));
    parts.push(body, check);
  }
  return Buffer.concat(parts);
}

export function makeFakeCard(root) {
  mkdirSync(root, { recursive: true });
  if (readdirSync(root).length) throw new Error(`${root} is not empty`);
  const write = (path, data) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
  };
  const song = (path, title, artist, album, track, hertz) =>
    write(path, flac({ seconds: 8, hertz, tags: { title, artist, album, tracknumber: track } }));

  write('.rockbox/rockbox-info.txt', 'Target: pretend\n');
  song("Test Band - First/01 Opening.flac", 'Opening', 'Test Band', 'First', 1, 262);
  song("Test Band - First/02 Don't Stop.flac", "Don't Stop", 'Test Band', 'First', 2, 330);
  song('Other Act - Second’s/01 なんだよ.flac', 'なんだよ', 'Other Act', 'Second’s', 1, 392);
  song('01-01 Loose Song.flac', 'Loose Song', 'Test Band', 'First', 3, 440);
  write('Broken/not really audio.flac', 'this is not audio');
  write(
    'Playlists/Mix.m3u8',
    [
      '/<microSD0>/Test Band - First/01 Opening.flac',
      "/<microSD0>/Test Band - First/02 Don't Stop.flac",
      '/<microSD0>/Other Act - Second’s/01 なんだよ.flac',
      '/<microSD0>/Test Band - First/01 Opening.flac',
      '/<microSD0>/Gone/00 Deleted.flac',
      '',
    ].join('\n'),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (!process.argv[2]) throw new Error('Give a folder to create the pretend card in.');
  makeFakeCard(resolve(process.argv[2]));
  console.log(`Pretend card written to ${resolve(process.argv[2])}`);
}
