import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { knownPaths, readPlaylists } from '../core/library.js';
import { albumsOf, artistsOf, isByArtist } from '../shared/browse.js';
import type { Track } from '../shared/types.js';
import { parsePlaylist, writePlaylist } from '../core/playlist.js';
import { canSave, savePlaylists } from '../core/save.js';
import {
  addSongs, describe, draftOf, isChanged, moveTo, nameProblem, removeRepeats, toChange, type Draft,
} from '../shared/edit.js';

let temp = '';
let folder = '';
let backup = '';
const FAV = '/<microSD0>/A/one.flac\n/<microSD0>/A/two.flac\n/<microSD0>/A/one.flac\n';

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'rockbox-ui-save-'));
  folder = join(temp, 'Playlists');
  backup = join(temp, 'backup');
  await savePlaylists(folder, [], backup);
  await writeFile(join(folder, 'Fav.m3u8'), FAV);
  await writeFile(join(folder, 'Calm.m3u8'), '/<microSD0>/A/two.flac\n');
});
afterEach(() => rm(temp, { recursive: true, force: true }));

const known = knownPaths(['A/one.flac', 'A/two.flac']);
const draft = async (name: string): Promise<Draft> =>
  draftOf((await readPlaylists(temp, 'Playlists', known)).find((p) => p.name === name)!);
const text = (file: string) => readFile(join(folder, file), 'utf8');
const listing = async () => (await readdir(folder)).sort();

test('rewriting keeps the byte-order mark, line endings and comments', () => {
  const original = '﻿#EXTM3U\r\n#EXTINF:1,One\r\n/one.flac\r\n#EXTINF:2,Two\r\n/two.flac\r\n#end\r\n';
  const parsed = parsePlaylist(original);
  assert.equal(writePlaylist(parsed.lines, parsed), original);
  assert.equal(
    writePlaylist([parsed.lines[1]!], parsed),
    '﻿#EXTM3U\r\n#EXTINF:2,Two\r\n/two.flac\r\n#end\r\n',
  );
});

test('edits: remove repeats, reorder, describe', async () => {
  const fav = await draft('Fav');
  assert.equal(isChanged(fav), false);
  const cleaned = { ...fav, entries: removeRepeats(fav.entries) };
  assert.equal(describe(cleaned), '"Fav": 1 song removed');
  const swapped = { ...cleaned, entries: moveTo(cleaned.entries, new Set([1]), 0) };
  assert.deepEqual(swapped.entries.map((e) => e.path), ['A/two.flac', 'A/one.flac']);
  assert.deepEqual(moveTo(fav.entries, new Set([0]), 3).map((e) => e.path), ['A/two.flac', 'A/one.flac', 'A/one.flac']);
});

test('names the card cannot hold are refused', () => {
  for (const bad of ['', 'a/b', 'what?', '.hidden', 'dot.', 'CON', 'fav']) {
    assert.ok(nameProblem(bad, ['Fav']), bad);
  }
  assert.equal(nameProblem('Road trip (2)', ['Fav']), null);
});

test('saves edits and new playlists, backing up what it replaces', async () => {
  const fav = await draft('Fav');
  const added: Draft = {
    id: 'new:1', original: null, name: 'New one', deleted: false,
    entries: addSongs([], ['A/two.flac'], '/<microSD0>/'),
  };
  const where = await savePlaylists(folder, [toChange({ ...fav, entries: removeRepeats(fav.entries) }), toChange(added)], backup);

  assert.equal(where, backup);
  assert.equal(await text('Fav.m3u8'), '/<microSD0>/A/one.flac\n/<microSD0>/A/two.flac\n');
  assert.equal(await text('New one.m3u8'), '/<microSD0>/A/two.flac\n');
  assert.equal(await readFile(join(backup, 'Fav.m3u8'), 'utf8'), FAV);
  assert.deepEqual(await listing(), ['Calm.m3u8', 'Fav.m3u8', 'New one.m3u8']);
});

test('renames (including only letter case), swaps names and deletes', async () => {
  await savePlaylists(folder, [toChange({ ...(await draft('Fav')), name: 'FAV' })], backup);
  assert.deepEqual(await listing(), ['Calm.m3u8', 'FAV.m3u8']);
  assert.equal(await text('FAV.m3u8'), FAV);

  await savePlaylists(folder, [
    toChange({ ...(await draft('FAV')), name: 'Calm' }),
    toChange({ ...(await draft('Calm')), name: 'FAV' }),
  ], join(temp, 'backup2'));
  assert.equal(await text('Calm.m3u8'), FAV);
  assert.equal(await text('FAV.m3u8'), '/<microSD0>/A/two.flac\n');

  await savePlaylists(folder, [toChange({ ...(await draft('Calm')), deleted: true })], join(temp, 'backup3'));
  assert.deepEqual(await listing(), ['FAV.m3u8']);
  assert.equal(await readFile(join(temp, 'backup3', 'Calm.m3u8'), 'utf8'), FAV);
});

test('changes nothing if a playlist changed on the card meanwhile', async () => {
  const fav = await draft('Fav');
  const calm = await draft('Calm');
  await writeFile(join(folder, 'Fav.m3u8'), '/<microSD0>/A/two.flac\n');
  await assert.rejects(
    savePlaylists(folder, [toChange({ ...calm, entries: [] }), toChange({ ...fav, entries: [] })], backup),
    /changed on the card/,
  );
  assert.equal(await text('Calm.m3u8'), '/<microSD0>/A/two.flac\n');
  assert.deepEqual(await listing(), ['Calm.m3u8', 'Fav.m3u8']);
});

test('refuses to overwrite another playlist or write outside the folder', async () => {
  const calm = await draft('Calm');
  await assert.rejects(savePlaylists(folder, [toChange({ ...calm, name: 'fav' })], backup), /already a file/);
  await assert.rejects(savePlaylists(folder, [toChange({ ...calm, name: '../escape' })], backup), /cannot contain/);
  await assert.rejects(savePlaylists(folder, [{ file: '../x.m3u8', base: '', name: 'x', entries: [] }], backup), /no longer on the card/);
  assert.equal(await text('Fav.m3u8'), FAV);
});

test('saving is on for an ordinary card', async () => {
  assert.equal(await canSave(temp), true);
});

test('albums and artists group by album artist', () => {
  const song = (path: string, artist: string, albumArtist: string, album: string): Track => ({
    path, title: path, artist, albumArtist, album, trackNo: null, discNo: null, duration: null, readable: true, genres: [], year: null, composer: "", label: "", added: 0, size: 1, format: "FLAC", sampleRate: null, bitDepth: null, bitrate: null,
  });
  const library = [
    song('1', 'Band', 'Band', 'Indigo'),
    song('2', 'Guest', 'Band', 'Indigo'),
    song('3', 'Other', 'Other', 'Indigo'),
  ];
  assert.deepEqual(albumsOf(library).map((a) => [a.name, a.detail]), [['Indigo', 'Band'], ['Indigo', 'Other']]);
  assert.deepEqual(artistsOf(library).map((a) => [a.name, a.detail]), [['Band', '1 album'], ['Other', '1 album']]);
  assert.equal(library.filter((t) => isByArtist(t, 'Band')).length, 2);
});
