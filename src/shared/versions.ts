/** Telling when two files are versions of one song, so that a made-up list has it once. */
import type { Track } from './types.js';

/**
 * Words that mark a bracket, or what follows a dash, as naming a version rather than being
 * part of the title: "(Strings Version)" does, "(Pt. 2)" and "(All Along)" do not.
 */
const VERSION = /\b(version|strings|remaster(ed)?|live|acoustic|edit|mix|remix|mono|stereo|demo|instrumental|reprise|soundtrack|explicit|feat\.?|featuring|with|from)\b/i;

export function songKey(track: Pick<Track, 'title' | 'artist'>): string {
  const title = track.title
    .replace(/\s*[([][^()[\]]*[)\]]/g, (part) => (VERSION.test(part) ? '' : part))
    .replace(/\s+-\s+(.*)$/, (part, rest: string) => (VERSION.test(rest) ? '' : part));
  // Guests differ between versions; the first artist is whose song it is.
  const artist = track.artist.split(/\s+(?:feat\.?|featuring)\s+/i)[0]!;
  return `${artist}\n${title}`.normalize('NFC').toLowerCase().replace(/[’]/g, "'").trim();
}

/** The first of each song, so with the best first, the best version is the one kept. */
export function oneVersionEach<T>(list: readonly T[], track: (item: T) => Pick<Track, 'title' | 'artist'>): T[] {
  const seen = new Set<string>();
  return list.filter((item) => {
    const key = songKey(track(item));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
