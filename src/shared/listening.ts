/**
 * What was listened to, worked out from Rockbox's playback log (every play, with when)
 * or from its database (totals for each song, without when).
 */
import type { Track } from './types.js';

/** One line of the log. */
export interface Play {
  /**
   * When it ended, in milliseconds. The player writes its own clock's reading as though
   * it were UTC, so read it with the getUTC… methods to get the time the player showed.
   */
  at: number;
  /** How far into the song it got, in milliseconds. */
  played: number;
  length: number;
  /** As the player names it, e.g. "/<microSD0>/Album/01 Song.flac". */
  path: string;
}

const LINE = /^(\d{1,12}):(\d{1,10}):(\d{1,10}):(\/.*)$/;

export function parseLog(text: string): Play[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const found = line.match(LINE);
    return found ? [{ at: Number(found[1]) * 1000, played: Number(found[2]), length: Number(found[3]), path: found[4]! }] : [];
  });
}

/** The player's own rule: fifteen seconds counts, and so does reaching the end. */
export const counts = (play: Play): boolean => play.played >= 15_000 || (play.length > 0 && play.played >= play.length * 0.9);

/** "2026" and "2026-11". */
export const yearOf = (at: number): string => new Date(at).toISOString().slice(0, 4);
export const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);

export const during = (plays: readonly Play[], period: string): Play[] =>
  plays.filter((p) => new Date(p.at).toISOString().startsWith(period));

/** The years and months that have plays, newest first. */
export function periods(plays: readonly Play[]): string[] {
  const found = new Set(plays.filter(counts).flatMap((p) => [yearOf(p.at), monthOf(p.at)]));
  // Each year comes before its months.
  return [...found].sort((a, b) =>
    b.slice(0, 4).localeCompare(a.slice(0, 4)) || (a.length === 4 ? -1 : b.length === 4 ? 1 : b.localeCompare(a)));
}

/** A song's totals over some stretch of time. */
export interface Tally {
  track: Track;
  plays: number;
  /** Milliseconds. */
  listened: number;
}

export interface Ranked {
  name: string;
  plays: number;
  listened: number;
  /** A song of it, for its cover and to go to. */
  track: Track;
}

/** Most played first; time listened settles ties. */
const order = (a: { plays: number; listened: number }, b: { plays: number; listened: number }) =>
  b.plays - a.plays || b.listened - a.listened;

/** Totals by whatever `names` calls each song; a song with several names counts for each. */
export function rank(tallies: readonly Tally[], names: (track: Track) => { key: string; name: string }[]): Ranked[] {
  const found = new Map<string, Ranked>();
  for (const { track, plays, listened } of tallies) {
    for (const { key, name } of names(track)) {
      const entry = found.get(key) ?? { name, plays: 0, listened: 0, track };
      entry.plays += plays;
      entry.listened += listened;
      found.set(key, entry);
    }
  }
  return [...found.values()].sort((a, b) => order(a, b) || a.name.localeCompare(b.name));
}

export const topTallies = (tallies: readonly Tally[]): Tally[] =>
  tallies.filter((t) => t.plays > 0).sort((a, b) => order(a, b) || a.track.title.localeCompare(b.track.title));

/** All-time totals from the database. */
export const fromDatabase = (tracks: readonly Track[]): Tally[] =>
  tracks.flatMap((track) =>
    track.history?.plays ? [{ track, plays: track.history.plays, listened: track.history.listened }] : []);

/** Totals from log lines. `find` gives the song on the card for a logged path, if it is still there. */
export function fromLog(plays: readonly Play[], find: (path: string) => Track | undefined): Tally[] {
  const found = new Map<Track, Tally>();
  for (const play of plays) {
    const track = find(play.path);
    if (!track) continue;
    const tally = found.get(track) ?? { track, plays: 0, listened: 0 };
    if (counts(play)) tally.plays++;
    tally.listened += play.played;
    found.set(track, tally);
  }
  return [...found.values()];
}

export interface Habits {
  /** Plays in each hour of the day, from midnight. */
  hours: number[];
  /** Plays on each day of the week, from Monday. */
  weekdays: number[];
  /** Plays in each month, from January. */
  months: number[];
  /** The most days in a row with something played. */
  streak: number;
  /** The day with the most time listened: "2026-11-30". */
  biggest: { day: string; listened: number } | null;
  skips: number;
}

export function habits(plays: readonly Play[]): Habits {
  const hours = new Array<number>(24).fill(0);
  const weekdays = new Array<number>(7).fill(0);
  const months = new Array<number>(12).fill(0);
  const days = new Map<string, number>();
  const played = new Set<number>();
  let skips = 0;
  for (const play of plays) {
    const when = new Date(play.at);
    const day = when.toISOString().slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + play.played);
    if (!counts(play)) {
      skips++;
      continue;
    }
    hours[when.getUTCHours()]!++;
    weekdays[(when.getUTCDay() + 6) % 7]!++;
    months[when.getUTCMonth()]!++;
    played.add(Math.floor(play.at / 86_400_000));
  }
  let streak = 0;
  let run = 0;
  let last = -2;
  for (const day of [...played].sort((a, b) => a - b)) {
    run = day === last + 1 ? run + 1 : 1;
    streak = Math.max(streak, run);
    last = day;
  }
  const top = [...days].sort((a, b) => b[1] - a[1])[0];
  return { hours, weekdays, months, streak, biggest: top ? { day: top[0], listened: top[1] } : null, skips };
}

/** Often played once, and not lately: longest ago first. */
export function leftAlone(tracks: readonly Track[], least = 5): Track[] {
  return tracks
    .filter((t) => (t.history?.plays ?? 0) >= least && (t.history?.playsSince ?? 0) >= 200)
    .sort((a, b) => b.history!.playsSince! - a.history!.playsSince! || b.history!.plays - a.history!.plays);
}

/**
 * Artists first heard in a stretch of time: the database counts no more plays of theirs
 * than the log holds from its start (`since`) onwards. `period` and `since` are tallies
 * of that stretch, and of it and everything after.
 */
export function newArtists(tracks: readonly Track[], period: readonly Tally[], since: readonly Tally[], least = 3): Ranked[] {
  const by = (t: Track) => (t.artist ? [{ key: t.artist, name: t.artist }] : []);
  const total = new Map(rank(fromDatabase(tracks), by).map((a) => [a.name, a.plays]));
  const later = new Map(rank(since, by).map((a) => [a.name, a.plays]));
  return rank(period, by).filter((a) => a.plays >= least && (total.get(a.name) ?? 0) <= (later.get(a.name) ?? 0));
}

/** Artists played more than in the stretch before, biggest rise first. */
export function rising(now: readonly Tally[], before: readonly Tally[]): (Ranked & { more: number })[] {
  const by = (t: Track) => (t.artist ? [{ key: t.artist, name: t.artist }] : []);
  const earlier = new Map(rank(before, by).map((a) => [a.name, a.plays]));
  return rank(now, by)
    .map((a) => ({ ...a, more: a.plays - (earlier.get(a.name) ?? 0) }))
    .filter((a) => earlier.has(a.name) && a.more > 0)
    .sort((a, b) => b.more - a.more || a.name.localeCompare(b.name));
}
