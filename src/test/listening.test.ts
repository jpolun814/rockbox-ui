import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readPlays } from '../core/playlog.js';
import { counts, during, fromLog, habits, leftAlone, newArtists, parseLog, periods, rank, rising, topTallies } from '../shared/listening.js';
import type { Track } from '../shared/types.js';

/** Seconds since 1970 for a time on the player's clock. */
const at = (time: string) => Date.parse(`${time}Z`) / 1000;
const line = (time: string, played: number, path: string, length = 200_000) => `${at(time)}:${played}:${length}:/<microSD0>/${path}`;

const LOG = [
  '# Started Ver. 4.0',
  line('2025-12-31T23:30:00', 200_000, 'a.flac'),
  line('2026-11-01T08:00:00', 200_000, 'a.flac'),
  line('2026-11-02T08:10:00', 5_000, 'b.flac'),
  line('2026-11-02T21:00:00', 60_000, 'b: the sequel.flac'),
  line('2026-11-03T21:00:00', 9_500, 'short.flac', 10_000),
  'nonsense',
  '',
].join('\n');

const track = (path: string, artist: string) => ({ path, title: path, artist }) as Track;
const TRACKS = new Map([track('a.flac', 'One'), track('b.flac', 'Two'), track('b: the sequel.flac', 'Two')]
  .map((t) => [`/<microSD0>/${t.path}`, t]));

test('reads the log, keeping colons in names', () => {
  const plays = parseLog(LOG);
  assert.equal(plays.length, 5);
  assert.equal(plays[3]!.path, '/<microSD0>/b: the sequel.flac');
  assert.deepEqual(plays.map(counts), [true, true, false, true, true]);
});

test('splits by month and year, on the player\'s own clock', () => {
  const plays = parseLog(LOG);
  assert.deepEqual(periods(plays), ['2026', '2026-11', '2025', '2025-12']);
  assert.equal(during(plays, '2026-11').length, 4);
  assert.equal(during(plays, '2025').length, 1);
});

test('totals songs and artists, and notices habits', () => {
  const november = during(parseLog(LOG), '2026-11');
  const tallies = fromLog(november, (path) => TRACKS.get(path));
  // The skip adds its seconds but no play; the song that is gone from the card is left out.
  assert.deepEqual(topTallies(tallies).map((t) => [t.track.path, t.plays, t.listened]),
    [['a.flac', 1, 200_000], ['b: the sequel.flac', 1, 60_000]]);
  const artists = rank(tallies, (t) => [{ key: t.artist, name: t.artist }]);
  assert.deepEqual(artists.map((a) => [a.name, a.plays, a.listened]), [['One', 1, 200_000], ['Two', 1, 65_000]]);
  const found = habits(november);
  assert.equal(found.skips, 1);
  assert.equal(found.streak, 3);
  assert.equal(found.hours[8], 1);
  assert.equal(found.hours[21], 2);
  // 1 November 2026 is a Sunday.
  assert.equal(found.weekdays[6], 1);
  assert.deepEqual(found.biggest, { day: '2026-11-01', listened: 200_000 });
});

test('keeps what it has seen after the card drops it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rockbox-ui-log-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.rockbox'));
  const archive = join(root, 'computer', 'log.txt');
  assert.deepEqual(await readPlays(root, archive), []);
  await writeFile(join(root, '.rockbox', 'playback.log'), `${line('2026-10-01T08:00:00', 200_000, 'a.flac')}
`);
  // Asked twice at once, as when the card arrives with the page open.
  const both = await Promise.all([readPlays(root, archive), readPlays(root, archive)]);
  assert.deepEqual(both.map((p) => p.length), [1, 1]);
  await rm(archive);
  const old = join(root, '.rockbox', 'playback_0001.log');
  await writeFile(old, `${line('2026-11-01T08:00:00', 200_000, 'a.flac')}\n`);
  await writeFile(join(root, '.rockbox', 'playback.log'), `${line('2026-11-02T08:00:00', 200_000, 'a.flac')}\n`);
  assert.equal((await readPlays(root, archive)).length, 2);
  await rm(old);
  assert.equal((await readPlays(root, archive)).length, 2);
  assert.equal((await readFile(archive, 'utf8')).trim().split('\n').length, 2);
});

test('finds favourites left alone, new artists and rising ones', () => {
  const song = (path: string, artist: string, plays: number, playsSince: number | null) =>
    ({ path, title: path, artist, history: { plays, listened: 0, rating: 0, playsSince } }) as Track;
  const old = song('old', 'Old', 9, 900);
  const recent = song('recent', 'Recent', 9, 3);
  const fresh = song('fresh', 'Fresh', 4, 5);
  assert.deepEqual(leftAlone([recent, old, fresh]).map((t) => t.path), ['old']);
  const tally = (track: Track, plays: number) => ({ track, plays, listened: plays });
  const month = [tally(old, 3), tally(recent, 6), tally(fresh, 4)];
  // All four plays the database knows of "Fresh" are in the log; the others were heard before.
  assert.deepEqual(newArtists([old, recent, fresh], month, month).map((a) => a.name), ['Fresh']);
  assert.deepEqual(rising(month, [tally(old, 5), tally(recent, 1)]).map((a) => [a.name, a.more]), [['Recent', 5]]);
});
