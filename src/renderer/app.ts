import {
  albumKey, albumsOf, artistsOf, belongs, genresOf, sortAlbums, yearsOf,
  type AlbumOrder, type Group, type GroupKind,
} from '../shared/browse.js';
import {
  addSongs, alreadyIn, describe, draftOf, isChanged, linePrefix, moveTo, nameProblem,
  removeAt, removeRepeats, repeatPositions, toChange, type Draft,
} from '../shared/edit.js';
import { candidates, repairs, replaceAt } from '../shared/repair.js';
import type { CardApi, CardState, Library, SongEdit, Track, UpdateState } from '../shared/types.js';
import { askName, choose } from './ask.js';
import { Backup } from './backup.js';
import { Covers } from './covers.js';
import { COLUMNS, stars, title as titleColumn, type Column } from './columns.js';
import { Designer } from './designer.js';
import { Duplicates } from './duplicates.js';
import { drawIcons, icon } from './icons.js';
import { Listening } from './listening.js';
import { showInfo } from './info.js';
import { showMenu, showMenuUnder, type MenuItem } from './menu.js';
import { Player, setArtVersion, showArt } from './player.js';
import { Smart } from './smart.js';
import { Suggestions } from './suggestions.js';
import { Volume } from './volume.js';
import { prefs, remember } from './prefs.js';

declare global {
  interface Window { card: CardApi }
}

/** One line of the table: a song, or a playlist line whose file is missing. */
interface Row {
  /** Identifies the line for selection: the position in a playlist, or the song's path. */
  key: string;
  track: Track | null;
  fallback: string;
  /** A second or later copy of a song already in the playlist. */
  repeat: boolean;
  /** The song is in the playlist more than once, counting its first copy. */
  repeated: boolean;
}

type Section = 'songs' | 'recent' | 'albums' | 'artists' | 'genres' | 'years' | 'duplicates' | 'themes' | 'listening' | 'backup' | 'smart' | 'covers' | 'volume';

type Page =
  | { name: Section }
  /** One album, artist, genre or year. */
  | { name: 'group'; kind: GroupKind; key: string; label: string }
  | { name: 'playlist'; id: string };

const SECTIONS: Record<Section, string> = {
  songs: 'Songs', recent: 'Recently added', albums: 'Albums', artists: 'Artists',
  genres: 'Genres', years: 'Years', duplicates: 'Duplicates', covers: 'Covers', volume: 'Volume', themes: 'Themes',
  listening: 'Stats', backup: 'Backup', smart: 'Smart playlist',
};
const GRIDS: Partial<Record<Section, GroupKind>> = { albums: 'album', artists: 'artist', genres: 'genre', years: 'year' };
const SONGS = 'application/x-rockbox-songs';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const rowsElement = byId('rows');
const scroller = byId('scroller');
const search = byId<HTMLInputElement>('search');

drawIcons();
const player = new Player(() => markPlaying());

let library: Library | null = null;
let tracks = new Map<string, Track>();
let page: Page = { name: prefs.page in SECTIONS && prefs.page !== 'duplicates' && prefs.page !== 'covers' ? (prefs.page as Section) : 'songs' };
/** Pages to go back to, with where each was scrolled. */
let trail: { page: Page; scroll: number }[] = [];
let repeatsOnly = false;
/** Songs page only: just the songs that no playlist holds. */
let looseOnly = false;
let sort: { column: Column; direction: 1 | -1 } | null = null;
let shown: Row[] = [];
let selected = new Set<string>();
/** Where a shift-click selection starts, and where the arrow keys are, as positions on screen. */
let anchor = 0;
let cursor = 0;

// Edits live here until saved. Each change replaces the map, so undo is a stack of maps.
let drafts: ReadonlyMap<string, Draft> = new Map();
let history: ReadonlyMap<string, Draft>[] = [];
/** The card the edits belong to; unplugging and replugging it keeps them. */
let draftRoot = '';
let newCount = 0;
let notice = '';
/** A button beside the notice, such as to add the repeats that were skipped. */
let offer: { label: string; run: () => void } | null = null;
/** While the last removal or edit can be undone, what to say once it has been. */
let cardUndo: string | null = null;
/** How many playlist steps there were then: any made since are undone first. */
let cardStep = 0;
/** The page the last edit was made from, to return to if undoing it empties this one. */
let editedFrom: Page | null = null;
let saving = false;
let removing = false;
/** The notice about play counts has been closed. */
let quietHistory = false;
/** Recording was turned on just now, and the player has yet to restart. */
let restartNeeded = false;

const number = new Intl.NumberFormat();
const several = (n: number, word: string) => `${number.format(n)} ${n === 1 ? word : `${word}s`}`;
const songs = (n: number) => several(n, 'song');

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const albumOrder = (a: Track, b: Track) =>
  compare(a.albumArtist, b.albumArtist) || compare(a.album, b.album) ||
  (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 0) - (b.trackNo ?? 0) || compare(a.title, b.title);

function totalTime(list: readonly Track[]): string {
  const minutes = Math.round(list.reduce((sum, t) => sum + (t.duration ?? 0), 0) / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hr ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days ${hours % 24} hr`;
}

/** Every playlist as it would be after saving, deleted ones left out. */
function playlists(): Draft[] {
  const saved = (library?.playlists ?? []).map((p) => drafts.get(p.fileName) ?? draftOf(p));
  const added = [...drafts.values()].filter((d) => !d.original);
  return [...saved, ...added].filter((d) => !d.deleted).sort((a, b) => compare(a.name, b.name));
}

function openPlaylist(): Draft | undefined {
  const current = page;
  return current.name === 'playlist' ? playlists().find((d) => d.id === current.id) : undefined;
}

const changes = () => [...drafts.values()].filter(isChanged);
const writable = (draft: Draft) => !draft.original?.readOnly;

function edit(draft: Draft): void {
  const next = new Map(drafts);
  next.set(draft.id, draft);
  history.push(drafts);
  drafts = next;
  selected = new Set();
  notice = '';
  offer = null;
  cardUndo = null;
  render();
}

function undo(): void {
  if (cardUndo !== null && history.length <= cardStep) return void undoOnCard();
  const previous = history.pop();
  if (!previous) return;
  drafts = previous;
  selected = new Set();
  notice = '';
  offer = null;
  render();
}

async function undoOnCard(): Promise<void> {
  const done = cardUndo;
  if (done === null || !library) return;
  cardUndo = null;
  tell('Undoing…');
  player.stop();
  const result = await window.card.undo();
  if (result.kind === 'failed') {
    cardUndo = done;
    return tell(`Not undone: ${result.message}`);
  }
  refreshAfterCard();
  coverCheck.forget();
  tell(result.changed.length ? `${done} Left as they are, having changed since: ${result.changed.join(', ')}.` : done);
  if (page.name === 'group' && !songsOf(page.kind, page.key).length) {
    page = editedFrom?.name === 'group' && songsOf(editedFrom.kind, editedFrom.key).length
      ? editedFrom : { name: `${page.kind}s` as Section };
  }
  render();
  if (onDuplicates()) void duplicates.check(() => window.card.findDuplicates());
  if (onCovers()) void coverCheck.check();
}

/** Drops what was worked out from the songs as they were. */
function refreshAfterCard(): void {
  duplicates.forget();
  listening.forget();
  // With nothing unsaved, old steps would only bring back names the card no longer has.
  if (!changes().length) forgetEdits();
}

async function saveEdit(edit: SongEdit): Promise<string | null> {
  if (!library) return 'The card is not connected.';
  if (edit.name !== undefined && changes().length) return 'Save or discard your playlist changes before renaming.';
  // Let go of a file that is about to be written.
  if (edit.name !== undefined || (player.current && edit.paths.includes(player.current.path))) player.stop();
  // Where the first song is in the list, which stays put even when it is renamed.
  const at = library.tracks.findIndex((t) => t.path === edit.paths[0]);
  editedFrom = page;
  const result = await window.card.editSongs(edit);
  refreshAfterCard();
  const done = result.kind === 'saved' ? result.backup !== null : !!result.undoable;
  if (done) {
    cardUndo = `Changes to ${songs(edit.paths.length)} undone.`;
    cardStep = history.length;
  }
  if (result.kind === 'failed') {
    // Some may have been changed before the failure, and can still be put back.
    tell(`Not all saved: ${result.message}`);
    return result.message;
  }
  const retagged = Object.keys({ ...edit.tags, ...edit.other }).length > 0 && library?.hasDatabase;
  notice = !retagged ? 'Saved.'
    : library?.autoUpdate ? "Saved. The player's database picks up new tags when it next starts."
    : "Saved. To see new tags in the player's database, choose Update Now there.";
  offer = null;
  const current = page;
  const moved = library?.tracks[at];
  // An album or artist that was renamed is followed to its new name.
  if (current.name === 'group' && moved && !songsOf(current.kind, current.key).length) {
    const label = current.kind === 'album' ? moved.album : current.kind === 'artist' ? moved.albumArtist : '';
    const key = current.kind === 'album' ? albumKey(moved) : label;
    page = label ? { name: 'group', kind: current.kind, key, label } : { name: `${current.kind}s` as Section };
  }
  render();
  if (edit.cover !== undefined) void coverCheck.recheck(edit.paths);
  return null;
}

const openInfo = (list: readonly Track[]): void =>
  showInfo(list, saveEdit, (paths) => window.card.readTags(paths));

function forgetEdits(): void {
  drafts = new Map();
  history = [];
  selected = new Set();
}

const gridKind = (): GroupKind | undefined => (page.name in GRIDS ? GRIDS[page.name as Section] : undefined);
const onDuplicates = () => page.name === 'duplicates';
const onThemes = () => page.name === 'themes';
const onListening = () => page.name === 'listening';
const onBackup = () => page.name === 'backup';
/** Pages that are neither a list of songs nor a grid of groups. */
const onSmart = () => page.name === 'smart';
const onCovers = () => page.name === 'covers';
const onVolume = () => page.name === 'volume';
const ownPage = () => onDuplicates() || onThemes() || onListening() || onBackup() || onSmart() || onCovers() || onVolume();
const smart = new Smart({
  library: () => library,
  play: (list, index) => player.play(list, index),
  newPlaylist: (name, paths) => madePlaylist(name, paths),
});
const backup = new Backup({ library: () => library });
const suggestions = new Suggestions({
  play: (list, index) => player.play(list, index),
  add: (id, path) => {
    const section = byId('suggestions');
    const before = section.getBoundingClientRect().top;
    void addToPlaylist(id, [path]).then(() => {
      // The new line goes in above; keep the suggestions where the pointer is.
      scroller.scrollTop += section.getBoundingClientRect().top - before;
    });
  },
});

const listening = new Listening({
  library: () => library,
  play: (list, at) => player.play(list, at),
  show: (track) => reveal(track),
  openGroup: (kind, track, name) => {
    const key = kind === 'album' ? albumKey(track) : name;
    open({ name: 'group', kind, key, label: name });
  },
  newPlaylist: (name, paths) => madePlaylist(name, paths),
  turnOnLogging: async () => {
    const result = await window.card.turnOnLogging();
    if (result.kind === 'failed') tell(`Not turned on: ${result.message}`);
    return result.kind === 'saved';
  },
});

const designer = new Designer({
  library: () => library,
  // What the preview shows as playing.
  sample: () => player.current ?? library?.tracks.find((t) => t.genres.length) ?? library?.tracks[0],
});

const duplicates = new Duplicates({
  library: () => library,
  play: (track) => player.play([track], 0),
  changed: () => {
    if (!onDuplicates()) return;
    renderHeader();
    duplicates.render();
  },
  blocked: () => (changes().length ? 'Save or discard your playlist changes first.' : null),
  remove: async (choices) => {
    // Let go of any file that is about to be deleted.
    player.stop();
    // A second press while the first is at work does nothing.
    if (removing) return;
    removing = true;
    const before = library?.tracks.length ?? 0;
    const result = await window.card.removeDuplicates(choices);
    removing = false;
    if (result.kind === 'cancelled') return;
    history = [];
    offer = null;
    // Counted from what is left, so that a removal that stopped halfway can be undone too.
    const removed = library ? before - library.tracks.length : 0;
    cardUndo = removed ? `Put back ${several(removed, 'song')}.` : null;
    cardStep = 0;
    notice = result.kind === 'failed' ? `Not removed: ${result.message}`
      : `Removed ${number.format(removed)} extra ${removed === 1 ? 'copy' : 'copies'}.`;
    duplicates.forget();
    render();
    void duplicates.check(() => window.card.findDuplicates());
  },
});

/** Offers to take back a change made to many songs. */
function offerUndo(changed: number, label: string): void {
  if (changed) {
    cardUndo = label;
    cardStep = history.length;
  }
  offer = null;
}

/** Stops offering to undo the last change, as a new one is about to take its place. */
function dropUndo(): void {
  cardUndo = null;
  renderPending();
}

const coverCheck = new Covers({
  library: () => library,
  changed: () => {
    if (onCovers()) renderHeader();
  },
  edit: (list) => openInfo(list),
  fix: async (paths) => {
    // Let go of a file that is about to be written.
    if (player.current && paths.includes(player.current.path)) player.stop();
    dropUndo();
    try {
      const result = await window.card.fixCovers(paths);
      offerUndo(result.changed, `Covers of ${songs(result.changed)} put back as they were.`);
      const left = result.failed.length ? ` ${several(result.failed.length, 'song')} could not be fixed: ${result.failed[0]}` : '';
      tell(`Fixed the cover in ${songs(result.changed)}.${left}`);
    } catch (error) {
      tell(`Not fixed: ${(error as Error).message.replace(/^.*?Error: /, '')}`);
    }
    refreshAfterCard();
  },
});

const volume = new Volume({
  library: () => library,
  starting: dropUndo,
  writing: (paths) => {
    if (player.current && paths.includes(player.current.path)) player.stop();
  },
  write: (run, list) => window.card.writeGain(run, list),
  finished: (changed, message) => {
    offerUndo(changed, `Volume measurements of ${songs(changed)} undone.`);
    refreshAfterCard();
    tell(message);
  },
});

/* ---------- Songs of the page ---------- */

function groups(kind: GroupKind): Group[] {
  const all = library?.tracks ?? [];
  if (kind === 'album') return sortAlbums(albumsOf(all), prefs.albumOrder);
  return kind === 'artist' ? artistsOf(all) : kind === 'genre' ? genresOf(all) : yearsOf(all);
}

/** The songs of one album, artist, genre or year, in album order. */
const songsOf = (kind: GroupKind, key: string): Track[] =>
  (library?.tracks ?? []).filter((t) => belongs(t, kind, key)).sort(albumOrder);

function viewRows(): Row[] {
  if (!library) return [];
  const playlist = openPlaylist();
  if (playlist) {
    const repeats = repeatPositions(playlist.entries);
    const repeatedSongs = new Set([...repeats].map((i) => playlist.entries[i]!.path ?? playlist.entries[i]!.raw));
    return playlist.entries.map((entry, index) => ({
      key: String(index),
      track: (entry.path && tracks.get(entry.path)) || null,
      fallback: entry.raw,
      repeat: repeats.has(index),
      repeated: repeatedSongs.has(entry.path ?? entry.raw),
    }));
  }
  let wanted: Track[] =
    page.name === 'group' ? songsOf(page.kind, page.key)
    : page.name === 'recent' ? [...library.tracks].sort((a, b) => b.added - a.added || albumOrder(a, b))
    : [...library.tracks].sort((a, b) => compare(a.title, b.title) || albumOrder(a, b));
  if (looseOnly && page.name === 'songs') {
    const held = new Set(playlists().flatMap((d) => d.entries.map((e) => e.path)));
    wanted = wanted.filter((t) => !held.has(t.path));
  }
  return wanted.map((track) => ({ key: track.path, track, fallback: track.path, repeat: false, repeated: false }));
}

/** The columns on screen. An album's own page has no need to name the album on every line. */
function columns(): Column[] {
  const chosen = new Set(prefs.columns);
  if (page.name === 'recent') chosen.add('added');
  if (page.name === 'group' && page.kind === 'album') chosen.delete('album');
  if (page.name === 'group' && page.kind === 'year') chosen.delete('year');
  // Nor the artist, unless a song has someone else on it.
  if (page.name === 'group' && page.kind === 'album' && songsOf('album', page.key).every((t) => t.artist === t.albumArtist)) {
    chosen.delete('artist');
  }
  return COLUMNS.filter((c) => chosen.has(c.id) && (!c.history || library?.hasDatabase));
}

/** Every line of an album would show the same picture, which the heading already has. */
const showCovers = () => !(page.name === 'group' && page.kind === 'album');

/** Dragging to reorder only makes sense when the screen shows the saved order, all of it. */
function canReorder(): boolean {
  const playlist = openPlaylist();
  return !!playlist && writable(playlist) && !repeatsOnly && !search.value.trim() && !sort;
}

/* ---------- Drawing ---------- */

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.textContent = text;
  made.className = className;
  return made;
}

function picture(path: string | readonly string[] | null, large = false): HTMLImageElement {
  const image = element('img', '', 'cover');
  image.alt = '';
  image.draggable = false;
  // Only covers scrolled into view are read from the card.
  image.loading = 'lazy';
  showArt(image, path, large);
  return image;
}

function renderHead(): void {
  const list = columns();
  const covers = showCovers();
  const ids = [...(covers ? ['art'] : []), 'title', ...list.map((c) => c.id), 'more'];
  byId('cols').replaceChildren(...ids.map((id) => element('col', '', id)));
  const heading = (column: Column) => {
    const th = element('th', column.label, column.id);
    th.tabIndex = 0;
    if (sort?.column === column) th.setAttribute('aria-sort', sort.direction === 1 ? 'ascending' : 'descending');
    // Up, then down, then back to the list's own order.
    const press = () => {
      const first = column.downFirst ? -1 : 1;
      sort = sort?.column !== column ? { column, direction: first }
        : sort.direction === first ? { column, direction: first === 1 ? -1 : 1 } : null;
      renderRows();
    };
    th.onclick = press;
    th.onkeydown = (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      press();
    };
    return th;
  };
  const blank = (id: string, label: string) => {
    const th = element('th', '', id);
    th.setAttribute('aria-label', label);
    return th;
  };
  const chooser = () => {
    const th = element('th', '', 'more');
    const button = element('button', '', 'icon-button');
    button.id = 'columns';
    button.type = 'button';
    button.innerHTML = icon('columns');
    button.title = 'Choose columns';
    button.setAttribute('aria-label', 'Choose columns');
    button.onclick = (event) => {
      event.stopPropagation();
      showMenuUnder(columnMenu(), button);
    };
    th.append(button);
    return th;
  };
  byId('head').replaceChildren(
    ...(covers ? [blank('art', 'Cover')] : []),
    heading(titleColumn),
    ...list.map(heading),
    chooser(),
  );
}

function rowElement(row: Row, index: number, list: Column[], covers: boolean): HTMLTableRowElement {
  const tr = element('tr');
  tr.dataset.index = String(index);
  tr.draggable = true;
  if (covers) {
    const td = element('td', '', 'art');
    td.append(picture(row.track?.path ?? null));
    tr.append(td);
  }
  const cell = (text: string, className: string) => {
    const td = element('td', text, className);
    td.title = text;
    return td;
  };
  const name = cell(row.track?.title ?? row.fallback, 'title');
  for (const note of [row.repeat && 'repeat', !row.track && 'missing']) {
    if (note) name.prepend(element('span', note, 'badge'));
  }
  tr.classList.toggle('missing', !row.track);
  const more = element('td', '', 'more');
  const button = element('button', '', 'icon-button');
  button.innerHTML = icon('more');
  button.title = 'More';
  button.setAttribute('aria-label', `More for ${row.track?.title ?? row.fallback}`);
  more.append(button);
  const cells = list.map((c) => {
    if (c.id === 'rating' && row.track?.history) return ratingCell(row.track);
    // A column of noughts says nothing.
    if (c.id === 'plays' && !row.track?.history?.plays) return cell('', c.id);
    return cell(row.track ? c.text(row.track) : '', c.id);
  });
  tr.append(name, ...cells, more);
  return tr;
}

/** Five stars, filled to the rating. Clicking sets it, to the nearest half star. */
function ratingCell(track: Track): HTMLTableCellElement {
  const td = element('td', '', 'rating');
  const control = element('span', '', 'stars');
  control.setAttribute('role', 'img');
  td.append(control);
  paintRating(control, track.history!.rating);
  return td;
}

function paintRating(control: HTMLElement, rating: number): void {
  control.style.setProperty('--filled', `${rating * 10}%`);
  control.classList.toggle('unrated', !rating);
  control.setAttribute('aria-label', stars(rating));
  control.title = `${stars(rating)}. Click to rate.`;
}

async function rate(list: readonly Track[], rating: number): Promise<void> {
  const known = list.filter((t) => t.history);
  if (!known.length) return;
  const result = await window.card.rate(known.map((t) => t.path), rating);
  if (result.kind === 'failed') return tell(`Not rated: ${result.message}`);
  for (const track of known) track.history!.rating = rating;
  // Only the stars change, so the list stays where it is, in the order it is.
  const rated = new Set(known.map((t) => t.path));
  for (const tr of rowsElement.children as HTMLCollectionOf<HTMLElement>) {
    const path = shown[Number(tr.dataset.index)]?.track?.path;
    const control = tr.querySelector<HTMLElement>('.stars');
    if (path && control && rated.has(path)) paintRating(control, rating);
  }
}

const ratingMenu = (list: readonly Track[]): MenuItem[] => [
  { heading: list.length > 1 ? `Rate ${songs(list.length)}` : 'Rate' },
  ...[10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((value) => ({
    label: stars(value),
    checked: list.every((t) => t.history?.rating === value),
    run: () => void rate(list, value),
  })),
];

/** Says why there are no play counts, or none being added, and what to do about it. */
function renderHistoryNote(): void {
  const text = !library || quietHistory ? ''
    : !library.hasDatabase ? 'For play counts and ratings, turn on the database on your player: Settings, General Settings, Database, Initialize Now. With Auto Update on as well, it picks up changes made here.'
    : !library.recording ? 'The player is not counting plays. On the player, choose Settings, General Settings, Database, and turn on Gather Runtime Data.'
    : !library.autoUpdate ? "With Auto Update off, the player's database does not pick up changes made here."
    : restartNeeded ? 'Restart the player to apply the change.'
    : '';
  byId('history-note').hidden = !text || ownPage() || !!gridKind();
  byId('history-text').textContent = text;
  byId('history-on').hidden = !library?.hasDatabase || (library.recording && library.autoUpdate);
}

/** What to say, and offer, when a list has nothing in it. */
function showEmpty(): void {
  const query = search.value.trim();
  const state: { text: string; action?: string; run?: () => void } | null =
    shown.length ? null
    : query ? { text: `Nothing matches “${query}”.`, action: 'Clear search', run: () => { search.value = ''; renderRows(); } }
    : page.name === 'playlist' ? {
      text: 'This playlist is empty. Drag songs onto its name, or right-click a song to add it.',
      action: 'Browse songs',
      run: () => open({ name: 'songs' }),
    }
    : { text: looseOnly ? 'Every song is in a playlist.' : 'There are no songs here.' };
  byId('empty').hidden = !state;
  byId('empty-text').textContent = state?.text ?? '';
  const action = byId<HTMLButtonElement>('empty-action');
  action.hidden = !state?.action;
  action.textContent = state?.action ?? '';
  action.onclick = state?.run ?? null;
}

/** A song from each of the albums among these, the ones with most songs first. */
function coversOf(list: readonly Track[], most = 12): string[] {
  const found = new Map<string, { path: string; songs: number }>();
  for (const track of list) {
    const entry = found.get(albumKey(track)) ?? { path: track.path, songs: 0 };
    entry.songs++;
    found.set(albumKey(track), entry);
  }
  return [...found.values()].sort((a, b) => b.songs - a.songs).slice(0, most).map((e) => e.path);
}

/** A genre or a year looks like what is in it: four of its covers, or one if it has few. */
function mosaic(list: readonly Track[]): HTMLElement {
  // Spares stand in for any of the four that turn out to have no picture.
  const covers = coversOf(list);
  const box = element('div', '', covers.length < 4 ? 'mosaic single' : 'mosaic');
  box.append(...(covers.length < 4 ? [picture(covers, true)]
    : covers.slice(0, 4).map((path, i) => picture([path, ...covers.slice(4).filter((_, n) => n % 4 === i)]))));
  return box;
}

function albumTile(group: Group, detail: string): HTMLButtonElement {
  const button = element('button', '', 'tile album');
  button.type = 'button';
  button.title = `${group.name}\n${detail}`;
  button.append(picture(group.path, true), element('span', group.name), element('small', detail));
  button.addEventListener('click', () => open({ name: 'group', kind: 'album', key: group.key, label: group.name }));
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    const list = songsOf('album', group.key);
    showMenu([...listMenu(list), 'line', { label: 'Edit album…', run: () => openInfo(list) }], event.clientX, event.clientY);
  });
  return button;
}

/** An artist's page opens with their records. */
function renderArtistAlbums(): void {
  const strip = byId('artist-albums');
  const albums = page.name === 'group' && page.kind === 'artist' && !search.value.trim()
    ? sortAlbums(albumsOf(songsOf('artist', page.key)), 'year') : [];
  strip.hidden = !albums.length;
  byId('artist-tiles').replaceChildren(...albums.map((a) => albumTile(a, a.year ? String(a.year) : '')));
}

function renderGrid(kind: GroupKind, words: string[]): void {
  const matching = groups(kind).filter((g) => {
    // An artist's "2 albums" is not something to search for.
    const text = kind === 'album' ? `${g.name} ${g.detail} ${g.year ?? ''}` : g.name;
    return words.every((word) => text.toLowerCase().includes(word));
  });
  const tiles = matching.map((group) => {
    const detail = kind === 'album' && group.year ? `${group.detail}, ${group.year}` : group.detail;
    if (kind === 'album') return albumTile(group, detail);
    const button = element('button', '', `tile ${kind}`);
    button.type = 'button';
    button.title = `${group.name}\n${detail}`;
    const list = songsOf(kind, group.key);
    button.append(
      kind === 'artist' ? picture(coversOf(list), true) : mosaic(list),
      element('span', group.name), element('small', detail));
    button.addEventListener('click', () => open({ name: 'group', kind, key: group.key, label: group.name }));
    button.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      showMenu(listMenu(songsOf(kind, group.key)), event.clientX, event.clientY);
    });
    return button;
  });
  // Years run in order, so each decade can have its own heading.
  const shownTiles: HTMLElement[] = [];
  let decade = '';
  tiles.forEach((tile, i) => {
    const year = kind === 'year' ? Number(matching[i]!.name) : NaN;
    const heading = Number.isFinite(year) ? `${Math.floor(year / 10) * 10}s` : '';
    if (heading && heading !== decade) shownTiles.push(element('h2', (decade = heading)));
    shownTiles.push(tile);
  });
  const none = search.value.trim() ? `Nothing matches “${search.value.trim()}”.` : `No song here has ${kind} information.`;
  byId('grid').replaceChildren(...(tiles.length ? shownTiles : [element('p', none)]));
}

function renderRows(): void {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  const kind = gridKind();
  const table = !!library && !kind && !ownPage();
  byId('smart').hidden = !library || !onSmart();
  if (library && onSmart()) void smart.show();
  byId('backup').hidden = !library || !onBackup();
  if (library && onBackup()) void backup.show();
  byId('listening').hidden = !library || !onListening();
  if (library && onListening()) void listening.show();
  byId('themes').hidden = !library || !onThemes();
  if (library && onThemes()) void designer.show();
  byId('grid').hidden = !library || !kind;
  byId('dupes').hidden = !library || !onDuplicates();
  byId('covers').hidden = !library || !onCovers();
  byId('loudness').hidden = !library || !onVolume();
  scroller.hidden = !table;
  search.hidden = !library || ownPage();
  renderHistoryNote();
  if (!table) {
    suggestions.show(null, '', null);
    shown = [];
    rowsElement.replaceChildren();
    byId('grid').replaceChildren();
    if (library && kind) renderGrid(kind, words);
    else if (library && onDuplicates()) duplicates.render();
    else if (library && onCovers()) coverCheck.render();
    else if (library && onVolume()) volume.draw();
    renderTools();
    return;
  }
  byId('grid').replaceChildren();
  let rows = viewRows();
  // Sorted by title so that the copies of a song sit next to each other.
  if (repeatsOnly) {
    rows = rows.filter((r) => r.repeated).sort((a, b) =>
      compare(a.track?.title ?? a.fallback, b.track?.title ?? b.fallback) ||
      compare(a.track?.path ?? a.fallback, b.track?.path ?? b.fallback) || Number(a.key) - Number(b.key));
  }
  if (sort) {
    const { column, direction } = sort;
    rows = [...rows].sort((a, b) =>
      a.track && b.track ? direction * (column.order(a.track, b.track) || albumOrder(a.track, b.track))
      : Number(!a.track) - Number(!b.track));
  }
  shown = rows.filter((row) => {
    const t = row.track;
    const text = t
      ? `${t.title} ${t.artist} ${t.album} ${t.albumArtist} ${t.genres.join(' ')} ${t.composer} ${t.year ?? ''}`
      : row.fallback;
    return words.every((word) => text.toLowerCase().includes(word));
  });
  renderArtistAlbums();
  renderHead();
  const list = columns();
  const covers = showCovers();
  rowsElement.replaceChildren(...shown.map((row, index) => rowElement(row, index, list, covers)));
  showEmpty();
  const playlist = openPlaylist();
  suggestions.show(library, playlist?.id ?? '',
    playlist && writable(playlist) && !words.length && !repeatsOnly
      ? playlist.entries.flatMap((e) => (e.path === null ? [] : [e.path]))
      : null);
  // The heading's buttons act on what is listed, so a search with no matches leaves nothing to play.
  for (const id of ['play-all', 'shuffle-all', 'add-all']) byId<HTMLButtonElement>(id).disabled = !listed().length;
  markSelected();
  markPlaying();
}

/** Selected lines that are still on screen, in screen order. */
const selectedRows = () => shown.filter((r) => selected.has(r.key));
const selectedTracks = () => selectedRows().flatMap((r) => (r.track ? [r.track] : []));

function markSelected(): void {
  for (const tr of rowsElement.children as HTMLCollectionOf<HTMLElement>) {
    const chosen = selected.has(shown[Number(tr.dataset.index)]!.key);
    tr.classList.toggle('chosen', chosen);
    tr.setAttribute('aria-selected', String(chosen));
  }
  renderTools();
}

function markPlaying(): void {
  const path = player.current?.path;
  for (const tr of rowsElement.children as HTMLCollectionOf<HTMLElement>) {
    tr.classList.toggle('playing', !!path && shown[Number(tr.dataset.index)]?.track?.path === path);
  }
}

/** Fills the line under the heading; strings are text, objects are links. */
function say(...parts: (string | { link: string; run: () => void } | false | 0)[]): void {
  const nodes: (Node | string)[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (nodes.length) nodes.push(', ');
    if (typeof part === 'string') {
      nodes.push(part);
    } else {
      const button = element('button', part.link);
      button.onclick = part.run;
      nodes.push(button);
    }
  }
  byId('summary').replaceChildren(...nodes);
}

function renderHeader(): void {
  const playlist = openPlaylist();
  byId('heading').textContent =
    page.name === 'playlist' ? (playlist?.name ?? '')
    : page.name === 'group' ? page.label
    : SECTIONS[page.name];
  byId('back').hidden = !trail.length;
  const kind = gridKind();
  search.placeholder = kind ? `Search ${SECTIONS[page.name as Section].toLowerCase()}` : 'Search these songs';

  const rows = library && !kind && !ownPage() ? viewRows() : [];
  const list = rows.flatMap((r) => (r.track ? [r.track] : []));
  const pictured = page.name === 'group' && (page.kind === 'album' || page.kind === 'artist') && list.length > 0;
  const hero = byId<HTMLImageElement>('hero');
  hero.hidden = !pictured;
  if (pictured) {
    hero.classList.toggle('round', page.name === 'group' && page.kind === 'artist');
    showArt(hero, coversOf(list), true);
  }

  // The filter stays in reach even when it leaves nothing to list.
  byId('actions').hidden = !list.length && !playlist && !(looseOnly && page.name === 'songs');
  byId('add-all').hidden = page.name !== 'group';
  byId('edit-album').hidden = !(page.name === 'group' && page.kind === 'album');
  byId('playlist-more').hidden = !playlist;

  if (!library) return say();
  if (onDuplicates()) return say(duplicates.summary());
  if (onCovers()) return say(coverCheck.summary());
  if (onVolume()) return say();
  if (onThemes()) return say('Make your own look for the player');
  if (onBackup() || onSmart()) return say();
  // The listening page fills in its own line once it has read the log.
  if (onListening()) return say();
  if (kind) return say(several(groups(kind).length, kind));

  if (playlist) {
    const repeats = rows.filter((r) => r.repeat).length;
    if (!repeats) repeatsOnly = false;
    const missing = rows.length - list.length;
    return say(
      songs(rows.length),
      list.length > 0 && totalTime(list),
      repeats > 0 && `${repeats} repeated`,
      missing > 0 && `${missing} missing`,
      !writable(playlist) && 'cannot be edited here',
    );
  }
  if (page.name === 'group' && page.kind === 'album' && list.length) {
    const first = list[0]!;
    const artist = first.albumArtist;
    return say(
      !!artist && { link: artist, run: () => open({ name: 'group', kind: 'artist', key: artist, label: artist }) },
      !!first.year && String(first.year),
      first.genres.join(', '),
      songs(list.length),
      totalTime(list),
    );
  }
  if (page.name === 'group') {
    const albums = page.kind === 'artist' ? new Set(list.map(albumKey)).size : 0;
    return say(albums > 0 && several(albums, 'album'), songs(list.length), totalTime(list));
  }
  const unreadable = list.filter((t) => !t.readable).length;
  say(
    looseOnly && page.name === 'songs' ? `${songs(list.length)} not in any playlist` : songs(list.length),
    list.length > 0 && totalTime(list),
    list.length > 0 && `${(list.reduce((sum, t) => sum + t.size, 0) / 1024 ** 3).toFixed(1)} GB`,
    unreadable > 0 && `${unreadable} with unreadable tags`,
  );
}

function renderTools(): void {
  const playlist = openPlaylist();
  const editable = !!playlist && writable(playlist);
  const kind = gridKind();
  const count = selectedRows().length;
  const show = (id: string, visible: boolean) => (byId(id).hidden = !visible);
  show('order-label', kind === 'album');
  show('selection', count > 0 && !!library && !ownPage() && !gridKind());
  byId('selected-count').textContent = `${number.format(count)} selected`;
  const playable = selectedTracks().length > 0;
  show('add-selected', playable);
  show('queue-selected', playable);
  show('remove', editable);
  scroller.classList.toggle('selecting', count > 0);

  const repeats = playlist ? repeatPositions(playlist.entries).size : 0;
  show('repeats', repeats > 0);
  byId('repeats').setAttribute('aria-pressed', String(repeatsOnly));
  show('remove-repeats', editable && repeats > 0);
  show('fix-missing', editable && playlist.entries.some((e) => e.path === null));
  show('loose', page.name === 'songs');
  byId('loose').setAttribute('aria-pressed', String(looseOnly));
  byId('hint').textContent = !editable || count || playlist.entries.length < 2 ? ''
    : canReorder() ? 'Drag songs to reorder.'
    : 'To reorder, turn off the search, filter and column sorting.';
  // No empty band above the list. The selection bar floats over it instead.
  const needed = kind === 'album' || repeats > 0 || !byId('fix-missing').hidden || !!byId('hint').textContent;
  show('tools', !!library && !ownPage() && needed);
}

function renderPending(): void {
  const pending = changes();
  const unsaved = pending.length > 0;
  window.card.setUnsaved(unsaved);
  byId('pending').hidden = !unsaved && !notice;
  byId('pending-text').textContent = !unsaved ? notice
    : `${notice ? `${notice} ` : ''}Not saved yet: ${pending.map(describe).join('; ')}.`;
  byId('undo').hidden = !history.length && cardUndo === null;
  byId('offer').hidden = !offer;
  byId('offer').textContent = offer?.label ?? '';
  byId('discard').hidden = !unsaved;
  byId('save').hidden = !unsaved;
  byId<HTMLButtonElement>('save').disabled = !library || saving;
}

function tell(message: string, action: typeof offer = null): void {
  notice = message;
  offer = action;
  renderPending();
}

function renderSidebar(): void {
  const current = page.name === 'group' ? `${page.kind}s` : page.name;
  // Genres and years are offered only when the songs carry them.
  const missing = new Set([
    !library?.tracks.some((t) => t.genres.length) && 'genres',
    !library?.tracks.some((t) => t.year) && 'years',
  ]);
  for (const button of document.querySelectorAll<HTMLButtonElement>('.nav[data-page]')) {
    const name = button.dataset.page!;
    button.classList.toggle('active', current === name);
    button.hidden = !!library && missing.has(name);
  }
  byId('new-playlist').hidden = !library;
  byId('import-playlist').hidden = !library;
  byId('playlists').replaceChildren(...(library ? playlists() : []).map((playlist) => {
    const button = element('button', '', 'nav');
    button.dataset.id = playlist.id;
    button.innerHTML = icon('playlist');
    button.classList.toggle('active', page.name === 'playlist' && playlist.id === page.id);
    button.classList.toggle('changed', isChanged(playlist));
    button.append(element('span', playlist.name), element('small', String(playlist.entries.length)));
    button.addEventListener('click', () => open({ name: 'playlist', id: playlist.id }));
    button.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      showMenu(playlistMenu(playlist), event.clientX, event.clientY);
    });
    return button;
  }));
}

function render(): void {
  if (page.name === 'playlist' && library && !openPlaylist()) page = { name: 'songs' };
  renderSidebar();
  renderHeader();
  renderRows();
  renderPending();
}

/* ---------- Moving around ---------- */

const scrollingNow = (): HTMLElement => (gridKind() ? byId('grid') : scroller);
const here = () => ({ page, scroll: scrollingNow().scrollTop });

function arrive(next: Page, scroll: number): void {
  page = next;
  sort = null;
  repeatsOnly = false;
  looseOnly = false;
  selected = new Set();
  anchor = cursor = 0;
  search.value = '';
  if (next.name in SECTIONS && next.name !== 'duplicates' && next.name !== 'covers') remember({ page: next.name });
  render();
  scrollingNow().scrollTop = scroll;
}

function open(next: Page): void {
  // Choosing from the sidebar starts a fresh trail; going deeper keeps one.
  trail = next.name === 'group' ? [...trail, here()] : [];
  arrive(next, 0);
}

function back(): void {
  const last = trail.pop();
  if (last) arrive(last.page, last.scroll);
}

function select(index: number): void {
  const row = shown[index];
  if (!row) return;
  selected = new Set([row.key]);
  anchor = cursor = index;
  markSelected();
}

/** Brings a song into view, in this list if it is here and in the list of all songs if not. */
function reveal(track: Track): void {
  const find = () => shown.findIndex((r) => r.track?.path === track.path);
  if (find() < 0) {
    trail = [...trail, here()];
    arrive({ name: 'songs' }, 0);
  }
  const index = find();
  if (index < 0) return;
  select(index);
  rowsElement.children[index]?.scrollIntoView({ block: 'center' });
  scroller.focus({ preventScroll: true });
}

function playFrom(index: number): void {
  const playable = shown.filter((r) => r.track);
  const at = playable.indexOf(shown[index]!);
  if (at >= 0) player.play(playable.map((r) => r.track!), at);
}

/* ---------- Menus ---------- */

function addItems(list: readonly Track[]): MenuItem[] {
  const paths = list.map((t) => t.path);
  const open = page.name === 'playlist' ? page.id : null;
  return [
    { heading: paths.length > 1 ? `Add ${songs(paths.length)} to` : 'Add to' },
    ...playlists()
      .filter((d) => d.id !== open && writable(d))
      .map((d) => ({ label: d.name, run: () => void addToPlaylist(d.id, paths) })),
    { label: 'New playlist…', run: () => void newPlaylist(paths) },
  ];
}

const queueItems = (list: readonly Track[]): MenuItem[] => [
  { label: 'Play next', run: () => player.playNext(list) },
  { label: 'Add to queue', run: () => player.addToQueue(list) },
];

/** For a whole album, artist, genre or year. */
const listMenu = (list: Track[]): MenuItem[] => [
  { label: 'Play', run: () => player.play(list, 0) },
  { label: 'Shuffle', run: () => player.playShuffled(list) },
  ...queueItems(list),
  'line',
  ...addItems(list),
];

function rowMenu(index: number): MenuItem[] {
  const row = shown[index]!;
  const { track } = row;
  const items: MenuItem[] = [];
  if (track) {
    const chosen = selectedTracks();
    items.push({ label: 'Play', run: () => playFrom(index) }, ...queueItems(chosen), 'line');
    if (track.album) {
      // A self-titled album would otherwise read the same as the artist below it.
      const selfTitled = track.album === track.artist || track.album === track.albumArtist;
      items.push({
        label: `Go to ${track.album}${selfTitled ? ' (album)' : ''}`,
        run: () => open({ name: 'group', kind: 'album', key: albumKey(track), label: track.album }),
      });
    }
    // The song's artist and, for a guest on someone else's album, the album's artist too.
    for (const name of new Set([track.artist, track.albumArtist])) {
      if (name) items.push({ label: `Go to ${name}`, run: () => open({ name: 'group', kind: 'artist', key: name, label: name }) });
    }
    items.push({ label: chosen.length > 1 ? `Edit ${songs(chosen.length)}…` : 'Song info', run: () => openInfo(chosen.length > 1 ? chosen : [track]) });
    const rateable = chosen.filter((t) => t.history);
    if (rateable.length) {
      const at = rowsElement.children[index]!.getBoundingClientRect();
      // Opens once this menu has closed, in its place.
      items.push({ label: 'Rate…', run: () => setTimeout(() => showMenu(ratingMenu(rateable), at.left + 60, at.bottom)) });
    }
    items.push('line', ...addItems(chosen));
  }
  const playlist = openPlaylist();
  if (playlist && writable(playlist)) {
    const position = Number(row.key);
    const likely = track ? [] : candidates(row.fallback, library?.tracks ?? []).slice(0, 8);
    if (likely.length) {
      items.push({ heading: 'Replace with' });
      for (const match of likely) {
        items.push({ label: match.path, run: () => replace(playlist, new Map([[position, match.path]])) });
      }
    }
    if (items.length) items.push('line');
    items.push({ label: 'Remove from playlist', run: removeSelected });
  }
  return items;
}

const playlistMenu = (draft: Draft): MenuItem[] => [
  { label: 'Rename…', run: writable(draft) ? () => void rename(draft) : null },
  { label: 'Export…', run: () => void exportPlaylist(draft) },
  'line',
  { label: 'Delete playlist', run: () => remove(draft) },
];

const columnMenu = (): MenuItem[] => [
  { heading: 'Show' },
  ...COLUMNS.filter((c) => !c.history || library?.hasDatabase).map((column) => ({
    label: column.label,
    checked: prefs.columns.includes(column.id),
    run: () => {
      const chosen = new Set(prefs.columns);
      if (!chosen.delete(column.id)) chosen.add(column.id);
      remember({ columns: [...chosen] });
      sort = null;
      renderRows();
    },
  })),
];

/* ---------- Playlist editing ---------- */

const takenNames = (except?: string) => playlists().filter((d) => d.id !== except).map((d) => d.name);

/** A playlist the app has filled, under the name asked for or the nearest free one. */
function madePlaylist(name: string, paths: string[]): void {
  if (!library) return;
  let unused = name;
  for (let n = 2; nameProblem(unused, takenNames()) && n < 100; n++) unused = `${name} ${n}`;
  const id = `new:${++newCount}`;
  edit({ id, original: null, name: unused, entries: addSongs([], paths, linePrefix(library.playlists)), deleted: false });
  open({ name: 'playlist', id });
}

async function newPlaylist(paths: string[] = []): Promise<void> {
  if (!library) return;
  const name = await askName('Name of the new playlist', '', 'Create', (v) => nameProblem(v, takenNames()));
  if (name === null || !library) return;
  const id = `new:${++newCount}`;
  const entries = addSongs([], paths, linePrefix(library.playlists));
  edit({ id, original: null, name, entries, deleted: false });
  // Stay put when filling the playlist from a selection; open it when it starts empty.
  if (!paths.length) open({ name: 'playlist', id });
}

async function addToPlaylist(id: string, paths: string[]): Promise<void> {
  const draft = playlists().find((d) => d.id === id);
  if (!draft || !library || !writable(draft) || !paths.length) return;
  // A song picked twice in the same go is a repeat too.
  const unique = [...new Set(paths)];
  const held = alreadyIn(draft.entries, unique);
  const adding = unique.filter((p) => !held.includes(p));
  if (adding.length) edit({ ...draft, entries: addSongs(draft.entries, adding, linePrefix(library.playlists)) });
  const skipped = paths.length - adding.length;
  if (!skipped) return;
  const one = held.length === 1 && skipped === 1 ? tracks.get(held[0]!)?.title : undefined;
  tell(one ? `"${one}" is already in "${draft.name}".` : `Skipped ${several(skipped, 'repeat')} in "${draft.name}".`, {
    label: 'Add anyway',
    run: () => {
      const now = playlists().find((d) => d.id === id);
      if (!now || !library) return;
      // What was skipped: everything picked, less one of each song just added.
      const rest = [...paths];
      for (const path of adding) rest.splice(rest.indexOf(path), 1);
      edit({ ...now, entries: addSongs(now.entries, rest, linePrefix(library.playlists)) });
    },
  });
}

function removeSelected(): void {
  const draft = openPlaylist();
  if (!draft || !writable(draft)) return;
  const positions = new Set(selectedRows().map((r) => Number(r.key)));
  if (positions.size) edit({ ...draft, entries: removeAt(draft.entries, positions) });
}

async function rename(draft: Draft): Promise<void> {
  const name = await askName('New name', draft.name, 'Rename', (v) =>
    v === draft.name ? null : nameProblem(v, takenNames(draft.id)));
  if (name !== null && name !== draft.name) edit({ ...draft, name });
}

const remove = (draft: Draft): void => edit({ ...draft, deleted: true });

async function exportPlaylist(draft: Draft): Promise<void> {
  try {
    const saved = await window.card.exportPlaylist(draft.name, draft.entries.map(({ raw, path }) => ({ raw, path })));
    if (saved) tell(`Exported to ${saved}`);
  } catch (error) {
    tell(`Not exported: ${(error as Error).message}`);
  }
}

async function importPlaylist(): Promise<void> {
  if (!library) return;
  let found: Awaited<ReturnType<CardApi['importPlaylist']>>;
  try {
    found = await window.card.importPlaylist();
  } catch (error) {
    return tell(`Not imported: ${(error as Error).message}`);
  }
  if (!found || !library) return;
  if (!found.entries.length) return tell('That file lists no songs.');
  // A name the card accepts and does not already have.
  const base = found.name.replace(/[\\/:*?"<>|]/g, ' ').replace(/^\.+/, '').slice(0, 90).replace(/[. ]+$/, '').trim() || 'Playlist';
  let name = base;
  for (let n = 2; nameProblem(name, takenNames()) && n < 100; n++) name = `${base} ${n}`;
  const prefix = linePrefix(library.playlists);
  const entries = found.entries.map(({ raw, path }) =>
    ({ raw: path === null ? raw : prefix + path, path, comments: [] }));
  const missing = entries.filter((e) => e.path === null).length;
  const id = `new:${++newCount}`;
  edit({ id, original: null, name, entries, deleted: false });
  open({ name: 'playlist', id });
  if (missing) tell(`${songs(missing)} in that file ${missing === 1 ? 'was' : 'were'} not found on this card.`);
}

function replace(draft: Draft, paths: ReadonlyMap<number, string>): void {
  if (library) edit({ ...draft, entries: replaceAt(draft.entries, paths, linePrefix(library.playlists)) });
}

/** Points missing lines at the songs they evidently meant. */
function fixMissing(): void {
  const draft = openPlaylist();
  if (!draft || !library || !writable(draft)) return;
  const found = repairs(draft.entries, library.tracks);
  const rest = draft.entries.filter((e) => e.path === null).length - found.size;
  const unmatched = rest
    ? `${songs(rest)} could not be matched. Right-click one to choose a replacement, if there is a likely one.`
    : '';
  if (!found.size) return tell(unmatched);
  replace(draft, new Map([...found].map(([i, match]) => [i, match.path])));
  tell(`Replaced ${found.size} missing ${found.size === 1 ? 'song' : 'songs'}. ${unmatched}`.trim());
}

async function save(): Promise<void> {
  const pending = changes();
  if (!pending.length || saving || !library) return;
  saving = true;
  renderPending();
  const openName = openPlaylist()?.name;
  const result = await window.card.save(pending.map(toChange));
  saving = false;
  if (result.kind === 'saved') {
    forgetEdits();
    notice = 'Saved.';
    offer = null;
    cardUndo = null;
    // A renamed or new playlist now has a new file name.
    const saved = openName === undefined ? undefined : playlists().find((d) => d.name === openName);
    if (saved) page = { name: 'playlist', id: saved.id };
  } else {
    notice = `Not saved: ${result.message}`;
  }
  render();
}

/* ---------- The card ---------- */

async function showDevice(): Promise<void> {
  const root = library?.root;
  const drive = root?.match(/^([A-Z]:)[\\/]?$/i)?.[1];
  const name = byId('card-name');
  name.textContent = !root ? 'No player' : drive ? `Player (${drive})` : (root.split(/[\\/]/).filter(Boolean).pop() ?? root);
  name.title = root ?? '';
  byId('eject').hidden = !library?.canEject;
  const space = root ? await window.card.getSpace() : null;
  const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
  byId('space').textContent = space ? `${gb(space.free)} GB free of ${gb(space.total)} GB` : '';
  byId('space-bar').hidden = !space;
  if (space) byId('space-used').style.width = `${Math.round((1 - space.free / space.total) * 100)}%`;
}

async function ejectCard(): Promise<void> {
  if (changes().length) return tell('Save or discard your playlist changes first.');
  // Let go of the file that is playing.
  player.stop();
  const button = byId<HTMLButtonElement>('eject');
  button.disabled = true;
  byId('space').textContent = 'Ejecting…';
  const problem = await window.card.eject();
  button.disabled = false;
  if (problem) {
    tell(`Not ejected: ${problem}`);
    void showDevice();
  }
}

function showState(state: CardState): void {
  if (state.kind !== 'ready') {
    listening.forget();
    smart.forget();
  }
  // Whatever changed on the card, the backup may now lack it.
  backup.forget();
  if (state.kind === 'ready') {
    if (draftRoot !== state.library.root) {
      forgetEdits();
      notice = '';
      offer = null;
      cardUndo = null;
      trail = [];
if (page.name === 'group' || page.name === 'playlist') page = { name: 'songs' };
      quietHistory = restartNeeded = false;
      draftRoot = state.library.root;
    }
    if (library?.root !== state.library.root) {
      duplicates.forget();
      coverCheck.forget();
    }
    library = state.library;
    setArtVersion(library.artVersion ?? 0);
    tracks = new Map(library.tracks.map((t) => [t.path, t]));
  } else {
    library = null;
    tracks = new Map();
    duplicates.forget();
    coverCheck.forget();
    volume.forget();
    player.stop();
  }
  byId('message').hidden = state.kind === 'ready';
  byId('message-text').textContent =
    state.kind === 'ready' ? ''
    : state.kind === 'loading' ? `Reading ${state.root}… ${state.done} of ${state.total || '?'} songs`
    : state.kind === 'error' ? state.message
    : state.ejected ? 'Ejected. You can unplug the player now.'
    : 'No player found. Plug it in and choose USB mass storage, or choose its folder.';
  byId('choose').hidden = state.kind === 'ready' || state.kind === 'loading';
  render();
  void showDevice();
}

/* ---------- Controls ---------- */

const on = (id: string, run: (button: HTMLElement) => void) =>
  byId(id).addEventListener('click', () => run(byId(id)));

/** The songs the heading's buttons act on: everything listed. */
const listed = () => shown.flatMap((r) => (r.track ? [r.track] : []));

for (const button of document.querySelectorAll<HTMLButtonElement>('.nav[data-page]')) {
  button.addEventListener('click', () => {
    const name = button.dataset.page as Section;
    // An old message would sit over the list, but not one that still offers Undo.
    if (name === 'duplicates' && cardUndo === null) notice = '';
    if (name === 'backup') backup.forget();
    open({ name });
    if (name === 'duplicates') void duplicates.check(() => window.card.findDuplicates());
    if (name === 'covers') void coverCheck.check();
  });
}

on('back', back);
on('play-all', () => player.play(listed(), 0));
on('shuffle-all', () => player.playShuffled(listed()));
on('add-all', (button) => showMenuUnder(addItems(listed()), button));
on('edit-album', () => {
  if (page.name === 'group') openInfo(songsOf(page.kind, page.key));
});
on('playlist-more', (button) => {
  const draft = openPlaylist();
  if (draft) showMenuUnder(playlistMenu(draft), button);
});
on('add-selected', (button) => showMenuUnder(addItems(selectedTracks()), button));
on('queue-selected', () => player.addToQueue(selectedTracks()));
on('remove', removeSelected);
on('fix-missing', fixMissing);
on('new-playlist', () => void newPlaylist());
on('import-playlist', () => void importPlaylist());
on('eject', () => void ejectCard());
on('card-more', (button) => showMenuUnder([
  { label: 'Rescan', run: library ? () => void window.card.rescan() : null },
  { label: 'Choose folder…', run: () => void window.card.chooseFolder() },
], button));
on('choose', () => void window.card.chooseFolder());
on('now', () => {
  if (player.current) reveal(player.current);
});
on('loose', () => {
  looseOnly = !looseOnly;
  selected = new Set();
  scroller.scrollTop = 0;
  render();
});
on('repeats', () => {
  repeatsOnly = !repeatsOnly;
  sort = null;
  selected = new Set();
  scroller.scrollTop = 0;
  render();
});
on('remove-repeats', () => {
  const draft = openPlaylist();
  if (draft) edit({ ...draft, entries: removeRepeats(draft.entries) });
});
on('undo', undo);
on('history-close', () => {
  quietHistory = true;
  renderHistoryNote();
});
on('history-on', async () => {
  const result = await (library?.recording ? window.card.turnOnAutoUpdate() : window.card.turnOnRecording());
  if (result.kind === 'failed') return tell(`Not turned on: ${result.message}`);
  restartNeeded = true;
  renderHistoryNote();
});
on('discard', () => {
  // Kept in the history, so that Undo brings the changes back.
  history.push(drafts);
  drafts = new Map();
  selected = new Set();
  notice = 'Changes discarded.';
  offer = null;
  render();
});
on('offer', () => offer?.run());
on('save', () => void save());

function showUpdate(update: UpdateState): void {
  const button = byId<HTMLButtonElement>('update');
  button.hidden = update.kind === 'none';
  if (update.kind === 'none') return;
  button.disabled = update.kind === 'downloading';
  button.textContent =
    update.kind === 'available' ? (update.manual ? `Get version ${update.version}` : `Update to ${update.version}`)
    : update.kind === 'downloading' ? `Downloading, ${Math.round(update.percent)}%`
    : 'Restart to update';
}
window.card.onUpdate(showUpdate);
void window.card.getUpdate().then(showUpdate);
on('update', async () => {
  const problem = await window.card.takeUpdate();
  if (problem) await choose(problem, ['OK']);
});

const albumOrderSelect = byId<HTMLSelectElement>('album-order');
albumOrderSelect.value = prefs.albumOrder;
albumOrderSelect.addEventListener('change', () => {
  remember({ albumOrder: albumOrderSelect.value as AlbumOrder });
  byId('grid').scrollTop = 0;
  renderRows();
});
search.addEventListener('input', renderRows);
byId('head').addEventListener('contextmenu', (event) => {
  event.preventDefault();
  showMenu(columnMenu(), event.clientX, event.clientY);
});

const rowIndex = (event: Event): number | null => {
  const tr = (event.target as HTMLElement).closest('tr');
  return tr?.dataset.index === undefined ? null : Number(tr.dataset.index);
};

/** A menu for a line acts on the selection, so a line outside it becomes the selection. */
function menuAt(index: number, x: number, y: number): void {
  if (!selected.has(shown[index]!.key)) select(index);
  cursor = index;
  showMenu(rowMenu(index), x, y);
}

// Click selects one line, or lets go of the only one selected. Ctrl (or Cmd) adds or removes one, Shift selects a run.
rowsElement.addEventListener('click', (event) => {
  const index = rowIndex(event);
  if (index === null) return;
  const control = (event.target as HTMLElement).closest<HTMLElement>('.stars');
  const rated = shown[index]!.track;
  if (control && rated?.history) {
    const box = control.getBoundingClientRect();
    const value = Math.max(1, Math.min(10, Math.ceil(((event.clientX - box.left) / box.width) * 10)));
    // Clicking the rating a song already has takes it away.
    void rate([rated], value === rated.history.rating ? 0 : value);
    return;
  }
  const button = (event.target as HTMLElement).closest('button');
  if (button) {
    const box = button.getBoundingClientRect();
    menuAt(index, box.right - 220, box.bottom + 2);
    return;
  }
  const key = shown[index]!.key;
  if (event.shiftKey) {
    const [from, to] = [Math.min(anchor, index), Math.max(anchor, index)];
    selected = new Set(shown.slice(from, to + 1).map((r) => r.key));
  } else {
    if (event.ctrlKey || event.metaKey) {
      if (!selected.delete(key)) selected.add(key);
    } else {
      // Not on the second click of a double-click, which plays the line and leaves it selected.
      const again = event.detail < 2 && selected.size === 1 && selected.has(key);
      selected = new Set(again ? [] : [key]);
    }
    anchor = index;
  }
  cursor = index;
  scroller.focus({ preventScroll: true });
  markSelected();
});

// Playing from a row queues everything on screen, in the order shown.
rowsElement.addEventListener('dblclick', (event) => {
  const index = rowIndex(event);
  if (index !== null && !(event.target as HTMLElement).closest('button, .stars')) playFrom(index);
});

scroller.addEventListener('contextmenu', (event) => {
  if ((event.target as HTMLElement).closest('thead')) return;
  // The menu key has no pointer, so its menu opens by the line itself.
  const pointed = rowIndex(event);
  const index = pointed ?? (selected.size ? cursor : null);
  if (index === null || !shown[index]) return;
  event.preventDefault();
  const box = rowsElement.children[index]!.getBoundingClientRect();
  menuAt(index, pointed === null ? box.left + 60 : event.clientX, pointed === null ? box.bottom : event.clientY);
});

/** Arrow keys move through the list; Shift keeps hold of where the selection started. */
function move(to: number, extend: boolean): void {
  const index = Math.max(0, Math.min(shown.length - 1, to));
  if (extend) {
    const [from, until] = [Math.min(anchor, index), Math.max(anchor, index)];
    selected = new Set(shown.slice(from, until + 1).map((r) => r.key));
    cursor = index;
    markSelected();
  } else {
    select(index);
  }
  rowsElement.children[index]?.scrollIntoView({ block: 'nearest' });
}

document.addEventListener('keydown', (event) => {
  const target = event.target as Element;
  if (target.closest('dialog, #menu')) return;
  // The theme page has keys of its own.
  if (onThemes() && !(event.altKey && event.key === 'ArrowLeft')) return designer.key(event);
  if (onListening() && !(event.altKey && event.key === 'ArrowLeft') && !(event.ctrlKey || event.metaKey)) return;
  const command = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (command && key === 'f') {
    event.preventDefault();
    search.focus();
    search.select();
  } else if (command && key === 's') {
    event.preventDefault();
    void save();
  } else if (event.altKey && event.key === 'ArrowLeft') {
    event.preventDefault();
    back();
  } else if (event.key === 'Escape') {
    if (target === search && search.value) {
      search.value = '';
      renderRows();
    } else {
      selected = new Set();
      markSelected();
    }
  } else if (target.closest('input, select')) {
    return;
  } else if (command && key === 'z') {
    undo();
  } else if (command && key === 'i') {
    openInfo(selectedTracks());
  } else if (command && key === 'a') {
    event.preventDefault();
    selected = new Set(shown.map((r) => r.key));
    markSelected();
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    // Mac keyboards send Backspace for their delete key.
    removeSelected();
  } else if (!command && !target.closest('button') && shown.length) {
    const from = selected.size ? cursor : -1;
    const steps: Record<string, number> = {
      ArrowDown: from + 1, ArrowUp: from - 1, PageDown: from + 10, PageUp: from - 10,
      Home: 0, End: shown.length - 1,
    };
    const to = steps[event.key];
    if (to !== undefined) {
      event.preventDefault();
      move(to, event.shiftKey);
    } else if (event.key === 'Enter' && selected.size) {
      playFrom(cursor);
    }
  }
});
// The mouse's own back button.
window.addEventListener('mouseup', (event) => {
  if (event.button === 3) back();
});

// Dragging: onto a playlist's name to add songs, or within a playlist to reorder.
rowsElement.addEventListener('dragstart', (event) => {
  const index = rowIndex(event);
  if (index === null || !event.dataTransfer) return;
  if (!selected.has(shown[index]!.key)) select(index);
  event.dataTransfer.setData(SONGS, JSON.stringify(selectedTracks().map((t) => t.path)));
  event.dataTransfer.effectAllowed = 'copyMove';
});

const clearDropMarks = () => {
  for (const el of document.querySelectorAll('.drop, .drop-before, .drop-after')) {
    el.classList.remove('drop', 'drop-before', 'drop-after');
  }
};
document.addEventListener('dragend', clearDropMarks);

/** The playlist position a drop would insert before, judged by which half of a row it is over. */
function dropPosition(event: DragEvent): { tr: HTMLElement; after: boolean; before: number } | null {
  const index = rowIndex(event);
  if (index === null || !canReorder() || !event.dataTransfer?.types.includes(SONGS)) return null;
  const tr = (event.target as HTMLElement).closest('tr')!;
  const box = tr.getBoundingClientRect();
  const after = event.clientY > box.top + box.height / 2;
  return { tr, after, before: Number(shown[index]!.key) + (after ? 1 : 0) };
}

rowsElement.addEventListener('dragover', (event) => {
  const drop = dropPosition(event);
  clearDropMarks();
  if (!drop) return;
  event.preventDefault();
  drop.tr.classList.add(drop.after ? 'drop-after' : 'drop-before');
});

rowsElement.addEventListener('drop', (event) => {
  const drop = dropPosition(event);
  const draft = openPlaylist();
  clearDropMarks();
  if (!drop || !draft) return;
  event.preventDefault();
  const positions = new Set(selectedRows().map((r) => Number(r.key)));
  const entries = moveTo(draft.entries, positions, drop.before);
  if (entries.some((entry, i) => entry !== draft.entries[i])) edit({ ...draft, entries });
});

const sidebarTarget = (event: DragEvent): HTMLElement | null => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('button[data-id]');
  const open = page.name === 'playlist' ? page.id : null;
  const usable = button && button.dataset.id !== open && event.dataTransfer?.types.includes(SONGS);
  return usable ? button : null;
};

byId('playlists').addEventListener('dragover', (event) => {
  const target = sidebarTarget(event);
  clearDropMarks();
  if (!target) return;
  event.preventDefault();
  target.classList.add('drop');
});

byId('playlists').addEventListener('drop', (event) => {
  const target = sidebarTarget(event);
  clearDropMarks();
  if (!target) return;
  event.preventDefault();
  const paths = JSON.parse(event.dataTransfer!.getData(SONGS)) as string[];
  void addToPlaylist(target.dataset.id!, paths);
});

window.card.onState(showState);
window.card.onDuplicateProgress((done, total) => duplicates.progress(done, total));
showState(await window.card.getState());
