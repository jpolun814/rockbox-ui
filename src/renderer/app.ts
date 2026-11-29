import { albumKey, albumsOf, artistsOf, isByArtist, type Group } from '../shared/browse.js';
import {
  addSongs, alreadyIn, describe, draftOf, isChanged, linePrefix, moveTo, nameProblem,
  removeAt, removeRepeats, repeatPositions, toChange, type Draft,
} from '../shared/edit.js';
import { candidates, repairs, replaceAt } from '../shared/repair.js';
import type { CardApi, CardState, Library, Track } from '../shared/types.js';
import { askName, choose } from './ask.js';
import { Duplicates } from './duplicates.js';
import { showMenu, type MenuItem } from './menu.js';
import { Player, showArt } from './player.js';

declare global {
  interface Window { card: CardApi }
}

/** One line of the table: a song, or a playlist line whose file is missing. */
interface Row {
  /** Identifies the line for selection: the position in a playlist, or the song's path. */
  key: string;
  number: number | null;
  track: Track | null;
  fallback: string;
  /** A second or later copy of a song already in the playlist. */
  repeat: boolean;
  /** The song is in the playlist more than once, counting its first copy. */
  repeated: boolean;
}

type SortKey = 'title' | 'artist' | 'album' | 'duration';

/** One album or artist picked out of the library. */
type Browse = { kind: 'album' | 'artist'; key: string; label: string };

const SONGS = 'application/x-rockbox-songs';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const rowsElement = byId('rows');
const search = byId<HTMLInputElement>('search');
const addTo = byId<HTMLSelectElement>('add-to');
const player = new Player(() => markPlaying());

let library: Library | null = null;
let tracks = new Map<string, Track>();
/** Id of the open playlist, or null for the whole library. */
let view: string | null = null;
let browse: Browse | null = null;
/** Which of the three ways into the library is showing. */
let section: 'songs' | 'albums' | 'artists' | 'duplicates' = 'songs';
/** Where each grid was scrolled to, so that coming back lands in the same place. */
const gridScroll = { songs: 0, albums: 0, artists: 0, duplicates: 0 };
let repeatsOnly = false;
/** Library only: just the songs that no playlist holds. */
let looseOnly = false;
let sort: { key: SortKey; direction: 1 | -1 } | null = null;
let shown: Row[] = [];
let selected = new Set<string>();
/** Where a shift-click selection starts, as a position on screen. */
let anchor = 0;

// Edits live here until saved. Each change replaces the map, so undo is a stack of maps.
let drafts: ReadonlyMap<string, Draft> = new Map();
let history: ReadonlyMap<string, Draft>[] = [];
/** The card the edits belong to; unplugging and replugging it keeps them. */
let draftRoot = '';
let newCount = 0;
let notice = '';
let saving = false;

const clock = (seconds: number | null) =>
  seconds === null ? '' : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const songs = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const albumOrder = (a: Track, b: Track) =>
  compare(a.artist, b.artist) || compare(a.album, b.album) ||
  (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 0) - (b.trackNo ?? 0) || compare(a.title, b.title);

/** Every playlist as it would be after saving, deleted ones left out. */
function playlists(): Draft[] {
  const saved = (library?.playlists ?? []).map((p) => drafts.get(p.fileName) ?? draftOf(p));
  const added = [...drafts.values()].filter((d) => !d.original);
  return [...saved, ...added].filter((d) => !d.deleted).sort((a, b) => compare(a.name, b.name));
}

const openPlaylist = (): Draft | undefined => playlists().find((d) => d.id === view);

const changes = () => [...drafts.values()].filter(isChanged);

function edit(draft: Draft): void {
  const next = new Map(drafts);
  next.set(draft.id, draft);
  history.push(drafts);
  drafts = next;
  selected = new Set();
  notice = '';
  render();
}

const showingGrid = () => !view && !browse && (section === 'albums' || section === 'artists');
const showingDuplicates = () => !view && !browse && section === 'duplicates';

const duplicates = new Duplicates({
  library: () => library,
  play: (track) => player.play([track], 0),
  changed: () => {
    if (!showingDuplicates()) return;
    renderHeader();
    duplicates.render();
  },
  blocked: () =>
    changes().length ? 'Save or discard your playlist changes first.'
    : library && !library.canRemove ? 'Removing from this card is switched off.'
    : null,
  remove: async (choices) => {
    // Let go of any file that is about to be deleted.
    player.stop();
    const result = await window.card.removeDuplicates(choices);
    if (result.kind === 'cancelled') return;
    notice = result.kind === 'failed' ? `Not removed: ${result.message}`
      : result.backup ? `Removed. Playlist backup: ${result.backup}` : 'Removed.';
    duplicates.forget();
    render();
    void duplicates.check(() => window.card.findDuplicates());
  },
});

function groups(): Group[] {
  if (!library) return [];
  return section === 'albums' ? albumsOf(library.tracks) : artistsOf(library.tracks);
}

function tile(group: Group): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = section === 'artists' ? 'tile artist' : 'tile';
  button.title = `${group.name}\n${group.detail}`;
  const image = document.createElement('img');
  image.className = 'cover';
  image.alt = '';
  image.draggable = false;
  image.loading = 'lazy';
  showArt(image, group.path);
  const name = document.createElement('span');
  name.textContent = group.name;
  const detail = document.createElement('small');
  detail.textContent = group.detail;
  button.append(image, name, detail);
  const kind = section === 'albums' ? 'album' : 'artist';
  button.addEventListener('click', () => open(null, { kind, key: group.key, label: group.name }));
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    showMenu(groupMenu({ kind, key: group.key, label: group.name }), event.clientX, event.clientY);
  });
  return button;
}

/** An album's or artist's songs, in album order. */
const songsOf = (within: Browse): Track[] =>
  (library?.tracks ?? [])
    .filter((t) => (within.kind === 'album' ? albumKey(t) === within.key : isByArtist(t, within.key)))
    .sort(albumOrder);

function addItems(paths: string[]): MenuItem[] {
  return [
    { heading: paths.length > 1 ? `Add ${songs(paths.length)} to` : 'Add to' },
    ...playlists()
      .filter((d) => d.id !== view && !d.original?.readOnly)
      .map((d) => ({ label: d.name, run: () => void addToPlaylist(d.id, paths) })),
    { label: 'New playlist…', run: () => void newPlaylist(paths) },
  ];
}

function groupMenu(within: Browse): MenuItem[] {
  const all = songsOf(within);
  return [
    { label: 'Play', run: () => player.play(all, 0) },
    'line',
    ...addItems(all.map((t) => t.path)),
  ];
}

function renderGrid(words: string[]): void {
  const matching = groups().filter((g) => {
    // An artist's "2 albums" is not something to search for.
    const text = section === 'albums' ? `${g.name} ${g.detail}` : g.name;
    return words.every((word) => text.toLowerCase().includes(word));
  });
  byId('grid').replaceChildren(...matching.map(tile));
}

function viewRows(): Row[] {
  if (!library) return [];
  const playlist = openPlaylist();
  if (!playlist) {
    // An album reads in track order, an artist album by album, the library by title.
    let wanted = browse
      ? songsOf(browse)
      : [...library.tracks].sort((a, b) => compare(a.title, b.title) || albumOrder(a, b));
    if (looseOnly && !browse) {
      const held = new Set(playlists().flatMap((d) => d.entries.map((e) => e.path)));
      wanted = wanted.filter((t) => !held.has(t.path));
    }
    return wanted.map((track) => ({
      key: track.path, number: null, track, fallback: track.path, repeat: false, repeated: false,
    }));
  }
  const repeats = repeatPositions(playlist.entries);
  const repeatedSongs = new Set([...repeats].map((i) => playlist.entries[i]!.path ?? playlist.entries[i]!.raw));
  return playlist.entries.map((entry, index) => ({
    key: String(index),
    number: index + 1,
    track: (entry.path && tracks.get(entry.path)) || null,
    fallback: entry.raw,
    repeat: repeats.has(index),
    repeated: repeatedSongs.has(entry.path ?? entry.raw),
  }));
}

function sortRows(rows: Row[]): Row[] {
  if (!sort) return rows;
  const { key, direction } = sort;
  return [...rows].sort((a, b) => {
    if (key === 'duration') return direction * ((a.track?.duration ?? 0) - (b.track?.duration ?? 0));
    return direction * (compare(a.track?.[key] ?? '', b.track?.[key] ?? '') ||
      (a.track && b.track ? albumOrder(a.track, b.track) : 0));
  });
}

/** Dragging to reorder only makes sense when the screen shows the saved order, all of it. */
function canReorder(): boolean {
  const playlist = openPlaylist();
  return !!playlist && !playlist.original?.readOnly && !repeatsOnly && !search.value.trim() && !sort;
}

function artCell(track: Track | null): HTMLTableCellElement {
  const td = document.createElement('td');
  td.className = 'art';
  const image = document.createElement('img');
  image.className = 'cover';
  image.alt = '';
  image.draggable = false;
  // Only covers scrolled into view are read from the card.
  image.loading = 'lazy';
  showArt(image, track?.path ?? null);
  td.append(image);
  return td;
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
  const grid = showingGrid();
  const dupes = showingDuplicates();
  byId('grid').hidden = !grid || !library;
  byId('dupes').hidden = !dupes || !library;
  byId('scroller').hidden = grid || dupes || !library;
  search.hidden = dupes;
  if (dupes) {
    shown = [];
    rowsElement.replaceChildren();
    byId('grid').replaceChildren();
    duplicates.render();
    renderTools();
    return;
  }
  if (grid) {
    shown = [];
    rowsElement.replaceChildren();
    renderGrid(words);
    renderTools();
    return;
  }
  byId('grid').replaceChildren();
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
    tr.draggable = true;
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
      artCell(row.track),
      title,
      cell(row.track?.artist ?? ''),
      cell(row.track?.album ?? ''),
      cell(clock(row.track?.duration ?? null), 'time'),
    );
    return tr;
  }));
  markSelected();
  markPlaying();
}

/** Selected lines that are still on screen, in screen order. */
const selectedRows = () => shown.filter((r) => selected.has(r.key));

function markSelected(): void {
  for (const tr of rowsElement.children as HTMLCollectionOf<HTMLElement>) {
    tr.classList.toggle('chosen', selected.has(shown[Number(tr.dataset.index)]!.key));
  }
  renderTools();
}

function markPlaying(): void {
  const path = player.current?.path;
  for (const tr of rowsElement.children as HTMLCollectionOf<HTMLElement>) {
    tr.classList.toggle('playing', shown[Number(tr.dataset.index)]?.track?.path === path);
  }
}

function renderHeader(): void {
  const playlist = openPlaylist();
  const grid = showingGrid();
  const sectionName = { songs: 'Library', albums: 'Albums', artists: 'Artists', duplicates: 'Duplicates' }[section];
  byId('heading').textContent = playlist ? playlist.name : browse ? browse.label : sectionName;
  search.placeholder = !grid ? 'Search title, artist, album'
    : section === 'albums' ? 'Search album or artist' : 'Search artist';
  if (library && showingDuplicates()) {
    byId('summary').textContent = duplicates.summary();
    return;
  }
  if (library && grid) {
    const total = groups().length;
    byId('summary').textContent = `${total} ${total === 1 ? section.slice(0, -1) : section}`;
    return;
  }
  if (!library) {
    byId('summary').textContent = '';
    return;
  }
  const rows = viewRows();
  const repeats = rows.filter((r) => r.repeat).length;
  if (!repeats) repeatsOnly = false;
  const parts = [songs(rows.length)];
  const missing = rows.filter((r) => !r.track).length;
  if (repeats) parts.push(`${repeats} repeated`);
  if (missing) parts.push(`${missing} missing`);
  if (playlist?.original?.readOnly) parts.push('cannot be edited because it is not UTF-8 text');
  if (!playlist && browse) parts[0] += browse.kind === 'album' ? ' on this album' : ' by this artist';
  if (!playlist && !browse && looseOnly) parts[0] += ' not in any playlist,';
  if (!playlist && !browse) {
    const unreadable = library.tracks.filter((t) => !t.readable).length;
    if (unreadable) parts.push(`${unreadable} with unreadable tags`);
    parts[0] += ` on ${library.root}`;
  }
  byId('summary').textContent = parts.join(', ');
}

function renderTools(): void {
  const playlist = openPlaylist();
  const editable = !!playlist && !playlist.original?.readOnly;
  const count = selectedRows().length;
  byId('tools').hidden = !library || showingGrid() || showingDuplicates();

  const option = (value: string, text: string) => new Option(text, value);
  addTo.replaceChildren(
    option('', count ? `Add ${songs(count)} to…` : 'Add to playlist…'),
    ...playlists().filter((d) => d.id !== view && !d.original?.readOnly).map((d) => option(d.id, d.name)),
    option('new', 'New playlist…'),
  );
  addTo.disabled = !selectedRows().some((r) => r.track);

  const repeats = playlist ? repeatPositions(playlist.entries).size : 0;
  const show = (id: string, visible: boolean) => (byId(id).hidden = !visible);
  show('remove', editable);
  byId<HTMLButtonElement>('remove').disabled = !count;
  show('repeats', repeats > 0);
  byId('repeats').setAttribute('aria-pressed', String(repeatsOnly));
  show('remove-repeats', editable && repeats > 0);
  show('rename', editable);
  show('fix-missing', editable && playlist.entries.some((e) => e.path === null));
  show('loose', !playlist && !browse);
  byId('loose').setAttribute('aria-pressed', String(looseOnly));
  show('delete', !!playlist);
  byId('hint').textContent = !editable ? ''
    : canReorder() ? 'Drag songs to reorder.'
    : 'To reorder, turn off the search, filter and column sorting.';
}

function renderPending(): void {
  const pending = changes();
  const unsaved = pending.length > 0;
  window.card.setUnsaved(unsaved);
  byId('pending').hidden = !unsaved && !notice;
  const blocked = library && !library.canSave;
  byId('pending-text').textContent = !unsaved ? notice
    : `${notice ? `${notice} ` : ''}Not saved yet: ${pending.map(describe).join('; ')}.${
      blocked ? ' Saving to this card is switched off.' : ''}`;
  byId('undo').hidden = !history.length;
  byId('discard').hidden = !unsaved;
  byId('save').hidden = !unsaved;
  byId<HTMLButtonElement>('save').disabled = !library?.canSave || saving;
}

function renderSidebar(): void {
  const current = view ? null : browse ? (browse.kind === 'album' ? 'albums' : 'artists') : section;
  for (const [id, name] of [['nav-library', 'songs'], ['nav-albums', 'albums'], ['nav-artists', 'artists'], ['nav-duplicates', 'duplicates']] as const) {
    byId(id).classList.toggle('active', current === name);
  }
  byId('new-playlist').hidden = !library;
  byId('playlists').replaceChildren(...(library ? playlists() : []).map((playlist) => {
    const button = document.createElement('button');
    button.className = 'nav';
    button.dataset.id = playlist.id;
    button.classList.toggle('active', playlist.id === view);
    button.classList.toggle('changed', isChanged(playlist));
    const name = document.createElement('span');
    name.textContent = playlist.name;
    const count = document.createElement('small');
    count.textContent = String(playlist.entries.length);
    button.append(name, count);
    button.addEventListener('click', () => open(playlist.id, null, 'songs'));
    return button;
  }));
}

function render(): void {
  if (view && library && !openPlaylist()) view = null;
  renderSidebar();
  renderHeader();
  renderRows();
  renderPending();
}

function open(next: string | null, within: Browse | null = null, into: typeof section = section): void {
  if (showingGrid()) gridScroll[section] = byId('grid').scrollTop;
  view = next;
  browse = within;
  section = into;
  sort = null;
  repeatsOnly = false;
  looseOnly = false;
  selected = new Set();
  search.value = '';
  byId('scroller').scrollTop = 0;
  render();
  byId('grid').scrollTop = gridScroll[section];
}

function discardAll(): void {
  drafts = new Map();
  history = [];
  selected = new Set();
}

function showState(state: CardState): void {
  const message = byId('message');
  if (state.kind === 'ready') {
    if (draftRoot !== state.library.root) {
      discardAll();
      notice = '';
      draftRoot = state.library.root;
    }
    if (library?.root !== state.library.root) {
      duplicates.forget();
    }
    library = state.library;
    tracks = new Map(library.tracks.map((t) => [t.path, t]));
    message.textContent = '';
  } else {
    library = null;
    tracks = new Map();
    duplicates.forget();
    player.stop();
    message.textContent =
      state.kind === 'loading' ? `Reading ${state.root} … ${state.done} of ${state.total || '?'} songs`
      : state.kind === 'error' ? state.message
      : state.ejected ? 'Ejected. You can unplug the player now.'
      : 'No player found. Plug it in and choose USB mass storage, or use "Choose folder…".';
  }
  byId('eject').hidden = !library?.canEject;
  void showSpace();
  render();
}

const takenNames = (except?: string) => playlists().filter((d) => d.id !== except).map((d) => d.name);

async function newPlaylist(paths: string[] = []): Promise<void> {
  if (!library) return;
  const name = await askName('Name of the new playlist', '', 'Create', (v) => nameProblem(v, takenNames()));
  if (name === null || !library) return;
  const id = `new:${++newCount}`;
  const entries = addSongs([], paths, linePrefix(library.playlists));
  edit({ id, original: null, name, entries, deleted: false });
  // Stay put when filling the playlist from a selection; open it when it starts empty.
  if (!paths.length) open(id);
}

async function addToPlaylist(id: string, paths: string[]): Promise<void> {
  const draft = playlists().find((d) => d.id === id);
  if (!draft || !library || draft.original?.readOnly || !paths.length) return;
  // A song picked twice in the same go is a repeat too.
  const unique = [...new Set(paths)];
  const held = alreadyIn(draft.entries, unique);
  let adding = paths;
  if (held.length || unique.length < paths.length) {
    const one = held.length === 1 ? tracks.get(held[0]!)?.title : undefined;
    const text = one ? `"${one}" is already in "${draft.name}".`
      : held.length ? `${songs(held.length)} you picked ${held.length === 1 ? 'is' : 'are'} already in "${draft.name}".`
      : 'You picked the same song more than once.';
    const choice = await choose(text, ['Skip repeats', 'Add anyway', 'Cancel']);
    if (choice !== 0 && choice !== 1) return;
    if (choice === 0) adding = unique.filter((p) => !held.includes(p));
  }
  if (!adding.length) {
    notice = 'Nothing new to add.';
    renderPending();
    return;
  }
  edit({ ...draft, entries: addSongs(draft.entries, adding, linePrefix(library.playlists)) });
}

const selectedPaths = () => selectedRows().flatMap((r) => (r.track ? [r.track.path] : []));

function removeSelected(): void {
  const draft = openPlaylist();
  if (!draft || draft.original?.readOnly) return;
  const positions = new Set(selectedRows().map((r) => Number(r.key)));
  if (positions.size) edit({ ...draft, entries: removeAt(draft.entries, positions) });
}

function replace(draft: Draft, paths: ReadonlyMap<number, string>): void {
  if (library) edit({ ...draft, entries: replaceAt(draft.entries, paths, linePrefix(library.playlists)) });
}

/** Points missing lines at the songs they evidently meant, after showing which. */
async function fixMissing(): Promise<void> {
  const draft = openPlaylist();
  if (!draft || !library || draft.original?.readOnly) return;
  const found = repairs(draft.entries, library.tracks);
  const missing = draft.entries.filter((e) => e.path === null).length;
  const rest = missing - found.size;
  const unmatched = rest
    ? `${songs(rest)} could not be matched. Right-click one to choose a replacement, if there is a likely one.`
    : '';
  if (!found.size) {
    notice = unmatched;
    renderPending();
    return;
  }
  const listed = [...found].slice(0, 8).map(([i, match]) => `${draft.entries[i]!.raw}\n    becomes ${match.path}`);
  if (found.size > listed.length) listed.push(`and ${found.size - listed.length} more`);
  const text = [`Replace ${found.size} missing ${found.size === 1 ? 'song' : 'songs'}?`, ...listed, unmatched];
  if ((await choose(text.filter(Boolean).join('\n'), ['Replace', 'Cancel'])) !== 0) return;
  replace(draft, new Map([...found].map(([i, match]) => [i, match.path])));
}

async function ejectCard(): Promise<void> {
  if (changes().length) {
    notice = 'Save or discard your playlist changes first.';
    renderPending();
    return;
  }
  // Let go of the file that is playing.
  player.stop();
  const button = byId<HTMLButtonElement>('eject');
  button.disabled = true;
  button.textContent = 'Ejecting…';
  const problem = await window.card.eject();
  button.disabled = false;
  button.textContent = 'Eject';
  if (problem) {
    notice = `Not ejected: ${problem}`;
    renderPending();
  }
}

async function showSpace(): Promise<void> {
  const space = library ? await window.card.getSpace() : null;
  const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
  byId('space').textContent = space ? `${gb(space.free)} GB free of ${gb(space.total)} GB` : '';
}

async function save(): Promise<void> {
  const pending = changes();
  if (!pending.length || saving) return;
  saving = true;
  renderPending();
  const openName = openPlaylist()?.name;
  const result = await window.card.save(pending.map(toChange), pending.map(describe));
  saving = false;
  if (result.kind === 'saved') {
    discardAll();
    notice = result.backup ? `Saved. Backup: ${result.backup}` : 'Saved.';
    // A renamed or new playlist now has a new file name.
    view = playlists().find((d) => d.name === openName)?.id ?? null;
  } else if (result.kind === 'failed') {
    notice = `Not saved: ${result.message}`;
  }
  render();
}

byId('nav-library').addEventListener('click', () => open(null, null, 'songs'));
byId('nav-albums').addEventListener('click', () => open(null, null, 'albums'));
byId('nav-artists').addEventListener('click', () => open(null, null, 'artists'));
byId('nav-duplicates').addEventListener('click', () => {
  notice = '';
  open(null, null, 'duplicates');
  void duplicates.check(() => window.card.findDuplicates());
});
byId('new-playlist').addEventListener('click', () => void newPlaylist());
byId('rescan').addEventListener('click', () => void window.card.rescan());
byId('choose').addEventListener('click', () => void window.card.chooseFolder());
search.addEventListener('input', renderRows);
byId('repeats').addEventListener('click', () => {
  repeatsOnly = !repeatsOnly;
  sort = null;
  selected = new Set();
  byId('scroller').scrollTop = 0;
  render();
});
byId('remove').addEventListener('click', removeSelected);
byId('fix-missing').addEventListener('click', () => void fixMissing());
byId('eject').addEventListener('click', () => void ejectCard());
byId('loose').addEventListener('click', () => {
  looseOnly = !looseOnly;
  selected = new Set();
  byId('scroller').scrollTop = 0;
  render();
});
byId('remove-repeats').addEventListener('click', () => {
  const draft = openPlaylist();
  if (draft) edit({ ...draft, entries: removeRepeats(draft.entries) });
});
byId('rename').addEventListener('click', async () => {
  const draft = openPlaylist();
  if (!draft) return;
  const name = await askName('New name', draft.name, 'Rename', (v) =>
    v === draft.name ? null : nameProblem(v, takenNames(draft.id)));
  if (name !== null && name !== draft.name) edit({ ...draft, name });
});
byId('delete').addEventListener('click', async () => {
  const draft = openPlaylist();
  if (!draft) return;
  const text = `Delete the playlist "${draft.name}"?\nThe songs stay on the card.`;
  if ((await choose(text, ['Delete', 'Cancel'])) === 0) edit({ ...draft, deleted: true });
});
addTo.addEventListener('change', () => {
  const id = addTo.value;
  const paths = selectedPaths();
  addTo.value = '';
  if (id === 'new') void newPlaylist(paths);
  else if (id) void addToPlaylist(id, paths);
});
byId('undo').addEventListener('click', () => {
  drafts = history.pop() ?? drafts;
  selected = new Set();
  notice = '';
  render();
});
byId('discard').addEventListener('click', async () => {
  if ((await choose('Discard all unsaved playlist changes?', ['Discard', 'Cancel'])) !== 0) return;
  discardAll();
  notice = '';
  render();
});
byId('save').addEventListener('click', () => void save());

for (const th of document.querySelectorAll<HTMLElement>('th[data-sort]')) {
  th.addEventListener('click', () => {
    const key = th.dataset.sort as SortKey;
    // Up, then down, then back to the list's own order.
    sort = sort?.key !== key ? { key, direction: 1 } : sort.direction === 1 ? { key, direction: -1 } : null;
    renderRows();
  });
}

const rowIndex = (event: Event): number | null => {
  const tr = (event.target as HTMLElement).closest('tr');
  return tr?.dataset.index === undefined ? null : Number(tr.dataset.index);
};

// Click selects one line, Ctrl (or Cmd) adds or removes one, Shift selects a run.
rowsElement.addEventListener('click', (event) => {
  const index = rowIndex(event);
  if (index === null) return;
  const key = shown[index]!.key;
  if (event.shiftKey) {
    const [from, to] = [Math.min(anchor, index), Math.max(anchor, index)];
    selected = new Set(shown.slice(from, to + 1).map((r) => r.key));
  } else {
    if (event.ctrlKey || event.metaKey) {
      if (!selected.delete(key)) selected.add(key);
    } else {
      selected = new Set([key]);
    }
    anchor = index;
  }
  markSelected();
});

// Playing from a row queues everything on screen, in the order shown.
rowsElement.addEventListener('dblclick', (event) => {
  const index = rowIndex(event);
  const row = index === null ? undefined : shown[index];
  if (!row?.track) return;
  const playable = shown.filter((r) => r.track);
  player.play(playable.map((r) => r.track!), playable.indexOf(row));
});

function menuFor(row: Row): MenuItem[] {
  const { track } = row;
  const items: MenuItem[] = [];
  if (track) {
    items.push(
      { label: 'Play', run: () => {
        const playable = shown.filter((r) => r.track);
        player.play(playable.map((r) => r.track!), playable.indexOf(row));
      } },
    );
    if (track.album) {
      // A self-titled album would otherwise read the same as the artist below it.
      const selfTitled = track.album === track.artist || track.album === track.albumArtist;
      items.push({
        label: `Go to ${track.album}${selfTitled ? ' (album)' : ''}`,
        run: () => open(null, { kind: 'album', key: albumKey(track), label: track.album }),
      });
    }
    // The song's artist and, for a guest on someone else's album, the album's artist too.
    for (const name of new Set([track.artist, track.albumArtist])) {
      if (name) items.push({ label: `Go to ${name}`, run: () => open(null, { kind: 'artist', key: name, label: name }) });
    }
    const paths = selectedPaths();
    items.push('line', ...addItems(paths));
  }
  const playlist = openPlaylist();
  if (playlist && !playlist.original?.readOnly) {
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

rowsElement.addEventListener('contextmenu', (event) => {
  const index = rowIndex(event);
  if (index === null) return;
  event.preventDefault();
  const row = shown[index]!;
  // Right-clicking outside the selection moves the selection there.
  if (!selected.has(row.key)) {
    selected = new Set([row.key]);
    anchor = index;
    markSelected();
  }
  showMenu(menuFor(row), event.clientX, event.clientY);
});

document.addEventListener('keydown', (event) => {
  if ((event.target as Element).closest('input, select, dialog')) return;
  // Mac keyboards send Backspace for their delete key.
  if (event.key === 'Delete' || event.key === 'Backspace') removeSelected();
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    selected = new Set(shown.map((r) => r.key));
    markSelected();
  }
});

// Dragging: onto a playlist's name to add songs, or within a playlist to reorder.
rowsElement.addEventListener('dragstart', (event) => {
  const index = rowIndex(event);
  if (index === null || !event.dataTransfer) return;
  if (!selected.has(shown[index]!.key)) {
    selected = new Set([shown[index]!.key]);
    anchor = index;
    markSelected();
  }
  event.dataTransfer.setData(SONGS, JSON.stringify(selectedPaths()));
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
  const usable = button && button.dataset.id !== view && event.dataTransfer?.types.includes(SONGS);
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
