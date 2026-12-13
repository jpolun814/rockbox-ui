import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodePlaylist, exportText, matchEntries } from '../core/transfer.js';
import { albumsOf, genresOf, sortAlbums, yearsOf } from '../shared/browse.js';
import { Queue } from '../shared/queue.js';
import type { Track } from '../shared/types.js';

const track = (path: string, more: Partial<Track> = {}): Track => ({
  path, title: path, artist: 'A', album: 'One', albumArtist: 'A', trackNo: null, discNo: null, duration: 61.4,
  readable: true, gain: false, genres: [], year: null, composer: '', label: '', added: 0, modified: 0, size: 1, format: 'FLAC',
  sampleRate: null, bitDepth: null, bitrate: null, ...more,
});
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((p) => track(p)) as [Track, Track, Track, Track];
const names = (tracks: Track[]) => tracks.map((t) => t.path).join('');

test('plays through a list, back again, and round when repeating', () => {
  const queue = new Queue();
  queue.start([a, b, c], 1);
  assert.equal(names(queue.upcoming()), 'c');
  assert.equal(queue.previous(), true);
  assert.equal(queue.current, a);
  assert.equal(names(queue.upcoming()), 'bc');
  queue.next(false);
  queue.next(false);
  assert.equal(queue.next(false), false);
  assert.equal(queue.current, c);
  assert.equal(queue.next(true), true);
  assert.equal(queue.current, a);
  assert.equal(names(queue.upcoming()), 'bc');
});

test('songs queued by hand play first, and can be removed or skipped to', () => {
  const queue = new Queue();
  queue.start([a, b, c], 0);
  queue.add([d]);
  queue.playNext([c]);
  assert.equal(names(queue.upcoming()), 'cdbc');
  queue.remove(1);
  assert.equal(names(queue.upcoming()), 'cbc');
  queue.jump(1);
  assert.equal(queue.current, b);
  assert.equal(names(queue.upcoming()), 'c');
  queue.previous();
  assert.equal(queue.current, a);
});

test('shuffle mixes what is left, and turning it off restores the order', () => {
  const queue = new Queue(() => 0);
  queue.shuffle = true;
  queue.start([a, b, c, d], 1);
  assert.equal(queue.current, b);
  assert.equal([...names(queue.upcoming())].sort().join(''), 'acd');
  assert.notEqual(names(queue.upcoming()), 'acd');
  queue.setShuffle(false);
  assert.equal(names(queue.upcoming()), 'cd');
});

test('groups albums, years and genres', () => {
  const songs = [
    track('1', { album: 'Old', year: 1978, added: 5, genres: ['Rock'] }),
    track('2', { album: 'New', year: 2020, added: 1, genres: ['Pop', 'Rock'] }),
  ];
  const albums = albumsOf(songs);
  assert.deepEqual(sortAlbums(albums, 'year').map((g) => g.name), ['New', 'Old']);
  assert.deepEqual(sortAlbums(albums, 'added').map((g) => g.name), ['Old', 'New']);
  assert.deepEqual(yearsOf(songs).map((g) => [g.name, g.detail]), [['2020', '1 song'], ['1978', '1 song']]);
  assert.deepEqual(genresOf(songs).map((g) => [g.name, g.detail]), [['Pop', '1 song'], ['Rock', '2 songs']]);
});

test('exports a playlist and matches one brought in', () => {
  const songs = [track('Album/01 One.flac', { title: 'One' }), track('Album/02 Two.flac', { title: 'Two' })];
  const text = exportText(
    [{ raw: '/<microSD0>/Album/01 One.flac', path: 'Album/01 One.flac' }, { raw: '/gone.flac', path: null }],
    songs,
  );
  assert.equal(text, '#EXTM3U\n#EXTINF:61,A - One\n/Album/01 One.flac\n/gone.flac\n');
  assert.deepEqual(matchEntries('/album/01 one.FLAC\nC:\\Music\\Album\\02 Two.flac\n/nothing.flac\n', songs), [
    { raw: '/album/01 one.FLAC', path: 'Album/01 One.flac' },
    { raw: 'C:\\Music\\Album\\02 Two.flac', path: 'Album/02 Two.flac' },
    { raw: '/nothing.flac', path: null },
  ]);
  assert.equal(decodePlaylist(Buffer.from([0x63, 0xe9])), 'cé');
});
