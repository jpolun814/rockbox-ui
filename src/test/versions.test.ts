import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oneVersionEach, songKey } from '../shared/versions.js';

const key = (title: string, artist = 'A') => songKey({ title, artist });

test('versions of a song are one song', () => {
  assert.equal(key('Paper Boats (Strings Version)'), key('Paper Boats'));
  assert.equal(key('Lanterns (Album Version)'), key('lanterns'));
  assert.equal(key('Dr. Marigold - Remastered 2011'), key('Dr. Marigold'));
  assert.equal(key('Night Train (feat. Guest)', 'The Band feat. Guest'), key('Night Train', 'The Band'));
  assert.equal(key('Five ’Til Noon'), key("Five 'Til Noon"));
});

test('different songs stay apart', () => {
  assert.notEqual(key('Interlude (Pt. 1)'), key('Interlude (Pt. 2)'));
  assert.notEqual(key('(All Along) The River'), key('The River'));
  assert.notEqual(key('Up - Down'), key('Up'));
  assert.notEqual(key('Home', 'A'), key('Home', 'B'));
});

test('keeps the first of each', () => {
  const list = [{ title: 'Song (Live)', artist: 'A' }, { title: 'Other', artist: 'A' }, { title: 'Song', artist: 'A' }];
  assert.deepEqual(oneVersionEach(list, (t) => t).map((t) => t.title), ['Song (Live)', 'Other']);
});
