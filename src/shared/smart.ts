/**
 * Playlists from a description. Each song is held as numbers for how it sounds; a
 * description becomes numbers of the same kind, and the closest songs are picked.
 */
import type { Track } from './types.js';
import { oneVersionEach } from './versions.js';

export const SIZE = 512;
/** Stage 1 hears the middle of a song; stage 2 adds the other fifths. */
export const PLACES = { 1: [0.5], 2: [0.1, 0.3, 0.7, 0.9] } as const;

export interface Sound {
  /** The file's size when heard, so a replaced file is heard again. */
  size: number;
  stage: 1 | 2;
  vector: Float32Array;
}

export function unit(vector: ArrayLike<number>): Float32Array {
  const length = Math.hypot(...Array.from(vector)) || 1;
  return Float32Array.from(vector, (x) => x / length);
}

export function sum(vectors: readonly ArrayLike<number>[]): Float32Array {
  const total = new Float32Array(vectors[0]!.length);
  for (const vector of vectors) for (let i = 0; i < total.length; i++) total[i]! += vector[i]!;
  return total;
}

/**
 * The next song to listen to: every song once before any song again, the most played
 * first. `skip` holds songs that could not be read.
 */
export function nextToHear(
  tracks: readonly Track[], sounds: ReadonlyMap<string, Sound>, skip: ReadonlySet<string>,
): { track: Track; stage: 1 | 2 } | null {
  let best: { track: Track; stage: 1 | 2 } | null = null;
  const plays = (t: Track) => t.history?.plays ?? 0;
  for (const track of tracks) {
    if (skip.has(track.path)) continue;
    const sound = sounds.get(track.path);
    const stage = !sound || sound.size !== track.size ? 1 : sound.stage === 1 ? 2 : null;
    if (!stage) continue;
    if (!best || stage < best.stage || (stage === best.stage && plays(track) > plays(best.track))) best = { track, stage };
  }
  return best;
}

export interface Progress {
  total: number;
  /** Heard at least once. */
  once: number;
  /** Heard all the way through stage 2. */
  twice: number;
}

export function progress(tracks: readonly Track[], sounds: ReadonlyMap<string, Sound>): Progress {
  let once = 0;
  let twice = 0;
  for (const track of tracks) {
    const sound = sounds.get(track.path);
    if (!sound || sound.size !== track.size) continue;
    once++;
    if (sound.stage === 2) twice++;
  }
  return { total: tracks.length, once, twice };
}

/** The model does poorly with a bare word, so a description is put to it as a kind of music. */
export const asMusic = (text: string): string => (/\b(music|songs?)\b/i.test(text) ? text : `${text} music`);

/** Descriptions that say next to nothing, to find the songs that score well for anything. */
export const ANYTHING = ['music', 'a song', 'a recording', 'a person singing', 'instrumental music', 'loud music', 'quiet music', 'sound'];

/** What to compare songs with: the description, less half of what any description would score. */
export function lookFor(description: Float32Array, anything: readonly Float32Array[]): Float32Array {
  const usual = sum(anything);
  return description.map((x, i) => x - (0.5 * usual[i]!) / anything.length);
}

/** The songs that sound most like the description, one version of each. */
export function closest(
  description: Float32Array, tracks: readonly Track[], sounds: ReadonlyMap<string, Sound>, count: number,
): Track[] {
  const scored = tracks.flatMap((track) => {
    const sound = sounds.get(track.path);
    if (!sound) return [];
    let score = 0;
    for (let i = 0; i < description.length; i++) score += description[i]! * sound.vector[i]!;
    return [{ track, score }];
  }).sort((a, b) => b.score - a.score);
  return oneVersionEach(scored, (s) => s.track).slice(0, count).map((s) => s.track);
}
