import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isOn, readHistory, RECORDING, setRating, turnOn } from '../core/history.js';

interface Song { path: string; plays?: number; rating?: number; last?: number; flag?: number }

/** A card with a database in Rockbox's layout. */
async function card(t: TestContext, songs: Song[], { little = true, serial = 100, dirty = 0 } = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rockbox-ui-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.rockbox'));
  const int = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => (little ? bytes.writeInt32LE(v, i * 4) : bytes.writeInt32BE(v, i * 4)));
    return bytes;
  };
  const names: Buffer[] = [];
  let offset = 12;
  const entries = songs.map((song, i) => {
    const text = Buffer.from(`/<microSD0>/${song.path}\0`);
    const numbers = new Array<number>(24).fill(0);
    numbers[4] = offset;
    numbers[15] = song.plays ?? 0;
    numbers[16] = song.rating ?? 0;
    numbers[17] = (song.plays ?? 0) * 1000;
    numbers[18] = song.last ?? 0;
    numbers[23] = song.flag ?? 0;
    names.push(Buffer.concat([int(text.length, i), text]));
    offset += 8 + text.length;
    return int(...numbers);
  });
  const magic = 0x54434810;
  await writeFile(join(root, '.rockbox/database_idx.tcd'),
    Buffer.concat([int(magic, 0, songs.length, serial, 1, dirty), ...entries]));
  await writeFile(join(root, '.rockbox/database_4.tcd'), Buffer.concat([int(magic, 0, songs.length), ...names]));
  return root;
}

const SONGS: Song[] = [
  { path: 'Album/01 Café.flac', plays: 3, rating: 8, last: 99, flag: 4 },
  { path: 'Album/02 Two.flac', last: 0 },
  { path: 'Gone.mp3', plays: 9, flag: 1 },
];

for (const little of [true, false]) {
  test(`reads plays and ratings (${little ? 'little' : 'big'}-endian)`, async (t) => {
    const history = (await readHistory(await card(t, SONGS, { little })))!;
    assert.deepEqual(history.get('album/01 café.flac'), { plays: 3, listened: 3000, rating: 8, playsSince: 0 });
    assert.deepEqual(history.get('album/02 two.flac'), { plays: 0, listened: 0, rating: 0, playsSince: null });
    assert.equal(history.has('gone.mp3'), false);
  });
}

test('rating a song changes only its rating and mark, and keeps a backup', async (t) => {
  const root = await card(t, SONGS);
  const file = join(root, '.rockbox/database_idx.tcd');
  const before = await readFile(file);
  const backup = join(root, 'backup');
  await setRating(root, ['Album/02 Two.flac'], 7, backup);
  const after = await readFile(file);
  const expected = Buffer.from(before);
  expected.writeInt32LE(7, 24 + 96 + 16 * 4);
  expected.writeInt32LE(4, 24 + 96 + 23 * 4);
  assert.deepEqual(after, expected);
  assert.equal((await readHistory(root))!.get('album/02 two.flac')!.rating, 7);
  // A second change leaves the backup as the database first was.
  await setRating(root, ['Album/02 Two.flac'], 2, backup);
  assert.deepEqual(await readFile(join(backup, 'database_idx.tcd')), before);
});

test('refuses songs it does not know, and databases it should not touch', async (t) => {
  const root = await card(t, SONGS);
  const file = join(root, '.rockbox/database_idx.tcd');
  const before = await readFile(file);
  // One unknown song stops the whole change.
  await assert.rejects(setRating(root, ['Album/02 Two.flac', 'New.flac'], 5, join(root, 'b')), /not in the player/);
  await assert.rejects(setRating(root, ['Album/02 Two.flac'], 11, join(root, 'b')), /not a rating/);
  assert.deepEqual(await readFile(file), before);

  const unfinished = await card(t, SONGS, { dirty: 1 });
  await assert.rejects(setRating(unfinished, ['Album/02 Two.flac'], 5, join(unfinished, 'b')), /unfinished/);

  await writeFile(file, before.subarray(0, before.length - 4));
  assert.equal(await readHistory(root), null);
  await assert.rejects(setRating(root, ['Album/02 Two.flac'], 5, join(root, 'b')), /could not be read/);
});

test('turns recording on in the settings Rockbox only reads', async (t) => {
  const root = await card(t, []);
  const config = join(root, '.rockbox/config.cfg');
  const fixed = join(root, '.rockbox/fixed.cfg');
  await writeFile(config, 'volume: -30\n');
  assert.equal(await isOn(root, RECORDING), false);
  await writeFile(fixed, 'brightness: 5\ngather runtime data: off\n');
  await turnOn(root, RECORDING);
  assert.equal(await readFile(fixed, 'utf8'), 'brightness: 5\ngather runtime data: on\n');
  assert.equal(await readFile(config, 'utf8'), 'volume: -30\n');
  assert.equal(await isOn(root, RECORDING), true);

  await rm(fixed);
  await writeFile(config, 'gather runtime data: on\r\n');
  assert.equal(await isOn(root, RECORDING), true);
});
