import type { CardApi, CardState, Library, Playlist, Track } from '../shared/types.js';
import { Player } from './player.js';

declare global {
  interface Window { card: CardApi }
}

/** One line of the table: a song, or a playlist line whose file is missing. */
interface Row {
  number: number | null;
  track: Track | null;
  fallback: string;
  /** A second or later copy of a song already in the playlist. */
  repeat: boolean;
  /** The song is in the playlist more than once, counting its first copy. */
  repeated: boolean;
}

type SortKey = 'number' | 'title' | 'artist' | 'album' | 'duration';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const rowsElement = byId('rows');
const search = byId<HTMLInputElement>('search');
const player = new Player(() => markPlaying());

let library: Library | null = null;
let tracks = new Map<string, Track>();
/** File name of the open playlist, or null for the whole library. */
let view: string | null = null;
let repeatsOnly = false;
let sort: { key: SortKey; direction: 1 | -1 } | null = null;
let shown: Row[] = [];

const clock = (seconds: number | null) =>
  seconds === null ? '' : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const openPlaylist = (): Playlist | undefined => library?.playlists.find((p) => p.fileName === view);

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const albumOrder = (a: Track, b: Track) =>
  compare(a.artist, b.artist) || compare(a.album, b.album) ||
  (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 0) - (b.trackNo ?? 0) || compare(a.title, b.title);

function viewRows(): Row[] {
  if (!library) return [];
  const playlist = openPlaylist();
  if (!playlist) {
    return [...library.tracks].sort((a, b) => compare(a.title, b.title) || albumOrder(a, b)).map((track) => ({
      number: track.trackNo, track, fallback: track.path, repeat: false, repeated: false,
    }));
  }
  const copies = new Map<string, number>();
  for (const entry of playlist.entries) {
    const key = entry.path ?? entry.raw;
    copies.set(key, (copies.get(key) ?? 0) + 1);
  }
  const seen = new Set<string>();
  return playlist.entries.map((entry, index) => {
    const key = entry.path ?? entry.raw;
    const repeat = seen.has(key);
    seen.add(key);
    return { number: index + 1, track: entry.path ? tracks.get(entry.path)! : null, fallback: entry.raw, repeat, repeated: copies.get(key)! > 1 };
  });
}

function sortRows(rows: Row[]): Row[] {
  if (!sort) return rows;
  const { key, direction } = sort;
  return [...rows].sort((a, b) => {
    if (key === 'number') return direction * ((a.number ?? 0) - (b.number ?? 0));
    if (key === 'duration') return direction * ((a.track?.duration ?? 0) - (b.track?.duration ?? 0));
    return direction * (compare(a.track?.[key] ?? '', b.track?.[key] ?? '') ||
      (a.track && b.track ? albumOrder(a.track, b.track) : 0));
  });
}

function cell(text: string, className = ''): HTMLTableCellElement {
  const td = document.createElement('td');
  td.textContent = text;
  td.title = text;
  td.className = className;
  return td;
}

function renderRows(): void {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  let rows = viewRows();
  // Sorted by title so that the copies of a song sit next to each other.
  if (repeatsOnly) {
    rows = rows.filter((r) => r.repeated).sort((a, b) =>
      compare(a.track?.title ?? a.fallback, b.track?.title ?? b.fallback) ||
      compare(a.track?.path ?? a.fallback, b.track?.path ?? b.fallback) || a.number! - b.number!);
  }
  shown = sortRows(rows).filter((row) => {
    const text = row.track ? `${row.track.title} ${row.track.artist} ${row.track.album}` : row.fallback;
    return words.every((word) => text.toLowerCase().includes(word));
  });
  rowsElement.replaceChildren(...shown.map((row, index) => {
    const tr = document.createElement('tr');
    tr.dataset.index = String(index);
    const title = cell(row.track?.title ?? row.fallback);
    for (const note of [row.repeat && 'repeat', !row.track && 'missing']) {
      if (!note) continue;
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = note;
      title.prepend(badge);
    }
    tr.classList.toggle('missing', !row.track);
    tr.append(
      cell(row.number === null ? '' : String(row.number), 'num'),
      title,
      cell(row.track?.artist ?? ''),
      cell(row.track?.album ?? ''),
      cell(clock(row.track?.duration ?? null), 'time'),
    );
    return tr;
  }));
  markPlaying();
}

function markPlaying(): void {
  const path = player.current?.path;
  for (const tr of rowsElement.children as HTMLCollectionOf<HTMLElement>) {
    tr.classList.toggle('playing', shown[Number(tr.dataset.index)]?.track?.path === path);
  }
}

function renderHeader(): void {
  const playlist = openPlaylist();
  byId('heading').textContent = playlist ? playlist.name : 'Library';
  const rows = viewRows();
  const repeats = rows.filter((r) => r.repeat).length;
  if (!repeats) repeatsOnly = false;
  const filter = byId('repeats');
  filter.hidden = !repeats;
  filter.setAttribute('aria-pressed', String(repeatsOnly));
  if (!library) {
    byId('summary').textContent = '';
    return;
  }
  const parts = [`${rows.length} ${rows.length === 1 ? 'song' : 'songs'}`];
  const missing = rows.filter((r) => !r.track).length;
  if (repeats) parts.push(`${repeats} repeated`);
  if (missing) parts.push(`${missing} missing`);
  if (!playlist) {
    const unreadable = library.tracks.filter((t) => !t.readable).length;
    if (unreadable) parts.push(`${unreadable} with unreadable tags`);
    parts[0] += ` on ${library.root}`;
  }
  byId('summary').textContent = parts.join(', ');
}

function renderSidebar(): void {
  byId('nav-library').classList.toggle('active', view === null);
  byId('playlists').replaceChildren(...(library?.playlists ?? []).map((playlist) => {
    const button = document.createElement('button');
    button.className = 'nav';
    button.classList.toggle('active', playlist.fileName === view);
    const name = document.createElement('span');
    name.textContent = playlist.name;
    const count = document.createElement('small');
    count.textContent = String(playlist.entries.length);
    button.append(name, count);
    button.addEventListener('click', () => open(playlist.fileName));
    return button;
  }));
}

function render(): void {
  renderSidebar();
  renderHeader();
  renderRows();
}

function open(next: string | null): void {
  view = next;
  sort = null;
  repeatsOnly = false;
  search.value = '';
  byId('scroller').scrollTop = 0;
  render();
}

function showState(state: CardState): void {
  const message = byId('message');
  byId('scroller').hidden = state.kind !== 'ready';
  if (state.kind === 'ready') {
    library = state.library;
    tracks = new Map(library.tracks.map((t) => [t.path, t]));
    if (view && !openPlaylist()) view = null;
    message.textContent = '';
  } else {
    library = null;
    tracks = new Map();
    player.stop();
    message.textContent =
      state.kind === 'loading' ? `Reading ${state.root} … ${state.done} of ${state.total || '?'} songs`
      : state.kind === 'error' ? state.message
      : 'No player found. Plug it in and choose USB mass storage, or use "Choose folder…".';
  }
  render();
}

byId('nav-library').addEventListener('click', () => open(null));
byId('rescan').addEventListener('click', () => void window.card.rescan());
byId('choose').addEventListener('click', () => void window.card.chooseFolder());
search.addEventListener('input', renderRows);
byId('repeats').addEventListener('click', () => {
  repeatsOnly = !repeatsOnly;
  sort = null;
  byId('scroller').scrollTop = 0;
  render();
});

for (const th of document.querySelectorAll<HTMLElement>('th[data-sort]')) {
  th.addEventListener('click', () => {
    const key = th.dataset.sort as SortKey;
    sort = { key, direction: sort?.key === key && sort.direction === 1 ? -1 : 1 };
    renderRows();
  });
}

rowsElement.addEventListener('click', (event) => {
  const tr = (event.target as HTMLElement).closest('tr');
  rowsElement.querySelector('.chosen')?.classList.remove('chosen');
  tr?.classList.add('chosen');
});

// Playing from a row queues everything on screen, in the order shown.
rowsElement.addEventListener('dblclick', (event) => {
  const tr = (event.target as HTMLElement).closest('tr');
  const row = tr && shown[Number(tr.dataset.index)];
  if (!row?.track) return;
  const playable = shown.filter((r) => r.track);
  player.play(playable.map((r) => r.track!), playable.indexOf(row));
});

window.card.onState(showState);
showState(await window.card.getState());
