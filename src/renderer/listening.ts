/** The listening page: what was played most, and when. */
import {
  during, fromDatabase, fromLog, habits, periods, rank, topTallies, type Habits, type Play, type Tally,
} from '../shared/listening.js';
import type { Library, Track } from '../shared/types.js';
import { showArt } from './player.js';

interface Host {
  library(): Library | null;
  play(list: Track[], at: number): void;
  show(track: Track): void;
  openGroup(kind: 'artist' | 'album' | 'genre', track: Track, name: string): void;
  newPlaylist(name: string, paths: string[]): void;
  turnOnLogging(): Promise<boolean>;
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const number = new Intl.NumberFormat();
const month = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const date = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const monthName = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
const hour = new Intl.DateTimeFormat(undefined, { hour: 'numeric', timeZone: 'UTC' });

const ALL = 'all';
const periodName = (period: string) =>
  period === ALL ? 'All time' : period.length === 4 ? period : month.format(new Date(`${period}-01T00:00:00Z`));

const several = (n: number, word: string) => `${number.format(n)} ${n === 1 ? word : `${word}s`}`;

function length(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return several(minutes, 'minute');
  return minutes < 600 ? `${Math.floor(minutes / 60)} hr ${minutes % 60} min` : several(Math.round(minutes / 60), 'hour');
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.textContent = text;
  made.className = className;
  return made;
}

interface Item {
  name: string;
  detail: string;
  plays: number;
  track: Track | null;
  open(): void;
}

export class Listening {
  private plays: Play[] = [];
  private period = ALL;
  /** The card the log was read from. */
  private from = '';
  private reading = false;
  /** Logging was turned on just now, and the player has yet to restart. */
  private restart = false;

  constructor(private host: Host) {
    byId<HTMLSelectElement>('listen-period').onchange = (event) => {
      this.period = (event.target as HTMLSelectElement).value;
      this.render();
    };
    byId('listen-log-on').onclick = async () => {
      if (await this.host.turnOnLogging()) {
        this.restart = true;
        this.render();
      }
    };
  }

  /** Reads the log again next time, for a card that has arrived or been rescanned. */
  forget(): void {
    this.from = '';
    this.restart = false;
  }

  async show(): Promise<void> {
    const root = this.host.library()?.root;
    if (!root || this.reading) return;
    if (this.from !== root) {
      this.reading = true;
      try {
        this.plays = await window.card.plays();
        this.from = root;
        byId('listen-problem').textContent = '';
      } catch {
        this.plays = [];
        byId('listen-problem').textContent = 'The play log could not be read.';
      } finally {
        this.reading = false;
      }
    }
    this.render();
  }

  private render(): void {
    const library = this.host.library();
    if (!library) return;
    const available = [ALL, ...periods(this.plays)];
    if (!available.includes(this.period)) this.period = ALL;
    const select = byId<HTMLSelectElement>('listen-period');
    select.replaceChildren(...available.map((period) => new Option(periodName(period), period)));
    select.value = this.period;

    const byPath = new Map(library.tracks.map((t) => [t.path.normalize('NFC').toLowerCase(), t]));
    const find = (path: string) => byPath.get(path.replace(/^\/(<[^>]*>\/)?/, '').normalize('NFC').toLowerCase());
    const lines = this.period === ALL ? this.plays : during(this.plays, this.period);
    const tallies = this.period === ALL ? fromDatabase(library.tracks) : fromLog(lines, find);
    const songs = topTallies(tallies);

    byId('listen-log-note').textContent =
      this.restart ? 'Restart the player to start logging plays.'
      : !library.logging ? 'For months, years and time of day, the player needs to log plays. On the player, choose Settings, Playback Settings, and turn on Logging.'
      : !this.plays.length ? 'Logging is on. Months, years and time of day appear after you listen on the player and connect it again.'
      : this.period === ALL ? 'All time comes from the player\'s database. Pick a month or year to see when you listened.'
      : `From the log, which starts ${date.format(this.plays[0]!.at)}.`;
    byId('listen-log-on').hidden = library.logging || this.restart || !library.canSave;

    const listened = tallies.reduce((sum, t) => sum + t.listened, 0);
    const total = tallies.reduce((sum, t) => sum + t.plays, 0);
    byId('listen-body').hidden = !songs.length;
    byId('listen-empty').textContent = songs.length ? ''
      : library.hasDatabase ? 'Nothing has been played yet.'
      : 'The player has no database yet. On the player, choose Settings, General Settings, Database, Initialize Now.';
    if (!songs.length) return;

    const artists = rank(tallies.filter((t) => t.plays), (t) => (t.artist ? [{ key: t.artist, name: t.artist }] : []));
    const albums = rank(tallies.filter((t) => t.plays), (t) =>
      (t.album ? [{ key: `${t.albumArtist}\n${t.album}`, name: t.album }] : []));
    const genres = rank(tallies.filter((t) => t.plays), (t) => t.genres.map((g) => ({ key: g, name: g })));

    const when = this.period === ALL ? 'All told' : this.period.length === 4 ? `In ${this.period}` : `In ${periodName(this.period)}`;
    byId('listen-headline').textContent = `${when}, you listened for ${length(listened)}.${
      artists[0] ? ` Your top artist was ${artists[0].name}.` : ''}`;
    byId('listen-tiles').replaceChildren(...[
      ['Plays', number.format(total)],
      ['Songs', number.format(songs.length)],
      ['Artists', number.format(artists.length)],
      ['Albums', number.format(albums.length)],
    ].map(([label, value]) => {
      const tile = element('div');
      tile.append(element('small', label), element('strong', value));
      return tile;
    }));

    this.list('listen-songs', songs.slice(0, 10).map((tally: Tally, index) => ({
      name: tally.track.title, detail: tally.track.artist, plays: tally.plays, track: tally.track,
      open: () => this.host.play(songs.map((s) => s.track).slice(0, 50), index),
    })));
    const grouped = (kind: 'artist' | 'album' | 'genre', found: typeof artists): Item[] =>
      found.slice(0, 10).map((entry) => ({
        name: entry.name,
        detail: kind === 'album' ? entry.track.albumArtist : length(entry.listened),
        plays: entry.plays,
        track: kind === 'genre' ? null : entry.track,
        open: () => this.host.openGroup(kind, entry.track, entry.name),
      }));
    this.list('listen-artists', grouped('artist', artists));
    this.list('listen-albums', grouped('album', albums));
    this.list('listen-genres', grouped('genre', genres));

    const top = byId<HTMLButtonElement>('listen-playlist');
    const count = Math.min(50, songs.length);
    top.textContent = `Make a playlist of the top ${count}`;
    top.onclick = () => this.host.newPlaylist(
      this.period === ALL ? 'Most played' : `Most played ${periodName(this.period)}`,
      songs.slice(0, count).map((s) => s.track.path));

    this.habits(this.period === ALL ? null : habits(lines));
  }

  /** A ranking, each line with a bar against the first. */
  private list(id: string, items: Item[]): void {
    byId(id).hidden = !items.length;
    const most = items[0]?.plays ?? 1;
    byId(id).querySelector('ol')!.replaceChildren(...items.map((item) => {
      const line = element('li');
      const button = element('button');
      button.type = 'button';
      button.title = `${item.name}\n${item.detail}\n${several(item.plays, 'play')}`;
      if (item.track) {
        const art = element('img', '', 'cover');
        art.alt = '';
        art.loading = 'lazy';
        showArt(art, item.track.path);
        button.append(art);
      }
      const words = element('span', '', 'words');
      const bar = element('i');
      bar.style.width = `${(item.plays / most) * 100}%`;
      words.append(element('span', item.name), element('small', item.detail), bar);
      button.append(words, element('b', number.format(item.plays)));
      button.onclick = item.open;
      line.append(button);
      return line;
    }));
  }

  /** When the listening happened. Only the log knows. */
  private habits(found: Habits | null): void {
    byId('listen-when').hidden = !found;
    if (!found) return;
    // 5 January 2026 is a Monday.
    const day = (i: number) => weekday.format(Date.UTC(2026, 0, 5 + i));
    const clockHour = (i: number) => hour.format(Date.UTC(2026, 0, 1, i));
    const monthLabel = (i: number) => monthName.format(Date.UTC(2026, i, 1));
    this.chart('listen-hours', 'Time of day', found.hours, clockHour, (i) => (i % 6 === 0 ? clockHour(i) : ''));
    this.chart('listen-weekdays', 'Day of the week', found.weekdays, day, day);
    byId('listen-months').hidden = this.period.length !== 4;
    if (this.period.length === 4) this.chart('listen-months', 'Month', found.months, monthLabel, monthLabel);

    byId('listen-facts').replaceChildren(...[
      found.streak > 1 && `Longest run: ${found.streak} days in a row.`,
      found.biggest && `Biggest day: ${date.format(Date.parse(`${found.biggest.day}T00:00:00Z`))}, ${length(found.biggest.listened)}.`,
      `Skipped early: ${several(found.skips, 'time')}.`,
    ].filter((fact): fact is string => !!fact).map((fact) => element('li', fact)));
  }

  /** One series of columns, so one colour and no legend; each says its value on hover. */
  private chart(id: string, title: string, values: number[], name: (i: number) => string, label: (i: number) => string): void {
    const most = Math.max(1, ...values);
    const plot = element('div', '', 'plot');
    plot.setAttribute('role', 'img');
    plot.setAttribute('aria-label', `Plays by ${title.toLowerCase()}: ${
      values.map((v, i) => `${name(i)} ${v}`).join(', ')}`);
    plot.append(...values.map((value, i) => {
      const column = element('div', '', 'column');
      column.title = `${name(i)}: ${several(value, 'play')}`;
      const track = element('div', '', 'track');
      // Only the tallest is numbered; the rest are on hover.
      if (value === most && value > 0) track.append(element('b', number.format(value)));
      const bar = element('i');
      bar.style.height = `${(value / most) * 100}%`;
      track.append(bar);
      column.append(track, element('small', label(i)));
      return column;
    }));
    byId(id).replaceChildren(element('h3', title), plot);
  }
}
