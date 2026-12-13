import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MPEGDecoder } from 'mpg123-decoder';
import { parseBuffer } from 'music-metadata';
import { checkCovers } from '../core/covers.js';
import { measureFile } from '../core/measure.js';
import { boxes, chunkOffsets } from '../core/mp4.js';
import { readLibrary } from '../core/library.js';
import { invert, writeSplices } from '../core/splice.js';
import { planTags, readMeta, type TagEdit } from '../core/tags.js';
import { gainTags, integrated, measure } from '../shared/loudness.js';
import { pictureInfo } from '../shared/pictures.js';

const fixture = (name: string) => fileURLToPath(new URL(`../../scripts/fixtures/${name}`, import.meta.url));

async function folder(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rockbox-ui-tags-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const write = async (root: string, path: string, data: Buffer | string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), data);
};

async function change(root: string, path: string, edit: TagEdit) {
  const planned = (await planTags(root, path, edit))!;
  await writeSplices(root, path, planned.splices);
  return planned;
}

/** Just enough of a JPEG to be told apart: its start, a frame header and its end. */
function jpeg({ progressive = false, size = 100, exif = false } = {}): Buffer {
  const frame = [0xff, progressive ? 0xc2 : 0xc0, 0, 11, 8, size >> 8, size & 255, size >> 8, size & 255, 1, 1, 0x11, 0];
  return Buffer.from([0xff, 0xd8, 0xff, exif ? 0xe1 : 0xe0, 0, 4, 0, 0, ...frame, 0xff, 0xd9]);
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 9, 0, 0, 0, 9]);
const art = (data: Buffer) => ({ data, width: 100, height: 100 });

const EDIT: TagEdit = {
  tags: { title: 'Nöw ünïcode 曲', artist: 'Band', albumArtist: 'Band', album: 'Record', trackNo: '7', discNo: '2', year: '1999', genre: 'Jazz, Soul', composer: 'Me' },
  other: { COMMENT: ['said'], MOOD: ['calm'], LABEL: ['Lbl'], replaygain_track_gain: ['-3.21 dB'] },
  picture: art(jpeg()),
};

async function checkWritten(file: Buffer, mimeType: string) {
  const { common } = await parseBuffer(file, { mimeType });
  assert.equal(common.title, 'Nöw ünïcode 曲');
  assert.equal(common.artist, 'Band');
  assert.equal(common.albumArtist, 'Band');
  assert.equal(common.album, 'Record');
  assert.equal(common.trackNumber, 7);
  assert.equal(common.discNumber, 2);
  assert.equal(common.year, 1999);
  assert.deepEqual(common.genres, ['Jazz', 'Soul']);
  assert.deepEqual(common.composers, ['Me']);
  assert.deepEqual(common.labels, ['Lbl']);
  assert.equal(common.replayGainTrackGain?.dB, -3.21);
  assert.deepEqual(Buffer.from(common.picture![0]!.data), jpeg());
}

const listed = async (root: string, path: string) => Object.fromEntries((await readMeta(root, path)).other);

async function samples(file: Buffer): Promise<Float32Array> {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  const { channelData } = decoder.decode(new Uint8Array(file));
  decoder.free();
  return channelData[0]!;
}

test('MP3 tags and covers are written without touching the sound', async (t) => {
  const root = await folder(t);
  const original = await readFile(fixture('tone.mp3'));
  await write(root, 'a.mp3', original);
  const before = await samples(original);

  const first = await change(root, 'a.mp3', EDIT);
  const written = await readFile(join(root, 'a.mp3'));
  await checkWritten(written, 'audio/mpeg');
  assert.deepEqual(await samples(written), before);
  const names = await listed(root, 'a.mp3');
  assert.equal(names.COMMENT, 'said');
  assert.equal(names.MOOD, 'calm');
  assert.ok(written.subarray(written.length - original.length).equals(original), 'the audio moved or changed');

  // A small change afterwards fits in the room left, so only the tag is written.
  await change(root, 'a.mp3', { tags: { title: 'Short' }, other: { MOOD: [] }, picture: null });
  const second = await readFile(join(root, 'a.mp3'));
  assert.equal(second.length, written.length);
  const { common } = await parseBuffer(second, { mimeType: 'audio/mpeg' });
  assert.equal(common.title, 'Short');
  assert.equal(common.picture, undefined);
  assert.equal(common.album, 'Record');
  assert.equal((await listed(root, 'a.mp3')).MOOD, undefined);
  assert.equal(await planTags(root, 'a.mp3', { tags: { title: 'Short' } }), null);

  // Undoing the first change now would write over the second.
  await assert.rejects(writeSplices(root, 'a.mp3', invert(first.splices)), /changed since/);
});

test('the old kind of tag at the end of an MP3 is kept in step', async (t) => {
  const root = await folder(t);
  const short = Buffer.alloc(128);
  short.write('TAG');
  short.write('Old title', 3);
  short.write('Old artist', 33);
  short.write('Old album', 63);
  short[126] = 4;
  short[127] = 8;
  const original = Buffer.concat([await readFile(fixture('tone.mp3')), short]);
  await write(root, 'a.mp3', original);
  assert.equal(await planTags(root, 'a.mp3', {}), null);

  const planned = await change(root, 'a.mp3', { tags: { title: 'New title', album: '' } });
  const written = await readFile(join(root, 'a.mp3'));
  const { common } = await parseBuffer(written, { mimeType: 'audio/mpeg' });
  // The new front tag says everything the old one did, as it takes its place.
  assert.equal(common.title, 'New title');
  assert.equal(common.artist, 'Old artist');
  assert.equal(common.album, undefined);
  assert.equal(common.trackNumber, 4);
  assert.equal(written.toString('latin1', written.length - 125, written.length - 116), 'New title');
  assert.ok(!written.includes('Old album'));

  await writeSplices(root, 'a.mp3', invert(planned.splices));
  assert.deepEqual(await readFile(join(root, 'a.mp3')), original);
});

/** The first bytes of every stretch of audio, found the way a player finds them. */
function chunks(file: Buffer): string[] {
  const moov = boxes(file).find((b) => b.type === 'moov')!;
  const part = file.subarray(moov.start, moov.end);
  const found: string[] = [];
  chunkOffsets(part, (at, wide) => {
    const offset = wide ? Number(part.readBigUInt64BE(at)) : part.readUInt32BE(at);
    found.push(file.subarray(offset, offset + 32).toString('hex'));
  });
  return found;
}

for (const name of ['tone.m4a', 'tone-end.m4a']) {
  test(`M4A tags are written and the audio is still found (${name})`, async (t) => {
    const root = await folder(t);
    const original = await readFile(fixture(name));
    await write(root, 'a.m4a', original);
    const before = chunks(original);
    assert.ok(before.length);

    const planned = await change(root, 'a.m4a', EDIT);
    const written = await readFile(join(root, 'a.m4a'));
    await checkWritten(written, 'audio/mp4');
    assert.deepEqual(chunks(written), before);
    assert.equal((await listed(root, 'a.m4a')).MOOD, 'calm');

    await change(root, 'a.m4a', { other: { LYRICS: ['la '.repeat(5000)] } });
    assert.deepEqual(chunks(await readFile(join(root, 'a.m4a'))), before);
    await change(root, 'a.m4a', { other: { LYRICS: [] }, picture: null });
    const smaller = await readFile(join(root, 'a.m4a'));
    assert.deepEqual(chunks(smaller), before);
    assert.equal((await parseBuffer(smaller, { mimeType: 'audio/mp4' })).common.picture, undefined);

    await write(root, 'b.m4a', original);
    await writeSplices(root, 'b.m4a', planned.splices);
    await writeSplices(root, 'b.m4a', invert(planned.splices));
    assert.deepEqual(await readFile(join(root, 'b.m4a')), original);
  });
}

test('the picture the player shows can be swapped and put back', async (t) => {
  const root = await folder(t);
  for (const [name, source] of [['a.mp3', 'tone.mp3'], ['a.m4a', 'tone.m4a']] as const) {
    await copyFile(fixture(source), join(root, name));
    await change(root, name, { picture: art(PNG) });
    const was = (await readMeta(root, name)).shown!;
    await change(root, name, { shown: art(jpeg()) });
    assert.deepEqual((await readMeta(root, name)).shown!.data, jpeg());
    await change(root, name, { shown: { item: was.item } });
    assert.deepEqual((await readMeta(root, name)).shown!.data, was.data);
    await change(root, name, { shown: null });
    assert.equal((await readMeta(root, name)).shown, null);
  }
});

test('covers the player cannot show are found', async (t) => {
  const root = await folder(t);
  const song = async (path: string, source: string, picture: Buffer | null) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await copyFile(fixture(source), join(root, path));
    await change(root, path, { tags: { album: dirname(path), artist: 'Band' }, ...(picture ? { picture: art(picture) } : {}) });
  };
  await song('Good/a.mp3', 'tone.mp3', jpeg());
  await song('Png/a.mp3', 'tone.mp3', PNG);
  await song('Png/b.mp3', 'tone.mp3', PNG);
  await song('Progressive/a.mp3', 'tone.mp3', jpeg({ progressive: true }));
  await song('Camera/a.m4a', 'tone.m4a', jpeg({ exif: true }));
  await song('Huge/a.mp3', 'tone.mp3', jpeg({ size: 3000 }));
  await song('Bare/a.mp3', 'tone.mp3', null);
  await song('Beside/a.mp3', 'tone.mp3', null);
  await write(root, 'Beside/Cover.JPG', jpeg());
  await song('Unread/a.mp3', 'tone.mp3', null);
  await write(root, 'Unread/front.png', PNG);
  // A picture file the player can read makes up for one it cannot.
  await song('Rescued/a.mp3', 'tone.mp3', PNG);
  await write(root, 'Rescued/folder.jpg', jpeg());

  const { problems, unread } = await checkCovers(root, (await readLibrary(root)).tracks);
  assert.equal(unread, 0);
  assert.deepEqual(problems.map((p) => [p.album, p.kind, p.fixable, p.paths.length]), [
    ['Bare', 'missing', false, 1], ['Camera', 'hidden', true, 1], ['Huge', 'large', true, 1],
    ['Png', 'hidden', true, 2], ['Progressive', 'hidden', true, 1], ['Unread', 'hidden', true, 1],
  ]);
  assert.deepEqual(pictureInfo(PNG), { format: 'png', progressive: false, jfif: false, width: 9, height: 9 });
});

test('songs with volume information are recognised in every format', async (t) => {
  const root = await folder(t);
  for (const [name, source] of [['a.mp3', 'tone.mp3'], ['a.m4a', 'tone.m4a']] as const) {
    await copyFile(fixture(source), join(root, name));
  }
  assert.deepEqual((await readLibrary(root)).tracks.map((track) => track.gain), [false, false]);
  for (const name of ['a.mp3', 'a.m4a']) await change(root, name, { other: { REPLAYGAIN_TRACK_GAIN: ['+1.00 dB'] } });
  assert.deepEqual((await readLibrary(root)).tracks.map((track) => track.gain), [true, true]);
});

/** A steady tone, at this many decibels below the loudest a sample can be. */
function tone(rate: number, decibels: number, seconds = 5): Float32Array {
  const level = 10 ** (decibels / 20);
  return Float32Array.from({ length: rate * seconds }, (_, i) => level * Math.sin((2 * Math.PI * 997 * i) / rate));
}

test('loudness follows the broadcast standard at any sample rate', () => {
  // By definition a 997 Hz tone at -23 dB in both channels measures -23.
  for (const rate of [44100, 48000, 96000]) {
    const both = measure([tone(rate, -23), tone(rate, -23)], rate);
    assert.ok(Math.abs(integrated([both])! - -23) < 0.05, `${rate}: ${integrated([both])}`);
    assert.ok(Math.abs(both.peak - 10 ** (-23 / 20)) < 0.001);
  }
  const loud = measure([tone(48000, -10), tone(48000, -10)], 48000);
  const quiet = measure([tone(48000, -30), tone(48000, -30)], 48000);
  assert.deepEqual(gainTags(loud, null), {
    REPLAYGAIN_TRACK_GAIN: ['-8.00 dB'], REPLAYGAIN_TRACK_PEAK: ['0.316228'],
    REPLAYGAIN_ALBUM_GAIN: [], REPLAYGAIN_ALBUM_PEAK: [],
  });
  // An album is judged as a whole, so its quiet song does not pull it down.
  assert.equal(gainTags(quiet, [loud, quiet])!.REPLAYGAIN_ALBUM_GAIN![0], '-8.00 dB');
  assert.equal(gainTags(quiet, [loud, quiet])!.REPLAYGAIN_TRACK_GAIN![0], '12.00 dB');
  assert.equal(gainTags(measure([new Float32Array(48000)], 48000), null), null);
});

test('a song measured a piece at a time is measured as if whole', async () => {
  const whole = await samples(await readFile(fixture('tone.mp3')));
  const expected = integrated([measure([whole], 22050)])!;
  assert.ok(Math.abs(integrated([await measureFile(fixture('tone.mp3'))])! - expected) < 0.05);
});
