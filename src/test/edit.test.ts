import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { FLACDecoder } from '@wasm-audio-decoders/flac';
import { parseBuffer } from 'music-metadata';
import { applyChanges, findChanges, loadTracks, saveTracks } from '../core/cache.js';
import { invert, writeSplices } from '../core/splice.js';
import { planTags, readMeta, type Picture } from '../core/tags.js';
import { readLibrary } from '../core/library.js';
import { readHistory } from '../core/history.js';
import { renamedPath, renameSong } from '../core/rename.js';
import type { TagChange } from '../shared/types.js';

const { flac } = await import(new URL('../../scripts/fake-card.mjs', import.meta.url).href);

async function folder(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rockbox-ui-edit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const write = async (root: string, path: string, data: string | Buffer) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), data);
};

const block = (type: number, data: Buffer, last = false) => {
  const head = Buffer.alloc(4);
  head[0] = type | (last ? 0x80 : 0);
  head.writeUIntBE(data.length, 1, 3);
  return Buffer.concat([head, data]);
};

/** A tone with these extra blocks after its tags, and perhaps an ID3 tag on the front. */
function song({ extra = [] as [number, Buffer][], id3 = false } = {}): Buffer {
  const plain: Buffer = flac({
    seconds: 1, hertz: 440,
    tags: { title: 'Old', artist: 'Someone', album: 'Record', tracknumber: '3/12', replaygain_track_gain: '-6 dB' },
  });
  const info = plain.subarray(4, 4 + 38);
  const comments = Buffer.from(plain.subarray(42, 46 + plain.readUIntBE(43, 3)));
  const audio = plain.subarray(42 + comments.length);
  comments[0]! &= 0x7f;
  const blocks = extra.map(([type, data], i) => block(type, data, i === extra.length - 1));
  if (!extra.length) comments[0]! |= 0x80;
  const front = id3 ? Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x0a', 'latin1'), Buffer.alloc(10)]) : Buffer.alloc(0);
  return Buffer.concat([front, Buffer.from('fLaC'), info, comments, ...blocks, audio]);
}

async function sound(file: Buffer): Promise<Float32Array> {
  const decoder = new FLACDecoder();
  await decoder.ready;
  // The decoder is only given the FLAC stream, not any ID3 tag in front of it.
  const { channelData, errors } = await decoder.decodeFile(new Uint8Array(file.subarray(file.indexOf('fLaC'))));
  decoder.free();
  assert.deepEqual(errors, []);
  return channelData[0]!;
}

const tagsOf = async (file: Buffer) => (await parseBuffer(file, { mimeType: 'audio/flac' })).common;

const readTags = async (root: string, path: string) => (await readMeta(root, path)).other;

async function change(root: string, tags: TagChange, picture?: Picture | null) {
  const planned = (await planTags(root, 'song.flac', { tags, ...(picture === undefined ? {} : { picture }) }))!;
  await writeSplices(root, 'song.flac', planned.splices);
  return planned;
}

const picture = (size: number): Picture => ({ data: Buffer.alloc(size, 7), width: 10, height: 10 });
const SEEKTABLE: [number, Buffer] = [3, Buffer.alloc(18)];

for (const [name, options] of Object.entries({
  'no padding': {},
  'padding': { extra: [SEEKTABLE, [1, Buffer.alloc(4000)] as [number, Buffer]] },
  'an ID3 tag in front': { id3: true, extra: [[1, Buffer.alloc(64)] as [number, Buffer]] },
})) {
  test(`changes tags and cover, leaving the sound alone (${name})`, async (t) => {
    const root = await folder(t);
    const original = song(options);
    await write(root, 'song.flac', original);
    const before = await sound(original);

    const first = await change(root, { title: 'A new and rather longer title ü', genre: 'Jazz, Soul', trackNo: '4', artist: '' }, picture(3000));
    const after = await readFile(join(root, 'song.flac'));
    const tags = await tagsOf(after);
    assert.equal(tags.title, 'A new and rather longer title ü');
    assert.deepEqual(tags.genres, ['Jazz', 'Soul']);
    assert.equal(tags.trackNumber, 4);
    assert.ok(after.includes('TRACKNUMBER=4/12'));
    assert.equal(tags.artist, undefined);
    assert.equal(tags.album, 'Record');
    assert.ok(after.includes('REPLAYGAIN_TRACK_GAIN=-6 dB'));
    assert.equal(tags.picture?.[0]?.data.length, 3000);
    assert.deepEqual(await sound(after), before);
    // Room that was there is used rather than rewriting the file.
    if (name === 'padding') assert.equal(after.length, original.length);

    await change(root, {}, null);
    const bare = await readFile(join(root, 'song.flac'));
    assert.equal((await tagsOf(bare)).picture, undefined);
    assert.deepEqual(await sound(bare), before);
    // Undoing walks back the same way.
    const front = first.splices[0]!.from;
    const now = bare.subarray(0, bare.length - (original.length - front.length));
    await writeSplices(root, 'song.flac', [{ at: 0, from: Buffer.from(now), to: front }]);
    assert.deepEqual(await readFile(join(root, 'song.flac')), original);
    assert.deepEqual(await readdir(root), ['song.flac']);
  });
}

test('other tags can be listed, changed, added and removed', async (t) => {
  const root = await folder(t);
  await write(root, 'song.flac', song({ extra: [[1, Buffer.alloc(100_000)]] }));
  assert.deepEqual(await readTags(root, 'song.flac'), [['REPLAYGAIN_TRACK_GAIN', '-6 dB']]);
  const planned = (await planTags(root, 'song.flac', {
    other: { mood: ['Calm', 'Slow'], COMMENT: ['two\nlines'], REPLAYGAIN_TRACK_GAIN: [] },
  }))!;
  await writeSplices(root, 'song.flac', planned.splices);
  assert.deepEqual(await readTags(root, 'song.flac'), [['MOOD', 'Calm'], ['MOOD', 'Slow'], ['COMMENT', 'two\nlines']]);
  assert.equal((await tagsOf(await readFile(join(root, 'song.flac')))).title, 'Old');
  await assert.rejects(planTags(root, 'song.flac', { other: { TITLE: ['x'] } }), /box of its own/);
  await assert.rejects(planTags(root, 'song.flac', { other: { 'a=b': ['x'] } }), /tag name/);
});

test('a saved copy of the songs is brought up to date by reading only what changed', async (t) => {
  const root = await folder(t);
  await mkdir(join(root, '.rockbox'));
  await write(root, 'keep.flac', song());
  await write(root, 'change.flac', song());
  await write(root, 'gone.flac', song());
  const { tracks } = await readLibrary(root);
  await saveTracks(root, tracks);
  const loaded = (await loadTracks(root))!;
  assert.deepEqual(loaded, tracks);
  // The list goes wherever the card does, whatever it is then called.
  const moved = await folder(t);
  await cp(root, moved, { recursive: true, preserveTimestamps: true });
  assert.deepEqual(await loadTracks(moved), tracks);
  // The clocks going forward is not a change to every song.
  const later = new Date(loaded[0]!.modified + 3_600_000);
  await utimes(join(root, loaded[0]!.path), later, later);
  assert.deepEqual(await findChanges(root, loaded), { read: [], gone: [] });

  const planned = (await planTags(root, 'change.flac', { tags: { title: 'Retagged' } }))!;
  await writeSplices(root, 'change.flac', planned.splices);
  await rm(join(root, 'gone.flac'));
  await write(root, 'new.flac', song());
  const changes = await findChanges(root, loaded);
  assert.deepEqual(changes.read.map((track) => track.path).sort(), ['change.flac', 'new.flac']);
  assert.deepEqual(changes.gone, ['gone.flac']);
  const now = applyChanges(loaded, changes);
  assert.deepEqual(now.map((track) => track.path).sort(), ['change.flac', 'keep.flac', 'new.flac']);
  assert.equal(now.find((track) => track.path === 'change.flac')!.title, 'Retagged');
});

test('refuses what it cannot change safely', async (t) => {
  const root = await folder(t);
  await write(root, 'bad.flac', 'this is not audio');
  await write(root, 'song.flac', song());
  await assert.rejects(planTags(root, 'bad.flac', { tags: { title: 'x' } }), /not a FLAC/);
  await assert.rejects(planTags(root, 'song.ogg', { tags: { title: 'x' } }), /kind of file/);
  await assert.rejects(planTags(root, 'song.flac', { picture: picture(20_000_000) }), /too large/);
  assert.equal(await planTags(root, 'song.flac', { tags: { title: 'Old' } }), null);
  const wrong = [{ at: 0, from: Buffer.from('something else'), to: Buffer.from('x') }];
  await assert.rejects(writeSplices(root, 'song.flac', wrong), /changed since/);
  const two = [{ at: 2, from: Buffer.from('ab'), to: Buffer.from('abcd') }, { at: 8, from: Buffer.from('x'), to: Buffer.from('y') }];
  assert.deepEqual(invert(two).map((splice) => splice.at), [2, 10]);
});

/** A database as Rockbox lays it out, and the check it makes when loading it into memory. */
async function database(root: string, paths: string[]) {
  const int = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => bytes.writeInt32LE(v, i * 4));
    return bytes;
  };
  const names: Buffer[] = [];
  let offset = 12;
  const entries = paths.map((path, i) => {
    const text = Buffer.from(`/<microSD0>/${path}\0`);
    const numbers = new Array<number>(24).fill(0);
    numbers[4] = offset;
    numbers[15] = i + 1;
    numbers[16] = 8;
    names.push(Buffer.concat([int(text.length, i), text]));
    offset += 8 + text.length;
    return int(...numbers);
  });
  const magic = 0x54434810;
  await write(root, '.rockbox/database_idx.tcd', Buffer.concat([int(magic, 0, paths.length, 1, 1, 0), ...entries]));
  await write(root, '.rockbox/database_4.tcd', Buffer.concat([int(magic, offset - 12, paths.length), ...names]));
}

async function check(root: string): Promise<string[]> {
  const master = await readFile(join(root, '.rockbox/database_idx.tcd'));
  const names = await readFile(join(root, '.rockbox/database_4.tcd'));
  assert.equal(master.readInt32LE(20), 0, 'left marked unfinished');
  assert.equal(names.readInt32LE(4), names.length - 12);
  const found: string[] = [];
  for (let at = 12; at < names.length;) {
    const length = names.readInt32LE(at);
    const entry = names.readInt32LE(at + 4);
    assert.equal(master.readInt32LE(24 + entry * 96 + 16), at, 'entry does not point at its name');
    assert.equal(names[at + 8 + length - 1], 0);
    found.push(names.toString('utf8', at + 8, at + 8 + length - 1));
    at += 8 + length;
  }
  return found;
}

test('renaming keeps playlists, play counts, the log and lyrics with the song', async (t) => {
  const root = await folder(t);
  await write(root, 'Album/01.flac', 'one');
  await write(root, 'Album/01.lrc', 'words');
  await write(root, 'Album/02.flac', 'two');
  await write(root, 'Playlists/Mix.m3u8', '/<microSD0>/Album/01.flac\n/<microSD0>/Album/02.flac\n');
  await write(root, '.rockbox/playback.log', '1:2:3:/<microSD0>/Album/01.flac\n4:5:6:/<microSD0>/Album/02.flac\n');
  await database(root, ['Album/01.flac', 'Album/02.flac']);
  const backup = join(root, '.backup');

  const to = renamedPath('Album/01.flac', 'A much longer name ü');
  await renameSong(root, 'Album/01.flac', to, backup);
  assert.equal(to, 'Album/A much longer name ü.flac');
  assert.deepEqual((await readdir(join(root, 'Album'))).sort(), ['02.flac', 'A much longer name ü.flac', 'A much longer name ü.lrc']);
  assert.equal(await readFile(join(root, 'Playlists/Mix.m3u8'), 'utf8'), `/<microSD0>/${to}\n/<microSD0>/Album/02.flac\n`);
  assert.deepEqual(await check(root), [`/<microSD0>/${to}`, '/<microSD0>/Album/02.flac']);
  const history = (await readHistory(root))!;
  assert.equal(history.get(to.toLowerCase())!.plays, 1);
  assert.equal(history.get('album/02.flac')!.plays, 2);
  assert.match(await readFile(join(root, '.rockbox/playback.log'), 'utf8'), /A much longer name ü\.flac\n4:5:6/);

  // Back again, and a change of letter case only.
  await renameSong(root, to, 'Album/01.flac', backup);
  assert.deepEqual(await check(root), ['/<microSD0>/Album/01.flac', '/<microSD0>/Album/02.flac']);
  await renameSong(root, 'Album/02.flac', 'Album/02.FLAC', backup);
  assert.ok((await readdir(join(root, 'Album'))).includes('02.FLAC'));
});

test('a refused rename changes nothing', async (t) => {
  const root = await folder(t);
  await write(root, 'a.flac', 'one');
  await write(root, 'b.flac', 'two');
  await write(root, 'Elsewhere/list.m3u', '/a.flac\n');
  const backup = join(root, '.backup');
  await assert.rejects(renameSong(root, 'a.flac', 'b.flac', backup), /already a file/);
  await assert.rejects(renameSong(root, 'a.flac', 'c.flac', backup), /cannot be updated safely/);
  assert.throws(() => renamedPath('a.flac', 'x/y'), /cannot contain/);
  assert.throws(() => renamedPath('a.flac', '  '), /Give the file a name/);
  assert.ok(await stat(join(root, 'a.flac')));
});

test('volume tags leave the seek table alone, and leave room behind', async (t) => {
  const root = await folder(t);
  const points = Buffer.alloc(20 * 18);
  for (let i = 0; i < 20; i++) points.writeUInt32BE(i * 100, i * 18 + 4);
  const original = song({ extra: [[3, points]] });
  await write(root, 'song.flac', original);
  const gain = (value: string) => ({ other: { REPLAYGAIN_TRACK_GAIN: [value], REPLAYGAIN_ALBUM_GAIN: [value] } });

  await writeSplices(root, 'song.flac', (await planTags(root, 'song.flac', gain('-6.00 dB')))!.splices);
  const grown = await readFile(join(root, 'song.flac'));
  assert.ok(grown.includes(points));
  assert.deepEqual(await sound(grown), await sound(original));

  // The room left behind takes the next change without moving the sound.
  await writeSplices(root, 'song.flac', (await planTags(root, 'song.flac', gain('-12.00 dB')))!.splices);
  assert.equal((await readFile(join(root, 'song.flac'))).length, grown.length);
});
