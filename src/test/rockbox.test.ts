import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { findDuplicates } from '../core/duplicates.js';
import { readLibrary } from '../core/library.js';
import { playlistFolder } from '../core/rockbox.js';

let root = '';
const config = (text: string) => writeFile(join(root, '.rockbox', 'config.cfg'), text);
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'rockbox-ui-settings-'));
  for (const folder of ['.rockbox', 'Music', 'My Lists']) await mkdir(join(root, folder));
  await writeFile(join(root, 'Music', 'a.ogg'), 'same bytes');
  await writeFile(join(root, 'Music', 'b.ogg'), 'same bytes');
  await writeFile(join(root, 'Music', 'c.m4a'), 'same bytes');
  await writeFile(join(root, 'Music', 'notes.txt'), 'not music');
  await writeFile(join(root, 'My Lists', 'Road.m3u8'), '/Music/a.ogg\n');
});
after(() => rm(root, { recursive: true, force: true }));

test('follows the playlist folder set on the player', async () => {
  assert.equal(await playlistFolder(root), 'Playlists');
  for (const [value, expected] of [
    ['/My Lists/', 'My Lists'],
    ['/<microSD0>/Music/Lists', 'Music/Lists'],
    ['/', 'Playlists'],
    ['/../elsewhere', 'Playlists'],
  ]) {
    await config(`volume: -20\r\nplaylist catalog directory: ${value}\r\n`);
    assert.equal(await playlistFolder(root), expected, value);
  }
  await config('playlist catalog directory: /My Lists\n');
  const library = await readLibrary(root);
  assert.equal(library.playlistFolder, 'My Lists');
  assert.deepEqual(library.playlists.map((p) => [p.name, p.entries[0]?.path]), [['Road', 'Music/a.ogg']]);
});

test('lists other audio formats and finds their identical copies', async () => {
  const { tracks } = await readLibrary(root);
  assert.deepEqual(tracks.map((t) => t.path).sort(), ['Music/a.ogg', 'Music/b.ogg', 'Music/c.m4a']);
  const scan = await findDuplicates(root, tracks.map((t) => t.path));
  assert.deepEqual(scan.groups.map((g) => g.map((c) => c.path).sort()), [['Music/a.ogg', 'Music/b.ogg']]);
});
