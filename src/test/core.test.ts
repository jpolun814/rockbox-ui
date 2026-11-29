import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { parseBuffer } from 'music-metadata';
import { readLibrary } from '../core/library.js';
import { cardPath, parsePlaylist } from '../core/playlist.js';
import { serveAudio } from '../main/serve-audio.js';

let root = '';

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'rockbox-ui-'));
  const script = new URL('../../scripts/fake-card.mjs', import.meta.url).href;
  const { makeFakeCard } = await import(script);
  makeFakeCard(root);
});
after(() => rm(root, { recursive: true, force: true }));

/** Every file with its contents, to show that reading changes nothing. */
async function snapshot(folder: string): Promise<string[]> {
  const names = (await readdir(folder, { recursive: true })).sort();
  return Promise.all(names.map(async (name) => {
    const path = join(folder, name);
    const info = await stat(path);
    return info.isFile() ? `${name} ${info.mtimeMs} ${(await readFile(path)).toString('base64')}` : name;
  }));
}

test('playlist lines skip the byte-order mark, comments and blanks', () => {
  const file = String.fromCharCode(0xfeff) + '#EXTM3U\r\n/a.flac\r\n\r\n#EXTINF:1,x\r\nb.flac\n';
  assert.deepEqual(parsePlaylist(file).lines.map((l) => l.raw), ['/a.flac', 'b.flac']);
});

test('playlist lines become paths from the card root', () => {
  assert.equal(cardPath('/<microSD0>/Album/01 Song.flac', 'Playlists'), 'Album/01 Song.flac');
  assert.equal(cardPath('/Album/01 Song.flac', 'Playlists'), 'Album/01 Song.flac');
  assert.equal(cardPath('../Album/01 Song.flac', 'Playlists'), 'Album/01 Song.flac');
  assert.equal(cardPath('..\\..\\secret.flac', 'Playlists'), null);
});

test('reads songs and playlists without changing the card', async () => {
  const beforeRead = await snapshot(root);
  const library = await readLibrary(root);

  assert.equal(library.tracks.length, 5);
  const unicode = library.tracks.find((t) => t.title === 'なんだよ');
  assert.equal(unicode?.artist, 'Other Act');
  assert.ok(Math.abs((unicode?.duration ?? 0) - 8) < 0.2);
  assert.equal(library.tracks.find((t) => t.path.startsWith('Broken/'))?.title, 'not really audio');

  const [mix] = library.playlists;
  assert.equal(mix?.name, 'Mix');
  assert.deepEqual(mix?.entries.map((e) => e.path !== null), [true, true, true, true, false]);
  assert.deepEqual(await snapshot(root), beforeRead);
});

test('silent practice songs keep their length', async () => {
  const { flac } = await import(new URL('../../scripts/fake-card.mjs', import.meta.url).href);
  const bytes: Buffer = flac({ seconds: 240, tags: { title: 'Quiet' } });
  const { format, common } = await parseBuffer(bytes);
  assert.equal(common.title, 'Quiet');
  assert.ok(Math.abs((format.duration ?? 0) - 240) < 0.2);
  assert.ok(bytes.length < 40_000);
});

test('serves the whole file or the part asked for', async () => {
  const file = join(root, '01-01 Loose Song.flac');
  const whole = await readFile(file);

  const all = await serveAudio(file, null);
  assert.equal(all.status, 200);
  assert.equal((await all.arrayBuffer()).byteLength, whole.length);

  const part = await serveAudio(file, 'bytes=4-7');
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('Content-Range'), `bytes 4-7/${whole.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), whole.subarray(4, 8));

  const tail = await serveAudio(file, 'bytes=-10');
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), whole.subarray(-10));

  assert.equal((await serveAudio(file, `bytes=${whole.length}-`)).status, 416);
});
