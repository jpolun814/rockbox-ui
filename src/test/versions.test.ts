import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oneVersionEach, songKey } from '../shared/versions.js';

const key = (title: string, artist = 'A') => songKey({ title, artist });

test('versions of a song are one song', () => {
  assert.equal(key('Tornado Warnings (Strings Version)'), key('Tornado Warnings'));
  assert.equal(key('Zanzibar (Album Version)'), key('zanzibar'));
  assert.equal(key('Mrs. Robinson - Remastered 2011'), key('Mrs. Robinson'));
  assert.equal(key('Get Lucky (feat. Pharrell Williams)', 'Daft Punk feat. Pharrell Williams'), key('Get Lucky', 'Daft Punk'));
  assert.equal(key('2 Minutes ’Til New Years'), key("2 Minutes 'Til New Years"));
});

test('different songs stay apart', () => {
  assert.notEqual(key('Interlude (Pt. 1)'), key('Interlude (Pt. 2)'));
  assert.notEqual(key('(I Wanted) Summer With You'), key('Summer With You'));
  assert.notEqual(key('Up - Down'), key('Up'));
  assert.notEqual(key('White Christmas', 'A'), key('White Christmas', 'B'));
});

test('keeps the first of each', () => {
  const list = [{ title: 'Song (Live)', artist: 'A' }, { title: 'Other', artist: 'A' }, { title: 'Song', artist: 'A' }];
  assert.deepEqual(oneVersionEach(list, (t) => t).map((t) => t.title), ['Song (Live)', 'Other']);
});
