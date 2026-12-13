import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ejectCommand } from '../core/eject.js';
import { candidates, repairs, replaceAt } from '../shared/repair.js';
import type { PlaylistEntry, Track } from '../shared/types.js';

const track = (path: string, title = ''): Track => ({
  path, title, artist: '', album: '', albumArtist: '', trackNo: null, discNo: null, duration: 1, readable: true, gain: false,
  genres: [], year: null, composer: '', label: '', added: 0, modified: 0, size: 1, format: 'FLAC', sampleRate: null, bitDepth: null, bitrate: null,
});
const tracks = [
  track('New/Album A/01 Intro.flac', 'Intro'),
  track('Album B/01 Intro.flac', 'Intro'),
  track('Album C/07 Open Road.mp3', 'Open Road'),
  track('Loose/Sunrise.flac', 'Sunrise'),
];
const paths = (line: string) => candidates(line, tracks).map((t) => t.path);
const missing = (raw: string): PlaylistEntry => ({ raw, path: null, comments: ['#EXTINF:1'] });

test('finds moved, converted and renamed songs, preferring the same folder name', () => {
  assert.deepEqual(paths('/<microSD0>/Old/Album A/01 Intro.flac'), ['New/Album A/01 Intro.flac']);
  assert.deepEqual(paths('/<microSD0>/Elsewhere/01 Intro.flac').length, 2);
  assert.deepEqual(paths('..\\Album C\\07 open road.flac'), ['Album C/07 Open Road.mp3']);
  assert.deepEqual(paths('/Loose/03 - Sunrise.flac'), ['Loose/Sunrise.flac']);
  assert.deepEqual(paths('/Nothing/Like This.flac'), []);
});

test('repairs only the entries with one possible song, and keeps their comments', () => {
  const entries = [
    missing('/Old/Album C/07 Open Road.mp3'),
    missing('/Elsewhere/01 Intro.flac'),
    { raw: '/Loose/Sunrise.flac', path: 'Loose/Sunrise.flac', comments: [] },
  ];
  const found = repairs(entries, tracks);
  assert.deepEqual([...found].map(([position, t]) => [position, t.path]), [[0, 'Album C/07 Open Road.mp3']]);
  const fixed = replaceAt(entries, new Map([[0, found.get(0)!.path]]), '/<microSD0>/');
  assert.deepEqual(fixed[0], {
    raw: '/<microSD0>/Album C/07 Open Road.mp3', path: 'Album C/07 Open Road.mp3', comments: ['#EXTINF:1'],
  });
  assert.equal(fixed[1], entries[1]);
});

test('offers to eject drives, never the system drive or an ordinary folder', () => {
  const windows = (root: string) => ejectCommand(root, 'win32', { SystemDrive: 'C:' });
  assert.match(windows('D:\\')!.args.at(-1)!, /ParseName\('D:'\)\.InvokeVerb\('Eject'\)/);
  for (const root of ['C:\\', 'D:\\Music', 'C:\\Users\\x\\card', "D:'; calc; '"]) assert.equal(windows(root), null, root);
  assert.deepEqual(ejectCommand('/Volumes/PLAYER', 'darwin')?.args, ['eject', '/Volumes/PLAYER']);
  assert.equal(ejectCommand('/Users/x/card', 'darwin'), null);
  assert.equal(ejectCommand('/run/media/x/PLAYER', 'linux')?.file, 'gio');
  assert.equal(ejectCommand('/home/x/card', 'linux'), null);
});
