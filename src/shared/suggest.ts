/**
 * Songs that would suit a playlist, each with why: what its tags share with the songs
 * there, and, where songs have been heard, which of them it sounds like.
 */
import type { Sound } from './smart.js';
import type { Track } from './types.js';
import { oneVersionEach, songKey } from './versions.js';

export interface Suggestion {
  path: string;
  /** The strongest first; never empty. */
  reasons: string[];
}

/** How many of a long playlist's songs are compared by sound, spread through it. */
const COMPARED = 200;
const PER_ARTIST = 3;
/** Less than this is too thin a thread to suggest a song by. */
const ENOUGH = 0.15;
const YEARS = 3;

interface Reason {
  points: number;
  text: string;
}

/** Guests differ between songs; the first artist is whose song it is. */
const artistOf = (t: Track) => t.artist.split(/\s+(?:feat\.?|featuring)\s+/i)[0]!.trim();

/** What a tag can be shared by, how much sharing it says, and how that is put. */
const TAGS: { of: (t: Track) => string[]; weight: number; say: (value: string, n: string) => string }[] = [
  { of: (t) => [artistOf(t)], weight: 1.2, say: (v, n) => `By ${v}, who has ${n} here` },
  { of: (t) => (t.album ? [`${t.album}\n${t.albumArtist}`] : []), weight: 0.5, say: (v, n) => `From the album ${v.split('\n')[0]}, which has ${n} here` },
  { of: (t) => t.genres, weight: 0.8, say: (v, n) => `Genre is ${v}, shared by ${n} here` },
  { of: (t) => (t.composer && t.composer !== t.artist ? [t.composer] : []), weight: 0.6, say: (v, n) => `Written by ${v}, as are ${n} here` },
  { of: (t) => (t.label ? [t.label] : []), weight: 0.3, say: (v, n) => `Released on ${v}, as are ${n} here` },
];

/** How many songs have each value, counting a value once per song. Case is ignored. */
function count(tracks: readonly Track[], of: (t: Track) => string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const track of tracks) {
    for (const value of new Set(of(track).map((v) => v.toLowerCase()))) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

const dot = (a: Float32Array, b: Float32Array) => {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i]! * b[i]!;
  return total;
};

/**
 * Each candidate that sounds distinctly like some of the playlist. A song is judged by the
 * three songs there it is closest to, so that a mixed playlist is not averaged into mush.
 */
function bySound(
  playlist: readonly Track[], candidates: readonly Track[], sounds: ReadonlyMap<string, Sound>,
): Map<string, Reason> {
  const found = new Map<string, Reason>();
  let mine = playlist.filter((t) => sounds.has(t.path));
  if (mine.length > COMPARED) mine = Array.from({ length: COMPARED }, (_, i) => mine[Math.floor((i * mine.length) / COMPARED)]!);
  if (!mine.length) return found;
  const scored = candidates.flatMap((track) => {
    const sound = sounds.get(track.path);
    if (!sound) return [];
    const near = mine.map((t) => ({ t, score: dot(sound.vector, sounds.get(t.path)!.vector) }))
      .sort((a, b) => b.score - a.score).slice(0, 3);
    return [{ track, near, score: near.reduce((s, n) => s + n.score, 0) / near.length }];
  });
  // Any two songs score fairly high, so what counts is standing out from the other candidates.
  const mean = scored.reduce((s, c) => s + c.score, 0) / (scored.length || 1);
  const spread = Math.sqrt(scored.reduce((s, c) => s + (c.score - mean) ** 2, 0) / (scored.length || 1));
  for (const { track, near, score } of scored) {
    const above = spread ? (score - mean) / spread : 0;
    if (above < 1) continue;
    const named = near.slice(0, 2).map(({ t }) => `${t.title} by ${t.artist}`);
    found.set(track.path, { points: 0.5 * Math.min(above, 3), text: `Sounds like ${named.join(' and ')}` });
  }
  return found;
}

export function suggest(
  paths: readonly string[], tracks: readonly Track[], sounds: ReadonlyMap<string, Sound>, most: number,
): Suggestion[] {
  const held = new Set(paths);
  const playlist = tracks.filter((t) => held.has(t.path));
  if (!playlist.length) return [];
  const versions = new Set(playlist.map(songKey));
  const candidates = tracks.filter((t) => !held.has(t.path) && !versions.has(songKey(t)));

  // One song in common is chance, unless the playlist is that one song.
  const least = Math.min(2, playlist.length);
  const n = (shared: number) => `${shared} of the ${playlist.length} ${playlist.length === 1 ? 'song' : 'songs'}`;
  const tags = TAGS.map((tag) => ({ ...tag, mine: count(playlist, tag.of), all: count(tracks, tag.of) }));
  const years = (list: readonly Track[], year: number) =>
    list.flatMap((t) => (t.year && Math.abs(t.year - year) <= YEARS ? [t.year] : []));
  const nearYear = new Map<number, [number[], number]>();
  const heard = bySound(playlist, candidates, sounds);

  const scored = candidates.flatMap((track) => {
    const reasons: Reason[] = [];
    const sound = heard.get(track.path);
    if (sound) reasons.push(sound);
    for (const { of, weight, say, mine, all } of tags) {
      let best: Reason | null = null;
      for (const value of of(track)) {
        const shared = mine.get(value.toLowerCase()) ?? 0;
        if (shared < least) continue;
        // Only what the playlist has more of than the whole card does says anything about it.
        const points = weight * (shared / playlist.length - all.get(value.toLowerCase())! / tracks.length);
        if (points > 0 && points > (best?.points ?? 0)) best = { points, text: say(value, n(shared)) };
      }
      if (best) reasons.push(best);
    }
    if (track.year) {
      let counted = nearYear.get(track.year);
      if (!counted) nearYear.set(track.year, (counted = [years(playlist, track.year), years(tracks, track.year).length]));
      const [near, everywhere] = counted;
      const points = 0.4 * (near.length / playlist.length - everywhere / tracks.length);
      if (near.length >= least && points > 0) {
        const [first, last] = [Math.min(...near), Math.max(...near)];
        const when = first === last ? `${first}` : `${first} to ${last}`;
        reasons.push({ points, text: `From ${track.year}; ${n(near.length)} are from ${when}` });
      }
    }
    const score = reasons.reduce((s, r) => s + r.points, 0);
    if (score < ENOUGH) return [];
    return [{ track, score, reasons: reasons.sort((a, b) => b.points - a.points).map((r) => r.text) }];
  }).sort((a, b) => b.score - a.score || a.track.path.localeCompare(b.track.path));

  const byArtist = new Map<string, number>();
  return oneVersionEach(scored, (s) => s.track).filter(({ track }) => {
    const artist = artistOf(track).toLowerCase();
    byArtist.set(artist, (byArtist.get(artist) ?? 0) + 1);
    return byArtist.get(artist)! <= PER_ARTIST;
  }).slice(0, most).map(({ track, reasons }) => ({ path: track.path, reasons }));
}
