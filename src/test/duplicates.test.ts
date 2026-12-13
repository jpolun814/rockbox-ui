import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { findDuplicates } from '../core/duplicates.js';
import { planRemoval, removeDuplicates, restoreRemoval } from '../core/remove.js';
import type { DuplicateChoice } from '../shared/types.js';

let root = '';
const { flac } = await import(new URL('../../scripts/fake-card.mjs', import.meta.url).href);
const song = (mark: number, title: string): Buffer => flac({ seconds: 2, mark, tags: { title } });
const write = async (path: string, data: string | Buffer) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), data);
};
const read = (path: string) => readFile(join(root, path), 'utf8');

const PATHS = ['loose.flac', 'Album/01.flac', 'Other/retagged.flac', 'Album/02.flac'];
const MIX = '/<microSD0>/loose.flac\n/<microSD0>/Album/02.flac\n/<microSD0>/Album/01.flac\n';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rockbox-ui-dupes-'));
  await write('loose.flac', song(1, 'Song'));
  await write('Album/01.flac', song(1, 'Song'));
  await write('Other/retagged.flac', song(1, 'Song, renamed with a longer title'));
  // Same length and format, different sound.
  await write('Album/02.flac', song(2, 'Another'));
  await write('Playlists/Mix.m3u8', MIX);
  await write('Playlists/Old.m3u8', '/<microSD0>/Other/retagged.flac\n');
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function choice(): Promise<DuplicateChoice> {
  const { unsure } = await findDuplicates(root, PATHS);
  const copies = unsure[0]!.sounds.find((s) => s.length === 3)!;
  const keep = copies.find((c) => c.path === 'Album/01.flac')!;
  return { keep, remove: copies.filter((c) => c !== keep) };
}

test('copies are found whatever their tags, and different sound is kept apart', async () => {
  const scan = await findDuplicates(root, PATHS);
  // The odd one out shares length and format, so decoding gets the final word on it.
  assert.equal(scan.unsure.length, 1);
  const sounds = scan.unsure[0]!.sounds.map((s) => s.map((c) => c.path).sort());
  assert.deepEqual(sounds.sort((a, b) => b.length - a.length),
    [['Album/01.flac', 'Other/retagged.flac', 'loose.flac'], ['Album/02.flac']]);
  const [three] = scan.unsure[0]!.sounds.filter((s) => s.length === 3);
  assert.equal(new Set(three!.map((c) => c.fileHash)).size, 2);

  const pair = await findDuplicates(root, ['loose.flac', 'Album/01.flac']);
  assert.equal(pair.groups.length, 1);
  assert.equal(pair.unsure.length, 0);
});

test('removing repoints playlists first, drops the repeat it would make, and backs up', async () => {
  const plan = await planRemoval(root, [await choice()]);
  assert.deepEqual(plan.summary.sort(), [
    '"Mix": 1 entry switched to the kept copy, 1 repeat removed',
    '"Old": 1 entry switched to the kept copy',
  ]);
  const backup = join(root, 'backup');
  await removeDuplicates(root, plan, backup, join(root, '.kept'));
  assert.equal(await read('Playlists/Mix.m3u8'), '/<microSD0>/Album/01.flac\n/<microSD0>/Album/02.flac\n');
  assert.equal(await read('Playlists/Old.m3u8'), '/<microSD0>/Album/01.flac\n');
  assert.equal(await readFile(join(backup, 'Mix.m3u8'), 'utf8'), MIX);
  assert.deepEqual((await readdir(join(root, 'Album'))).sort(), ['01.flac', '02.flac']);
  assert.deepEqual(await readdir(join(root, 'Other')), []);
  assert.ok(!(await readdir(root)).includes('loose.flac'));
});

test('a removal can be undone, keeping playlists changed since', async () => {
  const before = await readFile(join(root, 'loose.flac'));
  const old = await read('Playlists/Old.m3u8');
  const { removal, problem } = await removeDuplicates(
    root, await planRemoval(root, [await choice()]), join(root, '.backup'), join(root, '.kept'));
  assert.equal(problem, null);
  await write('Playlists/Old.m3u8', '/<microSD0>/Album/02.flac\n');

  assert.deepEqual(await restoreRemoval(root, removal), { changed: ['Old.m3u8'] });
  assert.deepEqual(await readFile(join(root, 'loose.flac')), before);
  assert.deepEqual(await readdir(join(root, 'Other')), ['retagged.flac']);
  assert.equal(await read('Playlists/Mix.m3u8'), MIX);
  assert.notEqual(await read('Playlists/Old.m3u8'), old);
});

test('undo will not write over a different file', async () => {
  const { removal } = await removeDuplicates(
    root, await planRemoval(root, [await choice()]), join(root, '.backup'), join(root, '.kept'));
  await write('loose.flac', song(2, 'Something else'));
  await assert.rejects(restoreRemoval(root, removal), /another file/);
});

test('refuses unsafe removals', async () => {
  const good = await choice();
  await assert.rejects(planRemoval(root, [{ keep: good.keep, remove: [good.keep] }]), /both to keep and to remove/);
  await assert.rejects(planRemoval(root, [{ keep: good.keep, remove: [{ ...good.remove[0]!, path: '../x.flac' }] }]), /not a song/);
  await assert.rejects(planRemoval(root, [{ keep: { ...good.keep, size: 1 }, remove: good.remove }]), /changed since/);

  await write('Elsewhere/stray.m3u', '/loose.flac\n');
  await assert.rejects(planRemoval(root, [good]), /cannot be updated safely/);
});
