import assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { afterEach, beforeEach, test } from 'node:test';
import { ZipFile } from 'yazl';
import { canImport, musicFolderFor, planImport, runImport, safeName } from '../core/import.js';
import { PRACTICE_MARKER } from '../core/save.js';

let temp = '';
let card = '';
let music = '';
let zip = '';

const write = async (path: string, data: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
};
const makeZip = async (path: string, files: Record<string, string>) => {
  const archive = new ZipFile();
  for (const [name, data] of Object.entries(files)) archive.addBuffer(Buffer.from(data), name);
  archive.end();
  await pipeline(archive.outputStream, createWriteStream(path));
};
const all = async (folder: string) =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((i) => i.isFile())
    .map((i) => join(i.parentPath, i.name).slice(folder.length + 1).replaceAll('\\', '/'))
    .filter((p) => !p.startsWith('.rockbox/'))
    .sort();

const FOLDER = 'Artist - Christmas… Again';

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'rockbox-ui-import-'));
  card = join(temp, 'card');
  music = join(temp, 'music');
  zip = join(temp, 'download.zip');
  await write(join(card, PRACTICE_MARKER), 'x');
  await mkdir(music);
  await makeZip(zip, {
    [`${FOLDER}/01 Can’t Stop.flac`]: 'first song',
    [`${FOLDER}/02 Two.flac`]: 'second song',
    [`${FOLDER}/booklet.pdf`]: 'notes',
  });
});
afterEach(() => rm(temp, { recursive: true, force: true }));

test('names that could escape the folder are left out', () => {
  assert.equal(safeName('Album/01 Song.flac'), 'Album/01 Song.flac');
  assert.equal(safeName('Album/What?.flac'), 'Album/What_.flac');
  for (const bad of ['../x.flac', 'a/../../x.flac', '/etc/x', 'C:/x.flac', '__MACOSX/x.flac', 'a/._x.flac', 'folder/']) {
    assert.equal(safeName(bad), null, bad);
  }
});

test('adds songs to both places; the booklet goes to Music only', async () => {
  const plan = await planImport([zip], card, music);
  assert.deepEqual(plan.files.map((f) => [f.card, f.music]), [['add', 'add'], ['add', 'add'], ['skip', 'add']]);
  const result = await runImport(plan);

  assert.deepEqual([result.cardFiles, result.musicFiles], [2, 3]);
  assert.deepEqual(result.cardSongs, [`${FOLDER}/01 Can’t Stop.flac`, `${FOLDER}/02 Two.flac`]);
  assert.deepEqual(await all(card), result.cardSongs);
  assert.equal((await all(music)).length, 3);
  assert.equal(await readFile(join(card, FOLDER, '02 Two.flac'), 'utf8'), 'second song');

  const again = await planImport([zip], card, music);
  assert.ok(again.files.every((f) => f.card !== 'add' && f.music === 'have'));
});

test('never replaces a file that is already there', async () => {
  await write(join(music, FOLDER, '02 Two.flac'), 'my own version');
  await write(join(card, FOLDER, '01 Can’t Stop.flac'), 'first song');
  const plan = await planImport([zip], card, music);
  assert.deepEqual(plan.files.map((f) => [f.card, f.music]), [['have', 'add'], ['add', 'differs'], ['skip', 'add']]);
  await runImport(plan);
  assert.equal(await readFile(join(music, FOLDER, '02 Two.flac'), 'utf8'), 'my own version');

  // A file that appears after the preview is not replaced either.
  await rm(join(card, FOLDER, '02 Two.flac'));
  const stale = await planImport([zip], card, music);
  await write(join(card, FOLDER, '02 Two.flac'), 'arrived late');
  await assert.rejects(runImport(stale), /appeared during the import/);
  assert.equal(await readFile(join(card, FOLDER, '02 Two.flac'), 'utf8'), 'arrived late');
  assert.ok(!(await all(card)).some((p) => p.includes('importing')));
});

test('says so when a zip cannot be used', async () => {
  await write(join(temp, 'broken.zip'), 'not a zip');
  await makeZip(join(temp, 'photos.zip'), { 'a.jpg': 'x' });
  const plan = await planImport([join(temp, 'broken.zip'), join(temp, 'photos.zip')], card, music);
  assert.equal(plan.files.length, 0);
  assert.match(plan.problems.join(' '), /broken\.zip could not be read.*photos\.zip has no songs/);
});

test('practice cards use a pretend Music folder; real cards are off for now', async () => {
  assert.equal(await musicFolderFor(card, music), `${card}-music`);
  const real = join(temp, 'real');
  await mkdir(real);
  assert.equal(await musicFolderFor(real, music), music);
  assert.equal(await canImport(real), false);
  await assert.rejects(runImport(await planImport([zip], real, music)), /switched off/);
  assert.deepEqual(await all(real), []);
  assert.deepEqual(await all(music), []);
});
