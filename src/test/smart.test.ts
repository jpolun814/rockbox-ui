import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { flacPart, mono, RATE } from '../core/clips.js';
import { FILE, readSounds, writeSounds } from '../core/sounds.js';
import { asMusic, closest, lookFor, nextToHear, progress, SIZE, sum, unit, type Sound } from '../shared/smart.js';
import type { Track } from '../shared/types.js';

const track = (path: string, plays = 0, title = path) =>
  ({ path, title, artist: 'A', size: 10, history: { plays, listened: 0, rating: 0, playsSince: null } }) as Track;
const sound = (stage: 1 | 2, x = 1, y = 0, size = 10): Sound => {
  const vector = new Float32Array(SIZE);
  vector[0] = x;
  vector[1] = y;
  return { size, stage, vector };
};

test('hears every song once, the most played first, before any again', () => {
  const tracks = [track('a', 1), track('b', 9), track('c', 5)];
  const sounds = new Map<string, Sound>();
  const order: string[] = [];
  for (let job; (job = nextToHear(tracks, sounds, new Set(['c'])));) {
    order.push(job.track.path + job.stage);
    sounds.set(job.track.path, sound(job.stage));
  }
  assert.deepEqual(order, ['b1', 'a1', 'b2', 'a2']);
  // A replaced file is heard again.
  sounds.set('a', sound(2, 1, 0, 99));
  assert.deepEqual(nextToHear(tracks, sounds, new Set(['c']))?.stage, 1);
  assert.deepEqual(progress(tracks, sounds), { total: 3, once: 1, twice: 1 });
});

test('picks the closest songs, one version of each', () => {
  const tracks = [track('far', 0, 'Far'), track('near', 0, 'Song'), track('live', 0, 'Song (Live)'), track('unheard', 0, 'Other')];
  const sounds = new Map([['far', sound(1, 0, 1)], ['near', sound(1, 1, 0)], ['live', sound(1, 0.9, 0.1)]]);
  assert.deepEqual(closest(sound(1).vector, tracks, sounds, 5).map((t) => t.path), ['near', 'far']);
  assert.ok(Math.abs(Math.hypot(...unit(sum([[3, 0], [0, 4]]))) - 1) < 1e-6);
});

test('keeps what was heard on the card, and ignores a damaged file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sounds-'));
  await mkdir(join(root, '.rockbox'));
  assert.equal((await readSounds(root)).size, 0);
  await writeSounds(root, new Map([['Music/ü.flac', sound(2, 0.5, 0.25)]]));
  const back = (await readSounds(root)).get('Music/ü.flac')!;
  assert.deepEqual([back.size, back.stage, back.vector[0], back.vector[1]], [10, 2, 0.5, 0.25]);
  await writeFile(join(root, FILE), 'nonsense');
  assert.equal((await readSounds(root)).size, 0);
  await rm(root, { recursive: true });
});

test('cuts a FLAC file to its description and one stretch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'flac-'));
  const info = Buffer.alloc(34);
  // 1000 Hz, and 100,000 samples: 100 seconds.
  info.writeBigUInt64BE((1000n << 44n) | 100_000n, 10);
  const picture = Buffer.alloc(5000, 7);
  const audio = Buffer.from(Array.from({ length: 100_000 }, (_, i) => Math.floor(i / 1000)));
  await writeFile(join(root, 'a.flac'), Buffer.concat([
    Buffer.from('fLaC'), Buffer.from([0, 0, 0, 34]), info, Buffer.from([0x86, 0, 0x13, 0x88]), picture, audio,
  ]));
  const part = await flacPart(join(root, 'a.flac'), 0.5);
  assert.equal(part.length, 8 + 34 + 13_000);
  assert.equal(part[4], 0x80);
  // The stretch is centred half way through.
  assert.equal(part[42 + 6500], 50);
  assert.equal((await flacPart(join(root, 'a.flac'), 0.99))[42 + 12_999], 99);
  await rm(root, { recursive: true });
});

test('mixes to one channel at the model rate', () => {
  const left = new Float32Array(RATE * 4).fill(1);
  const right = new Float32Array(RATE * 4).fill(0);
  const out = mono({ channelData: [left, right], samplesDecoded: left.length, sampleRate: RATE * 2 }, 0);
  assert.equal(out.length, RATE * 2);
  assert.equal(out[100], 0.5);
});

test('words a description as music, and discounts songs that fit anything', () => {
  assert.equal(asMusic('happy'), 'happy music');
  assert.equal(asMusic('a sad song'), 'a sad song');
  assert.deepEqual([...lookFor(new Float32Array([1, 0]), [new Float32Array([0, 1]), new Float32Array([0, 1])])], [1, -0.5]);
});
