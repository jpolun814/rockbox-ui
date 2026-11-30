/** The listening page: what was played most, and when. */
import {
  during, fromDatabase, fromLog, habits, leftAlone, newArtists, periods, rank, rising, topTallies, type Habits, type Play, type Ranked, type Tally,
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
const weekdayName = new Intl.DateTimeFormat(undefined, { weekday: 'long', timeZone: 'UTC' });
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

type View = 'overview' | 'songs' | 'artists' | 'albums' | 'genres';

interface Item {
  /** What goes in each column after the cover. */
  cells: string[];
  track: Track | null;
  /** A song plays on a double click; anything else opens on a single one. */
  open(): void;
}

export class Listening {
  private plays: Play[] = [];
  private period = ALL;
  private view: View = 'overview';
  private items: Item[] = [];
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
    for (const button of document.querySelectorAll<HTMLButtonElement>('.listen-tools [data-view], #listen-overview [data-all]')) {
      button.onclick = () => {
        this.view = (button.dataset.view ?? button.dataset.all) as View;
        byId('listen-body').scrollTop = 0;
        this.render();
      };
    }
    byId('listen-log-on').onclick = async () => {
      if (await this.host.turnOnLogging()) {
        this.restart = true;
        this.render();
      }
    };
    const item = (event: Event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('tr[data-index]');
      return row ? this.items[Number(row.dataset.index)] : undefined;
    };
    const rows = byId('listen-rows');
    rows.addEventListener('click', (event) => {
      if (this.view !== 'songs') item(event)?.open();
    });
    rows.addEventListener('dblclick', (event) => {
      if (this.view === 'songs') item(event)?.open();
    });
    rows.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      item(event)?.open();
    });
  }

  /** Reads the log again next time, for a card that has arrived or been rescanned. */
  forget(): void {
    this.from = '';
    this.restart = false;
  }

  async show(): Promise<void> {
    const root = this.host.library()?.root;
    if (!root || this.reading) return;
    let problem = '';
    if (this.from !== root) {
      this.reading = true;
      try {
        this.plays = await window.card.plays();
        this.from = root;
      } catch {
        this.plays = [];
        problem = 'The play log could not be read.';
      } finally {
        this.reading = false;
      }
    }
    this.render(problem);
  }

  private render(problem = ''): void {
    const library = this.host.library();
    // The log may arrive after the page has been left, whose heading is not ours to write.
    if (!library || byId('listening').hidden) return;
    const available = [ALL, ...periods(this.plays)];
    if (!available.includes(this.period)) this.period = ALL;
    const select = byId<HTMLSelectElement>('listen-period');
    select.replaceChildren(...available.map((period) => new Option(periodName(period), period)));
    select.value = this.period;
    select.hidden = available.length < 2;
    for (const button of document.querySelectorAll<HTMLButtonElement>('.listen-tools [data-view]')) {
      button.setAttribute('aria-selected', String(button.dataset.view === this.view));
    }

    const note = problem
      || (this.restart ? 'Restart the player to start logging plays.'
        : !library.logging ? 'To see months and years, turn on Logging on the player, under Settings, Playback Settings.'
        : !this.plays.length ? 'Months and years appear after you next listen on the player.'
        : '');
    byId('listen-note').hidden = !note;
    byId('listen-note-text').textContent = note;
    byId('listen-log-on').hidden = !!problem || library.logging || this.restart || !library.canSave;

    const byPath = new Map(library.tracks.map((t) => [t.path.normalize('NFC').toLowerCase(), t]));
    const find = (path: string) => byPath.get(path.replace(/^\/(<[^>]*>\/)?/, '').normalize('NFC').toLowerCase());
    const lines = this.period === ALL ? this.plays : during(this.plays, this.period);
    const tallies = this.period === ALL ? fromDatabase(library.tracks) : fromLog(lines, find);
    const songs = topTallies(tallies);
    const listened = tallies.reduce((sum, t) => sum + t.listened, 0);
    const total = tallies.reduce((sum, t) => sum + t.plays, 0);
    byId('summary').textContent = songs.length
      ? `${several(total, 'play')}, ${several(songs.length, 'song')}, ${length(listened)}`
      : '';

    byId('listen-empty').textContent = songs.length ? ''
      : library.hasDatabase ? 'Nothing has been played yet.'
      : 'The player has no database yet. On the player, choose Settings, General Settings, Database, Initialize Now.';
    const overview = this.view === 'overview';
    byId('listen-overview').hidden = !overview || !songs.length;
    byId('listen-body').querySelector('table')!.hidden = overview || !songs.length;

    const playlist = byId<HTMLButtonElement>('listen-playlist');
    const count = Math.min(50, songs.length);
    playlist.hidden = (this.view !== 'songs' && !overview) || !count;
    playlist.title = `A playlist of the ${count} most played`;
    playlist.onclick = () => this.host.newPlaylist(
      this.period === ALL ? 'Most played' : `Most played ${periodName(this.period)}`,
      songs.slice(0, count).map((s) => s.track.path));

    if (this.view !== 'overview') return this.table(this.view, songs);
    this.overview(songs);
    this.discoveries(library, find, tallies);
    const timed = this.period !== ALL && songs.length > 0;
    byId('listen-when').hidden = !timed;
    if (timed) this.habits(habits(lines));
  }

  /** What the top lists do not show: what has been left, and what is new. */
  private discoveries(library: Library, find: (path: string) => Track | undefined, tallies: Tally[]): void {
    const all = this.period === ALL;
    const playlist = (id: string, name: string, tracks: Track[]) => {
      byId(id).onclick = () => this.host.newPlaylist(name, tracks.map((t) => t.path));
    };
    const songLine = (list: Track[], detail: (t: Track) => string) => list.slice(0, 5).map((track, index) =>
      this.line(track, track.title, track.artist, detail(track), () => this.host.play(list.slice(0, 50), index)));

    const left = all ? leftAlone(library.tracks) : [];
    byId('listen-left').hidden = !left.length;
    byId('listen-left-songs').replaceChildren(...songLine(left, (t) => several(t.history!.plays, 'play')));
    playlist('listen-left-playlist', 'Worth another listen', left.slice(0, 50));

    const never = all ? library.tracks.filter((t) => t.history?.plays === 0) : [];
    never.sort((a, b) => b.added - a.added);
    byId('listen-never').hidden = !never.length;
    byId('listen-never-text').textContent = `${several(never.length, 'song')} on your player, newest first`;
    byId('listen-never-songs').replaceChildren(...songLine(never, () => ''));
    playlist('listen-never-playlist', 'Never played', never);

    const artistLine = (entry: Ranked, value: string) => this.line(entry.track, entry.name,
      several(entry.plays, 'play'), value, () => this.host.openGroup('artist', entry.track, entry.name));
    const since = all ? [] : fromLog(this.plays.filter((p) => new Date(p.at).toISOString() >= this.period), find);
    const fresh = all ? [] : newArtists(library.tracks, tallies, since).slice(0, 5);
    byId('listen-new').hidden = !fresh.length;
    byId('listen-new-artists').replaceChildren(...fresh.map((a) => artistLine(a, '')));

    // The month or year before this one, if the log has it.
    const before = all ? undefined
      : periods(this.plays).filter((p) => p.length === this.period.length && p < this.period).sort().at(-1);
    const up = before ? rising(tallies, fromLog(during(this.plays, before), find)).slice(0, 5) : [];
    byId('listen-rising').hidden = !up.length;
    byId('listen-rising-title').textContent = before ? `Up since ${periodName(before)}` : '';
    byId('listen-rising-artists').replaceChildren(...up.map((a) => artistLine(a, `${a.more} more`)));
  }

  /** A cover, two lines of words and a figure, as one button. */
  private line(track: Track, name: string, detail: string, value: string, open: () => void): HTMLLIElement {
    const button = element('button');
    button.type = 'button';
    button.title = `${name}\n${detail}`;
    button.onclick = open;
    const art = element('img', '', 'cover');
    art.alt = '';
    art.loading = 'lazy';
    showArt(art, track.path);
    const words = element('span', '', 'words');
    words.append(element('span', name), element('small', detail));
    button.append(art, words, element('small', value, 'value'));
    const item = element('li');
    item.append(button);
    return item;
  }

  /** The most played, led by what they look like. */
  private overview(songs: Tally[]): void {
    const albums = rank(songs, (t) => (t.album ? [{ key: `${t.albumArtist}\n${t.album}`, name: t.album }] : []));
    const artists = rank(songs, (t) => (t.artist ? [{ key: t.artist, name: t.artist }] : []));
    const cover = (track: Track, large = false) => {
      const art = element('img', '', 'cover');
      art.alt = '';
      art.loading = 'lazy';
      showArt(art, track.path, large);
      return art;
    };
    const button = (title: string, open: () => void) => {
      const made = element('button');
      made.type = 'button';
      made.title = title;
      made.onclick = open;
      return made;
    };
    byId('listen-albums').replaceChildren(...albums.slice(0, 9).map((album) => {
      const plays = several(album.plays, 'play');
      const tile = button(`${album.name}\n${album.track.albumArtist}\n${plays}`,
        () => this.host.openGroup('album', album.track, album.name));
      tile.append(cover(album.track, true), element('span', album.name), element('small', album.track.albumArtist), element('small', plays));
      return tile;
    }));
    const queue = songs.slice(0, 200).map((s) => s.track);
    byId('listen-songs').replaceChildren(...songs.slice(0, 8).map((song, index) =>
      this.line(song.track, song.track.title, song.track.artist, several(song.plays, 'play'), () => this.host.play(queue, index))));
    byId('listen-artists').replaceChildren(...artists.slice(0, 8).map((artist) =>
      this.line(artist.track, artist.name, several(artist.plays, 'play'), length(artist.listened),
        () => this.host.openGroup('artist', artist.track, artist.name))));
  }

  private table(view: Exclude<View, 'overview'>, songs: Tally[]): void {
    const grouped = (kind: 'artist' | 'album' | 'genre', cells: (e: Ranked) => string[]): Item[] =>
      rank(songs, (t) =>
        kind === 'genre' ? t.genres.map((g) => ({ key: g, name: g }))
        : kind === 'artist' ? (t.artist ? [{ key: t.artist, name: t.artist }] : [])
        : t.album ? [{ key: `${t.albumArtist}\n${t.album}`, name: t.album }] : [])
        .map((entry) => ({
          cells: [...cells(entry), number.format(entry.plays), length(entry.listened)],
          track: kind === 'genre' ? null : entry.track,
          open: () => this.host.openGroup(kind, entry.track, entry.name),
        }));
    const heads: Record<typeof view, [string, string][]> = {
      songs: [['title', 'Title'], ['artist', 'Artist'], ['album', 'Album']],
      artists: [['title', 'Artist']],
      albums: [['title', 'Album'], ['artist', 'Album artist']],
      genres: [['title', 'Genre']],
    };
    this.items = (view === 'songs'
      ? songs.map((tally, index): Item => ({
        cells: [tally.track.title, tally.track.artist, tally.track.album, number.format(tally.plays), length(tally.listened)],
        track: tally.track,
        open: () => this.host.play(songs.slice(0, 200).map((s) => s.track), index),
      }))
      : view === 'artists' ? grouped('artist', (e) => [e.name])
      : view === 'albums' ? grouped('album', (e) => [e.name, e.track.albumArtist])
      : grouped('genre', (e) => [e.name])
    ).slice(0, 200);

    const columns: [string, string][] = [...heads[view], ['plays', 'Plays'], ['listened', 'Time listened']];
    const covers = view !== 'genres';
    byId('listen-cols').replaceChildren(...[...(covers ? ['art'] : []), ...columns.map(([id]) => id)]
      .map((id) => element('col', '', id)));
    byId('listen-head').replaceChildren(
      ...(covers ? [element('th', '', 'art')] : []),
      ...columns.map(([id, label]) => element('th', label, id)));
    byId('listen-rows').replaceChildren(...this.items.map((item, index) => {
      const row = element('tr');
      row.dataset.index = String(index);
      row.tabIndex = 0;
      if (covers) {
        const cell = element('td', '', 'art');
        const art = element('img', '', 'cover');
        art.alt = '';
        art.loading = 'lazy';
        showArt(art, item.track?.path ?? null);
        cell.append(art);
        row.append(cell);
      }
      row.append(...item.cells.map((text, i) => {
        const cell = element('td', text, columns[i]![0]);
        cell.title = text;
        return cell;
      }));
      return row;
    }));
  }

  /** When the listening happened. */
  private habits(found: Habits): void {
    // 5 January 2026 is a Monday.
    const day = (i: number) => weekday.format(Date.UTC(2026, 0, 5 + i));
    const clockHour = (i: number) => hour.format(Date.UTC(2026, 0, 1, i));
    const monthLabel = (i: number) => monthName.format(Date.UTC(2026, i, 1));
    const peak = (values: number[]) => values.indexOf(Math.max(...values));
    byId('listen-months').hidden = this.period.length !== 4;
    if (this.period.length === 4) {
      this.chart('listen-months', `Most plays in ${monthName.format(Date.UTC(2026, peak(found.months), 1))}`, found.months, monthLabel, monthLabel);
    }
    this.chart('listen-weekdays', `You listen most on ${weekdayName.format(Date.UTC(2026, 0, 5 + peak(found.weekdays)))}s`, found.weekdays, day, day);
    this.chart('listen-hours', `Busiest around ${clockHour(peak(found.hours))}`, found.hours, clockHour, (i) => (i % 6 === 0 ? clockHour(i) : ''));
    byId('listen-facts').textContent = [
      found.streak > 1 && `Longest run: ${found.streak} days in a row.`,
      found.biggest && `Biggest day: ${date.format(Date.parse(`${found.biggest.day}T00:00:00Z`))}, ${length(found.biggest.listened)}.`,
      `Skipped early: ${several(found.skips, 'time')}.`,
    ].filter(Boolean).join(' ');
  }

  /** One series of columns, so one colour and no legend; each says its value on hover. */
  private chart(id: string, title: string, values: number[], name: (i: number) => string, label: (i: number) => string): void {
    const most = Math.max(1, ...values);
    const plot = element('div', '', 'plot');
    plot.setAttribute('role', 'img');
    plot.setAttribute('aria-label', `${title}: ${values.map((v, i) => `${name(i)} ${v}`).join(', ')}`);
    plot.append(...values.map((value, i) => {
      const column = element('div', '', 'column');
      column.title = `${name(i)}: ${several(value, 'play')}`;
      const track = element('div', '', 'track');
      const bar = element('i');
      bar.style.height = `${(value / most) * 100}%`;
      track.append(bar);
      column.append(track, element('small', label(i)));
      return column;
    }));
    byId(id).replaceChildren(element('h2', title), element('small', `Up to ${several(Math.max(0, ...values), 'play')}`), plot);
  }
}
