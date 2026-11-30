import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { backupFolder, planBackup, runBackup } from '../core/backup.js';

async function setUp() {
  const base = await mkdtemp(join(tmpdir(), 'backup-'));
  const card = join(base, 'card');
  const disk = join(base, 'disk');
  await mkdir(join(card, 'Album'), { recursive: true });
  await mkdir(join(card, 'System Volume Information'));
  await mkdir(disk);
  await writeFile(join(card, 'Album/song.flac'), 'good music');
  await writeFile(join(card, 'System Volume Information/x'), 'x');
  return { base, card, disk };
}
const back = async (card: string, folder: string, stamp: string) =>
  runBackup(card, folder, await planBackup(card, folder), { stamp });

test('copies what is new, then nothing', async () => {
  const { base, card, disk } = await setUp();
  assert.equal((await back(card, disk, 'one')).copied, 1);
  assert.equal(await readFile(join(disk, 'Card/Album/song.flac'), 'utf8'), 'good music');
  assert.deepEqual(await readdir(join(disk, 'Card')), ['Album']);
  const again = await planBackup(card, disk);
  assert.deepEqual([again.files.length, again.kept], [0, 1]);
  await rm(base, { recursive: true });
});

test('keeps the old copy when a file changes, and keeps what the card loses', async () => {
  const { base, card, disk } = await setUp();
  await back(card, disk, 'one');
  await writeFile(join(card, 'Album/song.flac'), 'damaged');
  await back(card, disk, 'two');
  assert.equal(await readFile(join(disk, 'Card/Album/song.flac'), 'utf8'), 'damaged');
  assert.equal(await readFile(join(disk, 'Earlier versions/two/Album/song.flac'), 'utf8'), 'good music');
  await rm(join(card, 'Album/song.flac'));
  await back(card, disk, 'three');
  assert.equal(await readFile(join(disk, 'Card/Album/song.flac'), 'utf8'), 'damaged');
  await rm(base, { recursive: true });
});

test('a new time alone makes no earlier version; same size but new contents does', async () => {
  const { base, card, disk } = await setUp();
  await back(card, disk, 'one');
  const later = new Date(Date.now() + 3_600_000);
  await utimes(join(card, 'Album/song.flac'), later, later);
  assert.equal((await back(card, disk, 'two')).copied, 0);
  assert.equal((await planBackup(card, disk)).files.length, 0);
  await writeFile(join(card, 'Album/song.flac'), 'bad! music');
  await utimes(join(card, 'Album/song.flac'), new Date(0), new Date(0));
  assert.equal((await back(card, disk, 'three')).copied, 1);
  assert.equal(await readFile(join(disk, 'Earlier versions/three/Album/song.flac'), 'utf8'), 'good music');
  await rm(base, { recursive: true });
});

test('stays off the card, and out of the way of other files', async () => {
  const { base, card, disk } = await setUp();
  await assert.rejects(backupFolder(card, card), /not on the card/);
  await assert.rejects(backupFolder(card, join(card, 'Album')), /not on the card/);
  assert.ok((await backupFolder(card, disk)).endsWith('disk'));
  await writeFile(join(disk, 'my notes.txt'), 'x');
  assert.ok((await backupFolder(card, disk)).endsWith('Rockbox backup'));
  await rm(base, { recursive: true });
});

test('can be stopped without leaving half a file', async () => {
  const { base, card, disk } = await setUp();
  const stop = new AbortController();
  stop.abort();
  const result = await runBackup(card, disk, await planBackup(card, disk), { stamp: 'one', signal: stop.signal });
  assert.deepEqual([result.copied, result.cancelled], [0, true]);
  assert.deepEqual((await planBackup(card, disk)).files.map((f) => f.why), ['new']);
  await rm(base, { recursive: true });
});
