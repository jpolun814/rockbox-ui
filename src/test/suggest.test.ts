import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SIZE, type Sound } from '../shared/smart.js';
import { suggest } from '../shared/suggest.js';
import type { Track } from '../shared/types.js';

const track = (path: string, tags: Partial<Track> = {}) =>
  ({ path, title: path, artist: path, albumArtist: '', album: '', genres: [], year: null, composer: '', label: '', ...tags }) as Track;
const sound = (x: number, y: number): Sound => {
  const vector = new Float32Array(SIZE);
  vector[0] = x;
  vector[1] = y;
  return { size: 1, stage: 1, vector };
};
const filler = Array.from({ length: 20 }, (_, i) => track(`other${i}`, { genres: ['Pop'], year: 2020 }));

test('suggests by what tags share with the playlist, and says why', () => {
  const tracks = [
    track('one', { artist: 'Ann', genres: ['Jazz'], year: 1960 }),
    track('two', { artist: 'Ann', genres: ['Jazz'], year: 1961 }),
    track('more', { artist: 'Ann feat. Bo' }),
    track('kin', { genres: ['Jazz'], year: 1962 }),
    track('again', { title: 'one (Live)', artist: 'Ann', genres: ['Jazz'] }),
    ...filler,
  ];
  const found = suggest(['one', 'two'], tracks, new Map(), 10);
  assert.deepEqual(found.map((s) => s.path), ['kin', 'more']);
  assert.deepEqual(found[0]!.reasons, [
    'Genre is Jazz, shared by 2 of the 2 songs here',
    'From 1962; 2 of the 2 songs are from 1960 to 1961',
  ]);
  assert.deepEqual(found[1]!.reasons, ['By Ann, who has 2 of the 2 songs here']);
  assert.deepEqual(suggest([], tracks, new Map(), 10), []);
});

test('suggests songs that sound distinctly like some in the playlist', () => {
  const tracks = [track('mine'), track('alike'), ...filler];
  const sounds = new Map([['mine', sound(1, 0)], ['alike', sound(1, 0)], ...filler.map((t) => [t.path, sound(0, 1)] as const)]);
  assert.deepEqual(suggest(['mine'], tracks, sounds, 10), [{ path: 'alike', reasons: ['Sounds like mine by mine'] }]);
});
