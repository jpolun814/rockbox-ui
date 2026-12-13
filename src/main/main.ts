import { createHash } from 'node:crypto';
import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, protocol, shell } from 'electron';
import { mkdir, readFile, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { backupFolder, planBackup, runBackup } from '../core/backup.js';
import { applyChanges, findChanges, loadTracks, saveTracks } from '../core/cache.js';
import { cardFile, MARKS, writeCardFile } from '../core/card-files.js';
import { findDuplicates } from '../core/duplicates.js';
import { eject } from '../core/eject.js';
import { findCard, isCard } from '../core/find-card.js';
import { AUTOUPDATE, LOGGING, RECORDING, setRating, turnOn } from '../core/history.js';
import { readPlays } from '../core/playlog.js';
import { checkCovers, folderPicture, folders } from '../core/covers.js';
import { GAIN_NAMES } from '../core/edits.js';
import { measuredHere } from '../core/measure.js';
import { invert, writeSplices } from '../core/splice.js';
import { planTags, readMeta, type FileChange } from '../core/tags.js';
import { assemble, knownPaths, readLibrary, readPlaylists, readTrack } from '../core/library.js';
import { renamedPath, renameSong } from '../core/rename.js';
import { planRemoval, removeDuplicates, restoreRemoval } from '../core/remove.js';
import { savePlaylists } from '../core/save.js';
import { bitmap, cardFonts, cardThemes, fontBytes, openTheme, saveTheme } from '../core/theme.js';
import { decodePlaylist, exportText, matchEntries } from '../core/transfer.js';
import { albumKey } from '../shared/browse.js';
import { canTag } from '../shared/formats.js';
import type { Loudness } from '../shared/loudness.js';
import type { Design } from '../shared/theme.js';
import type { BackupState, BulkResult, CardState, DuplicateChoice, ImportedEntry, PlaylistChange, SaveResult, SongEdit, Track, UndoResult } from '../shared/types.js';
import { coverFor, forgetCovers, hasOwnCover, loadOwnCovers, prepareCover, setOwnCovers } from './art.js';
import { serveAudio } from './serve-audio.js';
import { Smart } from './smart.js';
import { takeUpdate, updateState, watchForUpdates } from './update.js';

const here = fileURLToPath(new URL('.', import.meta.url));
// Lets tests (and anyone without the player handy) point the app at a folder.
const forcedRoot = process.env.ROCKBOX_UI_CARD ?? null;
// A separate profile, so a practice card and the real one can be open side by side.
if (forcedRoot) app.setPath('userData', `${app.getPath('userData')}-practice`);

protocol.registerSchemesAsPrivileged([
  { scheme: 'card', privileges: { stream: true, supportFetchAPI: true, standard: true, secure: true, corsEnabled: true } },
]);

let window: BrowserWindow | null = null;
let state: CardState = { kind: 'none' };
let chosenRoot: string | null = forcedRoot;
let loading = false;
let unsaved = false;
/** Reading the whole card, or letting go of it: no time for anything else. */
let scanning = false;
let ejecting = false;
/** Settles once a card shown from the saved copy has been compared with what is on it. */
let checked: Promise<unknown> = Promise.resolve();
let checking = false;

const smart = new Smart({
  card: () => (state.kind === 'ready' ? state.library : null),
  busy: () =>
    ejecting ? 'for the card to be ejected'
    : backingUp ? 'for the backup to finish'
    : checking ? 'for the card to be checked'
    : fixing ? 'for the covers to be fixed'
    // With a moment's grace between one song and the next.
    : measuring || Date.now() - measuredAt < 10_000 ? 'for the volume to be measured'
    : scanning ? 'for the duplicate check to finish'
    : powerMonitor.isOnBatteryPower() ? 'for the computer to be plugged in'
    : null,
  mayWrite: () => !backingUp,
  changed: (next) => window?.webContents.send('smart:changed', next),
});

function publish(next: CardState): void {
  state = next;
  window?.webContents.send('card:state', state);
  if (next.kind === 'ready') remember(next.library.root, next.library.tracks);
}

/** Writes to the card in turn with everything else, and not while it is being copied. */
function writeCard(job: () => Promise<unknown>): void {
  void inTurn(async () => {
    if (!backingUp) await job();
  }).catch(() => {});
}

/** Keeps the card's list of songs up with what is shown. Losing it only costs a slower start. */
function remember(root: string, tracks: readonly Track[]): void {
  writeCard(() => saveTracks(root, tracks));
}

const currentRoot = (): string | null => (state.kind === 'ready' ? state.library.root : null);

/** Reads what has changed on a card shown from the saved copy, and shows that too. */
async function check(root: string): Promise<void> {
  if (state.kind !== 'ready' || state.library.root !== root) return;
  const changes = await findChanges(root, state.library.tracks);
  // A card pulled out halfway would seem to have lost its songs.
  if (!changes.read.length && !changes.gone.length) return;
  if (!(await isCard(root)) || currentRoot() !== root || state.kind !== 'ready') return;
  forgetCovers();
  publish({ kind: 'ready', library: await assemble(root, applyChanges(state.library.tracks, changes)) });
}

async function load(root: string, fresh = false): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    await loadOwnCovers(root);
    const saved = fresh ? null : await loadTracks(root);
    if (saved) {
      publish({ kind: 'ready', library: await assemble(root, saved) });
      checking = true;
      checked = inTurn(() => check(root))
        // The list stays as saved; Rescan reads the card again.
        .catch(() => {})
        .finally(() => (checking = false));
    } else {
      let shown = 0;
      publish({ kind: 'loading', root, done: 0, total: 0 });
      const library = await readLibrary(root, (done, total) => {
        if (done - shown >= 25 || done === total) {
          shown = done;
          publish({ kind: 'loading', root, done, total });
        }
      });
      publish({ kind: 'ready', library });
    }
    smart.start();
  } catch (error) {
    publish({ kind: 'error', message: `Could not read ${root}: ${(error as Error).message}` });
  } finally {
    loading = false;
  }
}

/** Notices the card arriving or leaving, so what is on screen matches what is plugged in. */
async function watchCard(): Promise<void> {
  if (!loading && !ejecting) {
    const root = currentRoot();
    if (root && !(await isCard(root))) publish({ kind: 'none' });
    if (state.kind === 'none') {
      // When started on a particular folder, never wander off to a real card.
      const found = chosenRoot && (await isCard(chosenRoot)) ? chosenRoot : forcedRoot ? null : await findCard();
      if (found) await load(found);
    }
  }
  setTimeout(watchCard, 2000);
}

async function save(changes: PlaylistChange[]): Promise<SaveResult> {
  if (state.kind !== 'ready') return { kind: 'failed', message: 'The card is not connected.' };
  const { library } = state;
  let result: SaveResult;
  try {
    const backup = await savePlaylists(
      join(library.root, library.playlistFolder),
      changes,
      join(app.getPath('userData'), 'playlist-backups', stampNow()),
    );
    result = { kind: 'saved', backup };
  } catch (error) {
    result = { kind: 'failed', message: (error as Error).message };
  }
  // Show what is really on the card now, without rereading every song.
  await reshow(library.root, library.tracks);
  return result;
}

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-');

/**
 * Publishes these songs with the playlists read again. Only the songs named in
 * `doubtful` are looked for, and left out if gone: checking them all is slow on a card.
 */
async function reshow(root: string, songs: readonly Track[], doubtful: readonly string[] = []): Promise<void> {
  if (state.kind !== 'ready') return;
  const { library } = state;
  try {
    const gone = new Set<string>();
    for (const path of doubtful) {
      if (!(await stat(join(root, path)).then(() => true, () => false))) gone.add(path);
    }
    const tracks = songs.filter((t) => !gone.has(t.path));
    const playlists = await readPlaylists(root, library.playlistFolder, knownPaths(tracks.map((t) => t.path)));
    publish({ kind: 'ready', library: { ...library, tracks, playlists } });
  } catch {
    publish({ kind: 'none' });
  }
}

/** How to take back the last removal or edit, while that can still be done. */
let lastChange: { root: string; undo: () => Promise<string[]> } | null = null;

async function remove(choices: DuplicateChoice[]): Promise<SaveResult | { kind: 'cancelled' }> {
  if (state.kind !== 'ready') return { kind: 'failed', message: 'The card is not connected.' };
  const { library } = state;
  const { root } = library;
  let result: SaveResult;
  let planned: string[] = [];
  try {
    const stamp = stampNow();
    const { files } = await planRemoval(root, choices);
    const count = `${files.length} extra ${files.length === 1 ? 'copy' : 'copies'}`;
    const answer = await dialog.showMessageBox(window!, {
      message: `Remove ${count} from the card?`,
      detail: 'One copy of each song stays. You can undo this.',
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (answer.response !== 0) return { kind: 'cancelled' };
    // Checked again, as the card may have changed while the question was open.
    const plan = await planRemoval(root, choices);
    planned = plan.files;
    const { removal, problem } = await removeDuplicates(
      root,
      plan,
      join(app.getPath('userData'), 'playlist-backups', stamp),
      join(app.getPath('userData'), 'removed-songs', stamp),
    );
    const gone = library.tracks.filter((t) => plan.files.includes(t.path));
    lastChange = {
      root,
      undo: async () => {
        const { changed } = await restoreRemoval(root, removal);
        if (state.kind === 'ready') {
          const paths = new Set(state.library.tracks.map((t) => t.path));
          const back = gone.filter((t) => !paths.has(t.path));
          await reshow(root, [...state.library.tracks, ...back], back.map((t) => t.path));
        }
        return changed;
      },
    };
    result = problem ? { kind: 'failed', message: problem } : { kind: 'saved', backup: removal.folder };
  } catch (error) {
    result = { kind: 'failed', message: (error as Error).message };
  }
  // Show what is really on the card now.
  await reshow(root, library.tracks, planned);
  return result;
}

async function undo(): Promise<UndoResult> {
  if (state.kind !== 'ready' || ejecting) return { kind: 'failed', message: 'The card is not connected.' };
  if (fixing) return { kind: 'failed', message: 'Wait for the covers to be fixed, or stop that first.' };
  if (lastChange?.root !== state.library.root) return { kind: 'failed', message: 'There is nothing to undo.' };
  if (backingUp) return { kind: 'failed', message: 'Wait for the backup to finish, or stop it first.' };
  try {
    const changed = await lastChange.undo();
    lastChange = null;
    return { kind: 'restored', changed };
  } catch (error) {
    return { kind: 'failed', message: (error as Error).message };
  }
}

let artVersion = 0;

/** Reads changed songs again, under their new paths if `renamed`. The rest stay as they were. */
async function reread(root: string, paths: readonly string[], renamed: ReadonlyMap<string, string> = new Map()): Promise<void> {
  if (state.kind !== 'ready') return;
  const changed = new Set(paths);
  const tracks: Track[] = [];
  const moved: { from: string; to: string; was: number; size: number }[] = [];
  for (const track of state.library.tracks) {
    if (!changed.has(track.path)) {
      tracks.push(track);
      continue;
    }
    const read = await readTrack(root, renamed.get(track.path) ?? track.path);
    tracks.push(track.history ? { ...read, history: track.history } : read);
    moved.push({ from: track.path, to: read.path, was: track.size, size: read.size });
  }
  // The sound is as it was, so what smart playlists heard still holds.
  await smart.changed(moved);
  forgetCovers();
  state = { kind: 'ready', library: { ...state.library, artVersion: ++artVersion } };
  await reshow(root, tracks, [...renamed.values()]);
}

/** Songs that are only part of their album keep their own picture apart from the others. */
async function markCovers(paths: readonly string[]): Promise<void> {
  if (state.kind !== 'ready') return;
  const chosen = new Set(paths);
  const { tracks } = state.library;
  const albums = new Set(tracks.filter((t) => chosen.has(t.path)).map(albumKey));
  const whole = tracks.filter((t) => albums.has(albumKey(t))).every((t) => chosen.has(t.path));
  await setOwnCovers(whole ? [] : paths, whole ? paths : []);
}

async function editSongs({ paths, tags, other = {}, cover, name }: SongEdit): Promise<SaveResult> {
  if (state.kind !== 'ready' || ejecting) return { kind: 'failed', message: 'The card is not connected.' };
  if (backingUp) return { kind: 'failed', message: 'Wait for the backup to finish, or stop it first.' };
  if (scanning) return { kind: 'failed', message: 'Wait for the duplicate check to finish.' };
  if (fixing) return { kind: 'failed', message: 'Wait for the covers to be fixed, or stop that first.' };
  const { library } = state;
  const { root } = library;
  const known = new Set(library.tracks.map((t) => t.path));
  if (!paths.length || !paths.every((p) => known.has(p)) || (name !== undefined && paths.length !== 1)) {
    return { kind: 'failed', message: 'Those songs are no longer on the card.' };
  }
  const folder = join(app.getPath('userData'), 'edited-songs', stampNow());
  const written: FileChange[] = [];
  let newPath: string | null = null;
  let problem: string | null = null;
  try {
    const picture = cover ? prepareCover(Buffer.from(cover)) : cover;
    const target = name === undefined ? null : renamedPath(paths[0]!, name);
    // Every file is worked out before the first is written, so a bad one stops them all.
    const planned: FileChange[] = [];
    if (Object.keys(tags).length || Object.keys(other).length || picture !== undefined) {
      for (const path of paths) {
        const change = await planTags(root, path, { tags, other, ...(picture === undefined ? {} : { picture }) });
        if (change) planned.push(change);
      }
    }
    for (const change of planned) {
      // The old description is kept on the computer as well as in memory.
      const copy = join(folder, `${change.path}.original-tags`);
      await mkdir(dirname(copy), { recursive: true });
      await writeFile(copy, Buffer.concat(change.splices.map((s) => s.from)));
      await writeSplices(root, change.path, change.splices);
      written.push(change);
    }
    if (target && target !== paths[0]) {
      await renameSong(root, paths[0]!, target, folder);
      newPath = target;
    }
  } catch (error) {
    problem = (error as Error).message;
  }

  if (written.length || newPath) {
    const covered = cover !== undefined ? written.map((c) => c.path) : [];
    const before = covered.filter(hasOwnCover);
    if (covered.length) await markCovers(covered);
    const renamed = new Map<string, string>(newPath ? [[paths[0]!, newPath]] : []);
    if (newPath && hasOwnCover(paths[0]!)) await setOwnCovers([newPath], [paths[0]!]);
    lastChange = {
      root,
      undo: async () => {
        if (newPath) {
          await renameSong(root, newPath, paths[0]!, join(folder, 'undo'));
          if (hasOwnCover(newPath)) await setOwnCovers([paths[0]!], [newPath]);
        }
        for (const { path, splices } of written) await writeSplices(root, path, invert(splices));
        if (covered.length) await setOwnCovers(before, covered);
        const current = newPath ? [newPath] : written.map((c) => c.path);
        await reread(root, current, new Map(newPath ? [[newPath, paths[0]!]] : []));
        return [];
      },
    };
    await reread(root, paths, renamed);
  }
  const done = written.length > 0 || newPath !== null;
  if (problem) return { kind: 'failed', message: problem, undoable: done };
  return { kind: 'saved', backup: done ? folder : null };
}

/** Set while covers are being fixed, which can take a while; aborting stops after the song in hand. */
let fixing: AbortController | null = null;

/** Those of these songs that are on the card and can be written now. */
function writable(paths: readonly string[]): { root: string; paths: string[] } {
  if (state.kind !== 'ready' || ejecting) throw new Error('The card is not connected.');
  if (backingUp) throw new Error('Wait for the backup to finish, or stop it first.');
  if (scanning) throw new Error('Wait for the duplicate check to finish.');
  const known = new Set(state.library.tracks.map((t) => t.path));
  return { root: state.library.root, paths: paths.filter((p) => known.has(p) && canTag(p)) };
}

/**
 * Gives each of these songs a cover the player can show, made from the one it has or the
 * picture in its folder. What each had is kept on the computer, once however many share it.
 */
async function fixCovers(asked: readonly string[]): Promise<BulkResult> {
  if (fixing) throw new Error('Covers are already being fixed.');
  const { root, paths } = writable(asked);
  const folder = join(app.getPath('userData'), 'edited-songs', stampNow(), 'covers');
  const done: { path: string; was: string | null }[] = [];
  const failed: string[] = [];
  const list = folders(root);
  const prepared = new Map<string, ReturnType<typeof prepareCover>>();
  fixing = new AbortController();
  try {
    let count = 0;
    for (const path of paths) {
      if (fixing.signal.aborted) break;
      try {
        const { shown } = await readMeta(root, path);
        const beside = shown ? null : await folderPicture(list, path);
        const source = shown?.data ?? (beside ? await readFile(join(root, beside)) : null);
        if (!source) throw new Error('there is no picture to use');
        const key = createHash('sha1').update(source).digest('hex');
        const picture = prepared.get(key) ?? prepareCover(source);
        prepared.set(key, picture);
        const change = await planTags(root, path, { shown: picture });
        if (change) {
          let was: string | null = null;
          if (shown) {
            was = join(folder, createHash('sha1').update(shown.item).digest('hex'));
            await mkdir(folder, { recursive: true });
            await writeFile(was, shown.item);
          }
          await writeSplices(root, path, change.splices);
          done.push({ path, was });
        }
      } catch (error) {
        failed.push(`${path}: ${(error as Error).message}`);
      }
      window?.webContents.send('covers:progress', ++count, paths.length);
    }
  } finally {
    fixing = null;
  }
  if (done.length) {
    lastChange = {
      root,
      undo: async () => {
        for (const { path, was } of done) {
          const change = await planTags(root, path, { shown: was ? { item: await readFile(was) } : null });
          if (change) await writeSplices(root, path, change.splices);
        }
        await reread(root, done.map((d) => d.path));
        return [];
      },
    };
    await reread(root, done.map((d) => d.path));
  }
  return { changed: done.length, failed };
}

/** The volume information written in the current run, as each song had it before. */
let gainRun: { id: number; root: string; before: Map<string, Record<string, string[]>> } | null = null;

async function writeGain(id: number, songs: readonly { path: string; tags: Record<string, string[]> }[]): Promise<BulkResult> {
  if (fixing) throw new Error('Wait for the covers to be fixed, or stop that first.');
  const { root, paths } = writable(songs.map((s) => s.path));
  const allowed = new Set(paths);
  if (gainRun?.id !== id || gainRun.root !== root) gainRun = { id, root, before: new Map() };
  const { before } = gainRun;
  const written: string[] = [];
  const failed: string[] = [];
  for (const { path, tags } of songs) {
    if (!allowed.has(path)) continue;
    try {
      // Nothing but volume information is written this way.
      const wanted = Object.fromEntries(GAIN_NAMES.map((name) => [name, tags[name] ?? []]));
      const { other } = await readMeta(root, path);
      const had = Object.fromEntries(GAIN_NAMES.map((name) => [name, other.filter(([n]) => n === name).map(([, v]) => v)]));
      const change = await planTags(root, path, { other: wanted });
      if (!change) continue;
      await writeSplices(root, path, change.splices);
      written.push(path);
      if (!before.has(path)) before.set(path, had);
    } catch (error) {
      failed.push(`${path}: ${(error as Error).message}`);
    }
  }
  if (before.size) {
    lastChange = {
      root,
      undo: async () => {
        for (const [path, other] of before) {
          const change = await planTags(root, path, { other });
          if (change) await writeSplices(root, path, change.splices);
        }
        await reread(root, [...before.keys()]);
        gainRun = null;
        return [];
      },
    };
  }
  if (written.length) await reread(root, written);
  return { changed: written.length, failed };
}

/** How loud a song is, or null for a format the screen has to decode. */
function measureSong(path: string): Promise<Loudness> | null {
  if (state.kind !== 'ready' || ejecting) throw new Error('The card is not connected.');
  const { root, tracks } = state.library;
  if (!tracks.some((t) => t.path === path)) throw new Error('That song is no longer on the card.');
  if (!measuredHere(path)) return null;
  measuring++;
  return new Promise<Loudness>((done, fail) => {
    const worker = new Worker(new URL('./measure-worker.js', import.meta.url), { workerData: join(root, path) });
    worker.once('message', done);
    worker.once('error', fail);
    // Does nothing once an answer or an error has arrived.
    worker.once('exit', () => fail(new Error('the measuring stopped')));
  }).finally(() => {
    measuring--;
    measuredAt = Date.now();
  });
}

/** Songs being measured, and when the last one was done. */
let measuring = 0;
let measuredAt = 0;

/** One thing writes to the card at a time, as ratings and renames share the database. */
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const result = rating.then(job);
  rating = result.then(() => {}, () => {});
  return result;
}

async function ejectCard(): Promise<string | null> {
  if (state.kind !== 'ready' || ejecting) return 'The card is not connected.';
  if (scanning) return 'Wait for the duplicate check to finish.';
  if (fixing) return 'Wait for the covers to be fixed, or stop that first.';
  if (measuring) return 'Wait for the volume to be measured, or stop that first.';
  if (backingUp) return 'Wait for the backup to finish, or stop it first.';
  ejecting = true;
  try {
    await checked;
    await rating;
    await smart.stop();
    await eject(state.library.root);
    forgetCovers();
    publish({ kind: 'none', ejected: true });
    return null;
  } catch (error) {
    return (error as Error).message;
  } finally {
    ejecting = false;
    // Carries on if the card would not leave.
    smart.start();
  }
}

const PLAYLIST_FILES = [{ name: 'Playlists', extensions: ['m3u8', 'm3u'] }];

/** Writes a copy of a playlist wherever the user picks on the computer. */
async function exportPlaylist(name: string, entries: ImportedEntry[]): Promise<string | null> {
  if (state.kind !== 'ready') return null;
  const { root, tracks } = state.library;
  const result = await dialog.showSaveDialog(window!, {
    title: 'Export playlist',
    defaultPath: join(app.getPath('documents'), `${name}.m3u8`),
    filters: PLAYLIST_FILES,
  });
  if (result.canceled || !result.filePath) return null;
  // Only ever a playlist file, so this can never write over music.
  const target = /\.m3u8?$/i.test(extname(result.filePath)) ? result.filePath : `${result.filePath}.m3u8`;
  const fromCard = relative(root, target);
  if (!fromCard.startsWith('..') && !isAbsolute(fromCard)) {
    await dialog.showMessageBox(window!, { message: 'Choose a folder on your computer, not on the card.' });
    return null;
  }
  await writeFile(target, exportText(entries, tracks), 'utf8');
  return target;
}

async function importPlaylist(): Promise<{ name: string; entries: ImportedEntry[] } | null> {
  if (state.kind !== 'ready') return null;
  const { tracks } = state.library;
  const result = await dialog.showOpenDialog(window!, {
    title: 'Import playlist',
    filters: PLAYLIST_FILES,
    properties: ['openFile'],
  });
  const file = result.filePaths[0];
  if (result.canceled || !file) return null;
  const text = decodePlaylist(await readFile(file));
  return { name: basename(file, extname(file)), entries: matchEntries(text, tracks) };
}

function connected(): string {
  const root = currentRoot();
  if (!root) throw new Error('The card is not connected.');
  return root;
}

async function writeTheme(design: Design, picture: Uint8Array | null): Promise<SaveResult> {
  try {
    const root = connected();
    await saveTheme(root, design, picture && bitmap(picture));
    return { kind: 'saved', backup: null };
  } catch (error) {
    return { kind: 'failed', message: (error as Error).message };
  }
}

/** One at a time: ratings can be clicked faster than the card writes. */
let rating: Promise<unknown> = Promise.resolve();
/** Where the database as it was before this run's first rating is kept, for each card. */
const databaseBackups = new Map<string, string>();

async function rate(paths: string[], value: number): Promise<SaveResult> {
  const write = async (): Promise<SaveResult> => {
    if (state.kind !== 'ready' || ejecting) return { kind: 'failed', message: 'The card is not connected.' };
    const { library } = state;
    const backup = databaseBackups.get(library.root)
      ?? join(app.getPath('userData'), 'database-backups', new Date().toISOString().replace(/[:.]/g, '-'));
    databaseBackups.set(library.root, backup);
    try {
      await setRating(library.root, paths, value, backup);
    } catch (error) {
      return { kind: 'failed', message: (error as Error).message };
    }
    // Kept up to date for when the screens ask again.
    const rated = new Set(paths);
    for (const track of library.tracks) if (rated.has(track.path) && track.history) track.history.rating = value;
    return { kind: 'saved', backup };
  };
  return inTurn(write);
}

const SWITCHES = {
  [RECORDING]: { recording: true },
  [LOGGING]: { logging: true },
  [AUTOUPDATE]: { autoUpdate: true },
};

/** Turns on one of the player's settings. */
async function switchOn(setting: keyof typeof SWITCHES): Promise<SaveResult> {
  const done = SWITCHES[setting];
  try {
    const root = connected();
    await turnOn(root, setting);
    if (state.kind === 'ready') publish({ kind: 'ready', library: { ...state.library, ...done } });
    return { kind: 'saved', backup: null };
  } catch (error) {
    return { kind: 'failed', message: (error as Error).message };
  }
}

/** Where this computer keeps its backup, and when it last finished. */
const backupNote = () => join(app.getPath('userData'), 'backup.json');
const readNote = async (): Promise<{ folder: string | null; last: number | null }> =>
  readFile(backupNote(), 'utf8').then(JSON.parse).catch(() => ({ folder: null, last: null }));
let backingUp: AbortController | null = null;

async function backupState(): Promise<BackupState> {
  const root = connected();
  const { folder, last } = await readNote();
  const state: BackupState = { folder, last, files: 0, bytes: 0, problem: null };
  if (!folder) return state;
  try {
    // A folder that has gone is more likely an unplugged drive than a wish to start over.
    if (last) await stat(folder);
    const plan = await planBackup(root, folder);
    return { ...state, files: plan.files.length, bytes: plan.bytes };
  } catch (error) {
    return { ...state, problem: (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'Connect the drive it is on, or choose another folder.' : (error as Error).message };
  }
}

async function chooseBackup(): Promise<boolean> {
  const root = connected();
  const result = await dialog.showOpenDialog(window!, {
    title: 'Choose where to keep the backup',
    defaultPath: app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
  });
  const picked = result.filePaths[0];
  if (result.canceled || !picked) return false;
  const folder = await backupFolder(root, picked);
  await writeFile(backupNote(), JSON.stringify({ folder, last: null }), 'utf8');
  return true;
}

async function startBackup() {
  const root = connected();
  const { folder, last } = await readNote();
  if (!folder) throw new Error('Choose a folder first.');
  if (backingUp) throw new Error('A backup is already running.');
  if (fixing) throw new Error('Wait for the covers to be fixed, or stop that first.');
  backingUp = new AbortController();
  try {
    // One made before must still be there; a new one is made now.
    if (last) await stat(folder);
    else await mkdir(folder, { recursive: true });
    // Checked again, as the folder may have been moved onto the card since it was chosen.
    await backupFolder(root, folder);
    const plan = await planBackup(root, folder);
    let reported = 0;
    const result = await runBackup(root, folder, plan, {
      stamp: new Date().toISOString().replace(/[:.]/g, '-'),
      signal: backingUp.signal,
      progress: (done, total, path) => {
        if (Date.now() - reported < 150) return;
        reported = Date.now();
        window?.webContents.send('backup:progress', done, total, path);
      },
    });
    if (!result.cancelled && !result.failed.length) {
      await writeFile(backupNote(), JSON.stringify({ folder, last: Date.now() }), 'utf8');
    }
    return result;
  } finally {
    backingUp = null;
  }
}

/** Why now is a bad moment to close the app and install a new one. */
function busy(): string | null {
  if (unsaved) return 'Save or discard your playlist changes first.';
  if (backingUp) return 'Wait for the backup to finish, or stop it first.';
  if (ejecting || scanning || fixing || measuring) return 'Wait for the card to be finished with first.';
  return null;
}

async function turnOnSmart(): Promise<void> {
  const root = connected();
  const answer = await dialog.showMessageBox(window!, {
    message: 'Turn on smart playlists?',
    detail: 'This needs a one-time download of about 205 MB. It runs on this computer, and '
      + 'your music is not sent anywhere.\n\nYour songs are then listened to in the background, which takes a '
      + 'while the first time.',
    buttons: ['Turn on', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  });
  if (answer.response === 0) await smart.turnOn();
}

function registerHandlers(): void {
  ipcMain.on('smart:playing', (_event, playing: boolean) => {
    smart.playing = !!playing;
  });
  ipcMain.handle('smart:state', () => smart.state());
  ipcMain.handle('smart:on', () => turnOnSmart());
  ipcMain.handle('smart:pause', (_event, paused: boolean) => smart.setPaused(paused));
  ipcMain.handle('smart:search', (_event, text: string, count: number) => smart.search(String(text).slice(0, 300), count));
  ipcMain.handle('smart:suggest', (_event, paths: string[], count: number) => smart.suggest(paths, count));
  ipcMain.handle('update:get', () => updateState());
  ipcMain.handle('update:take', async () => {
    await rating;
    // What has been heard goes on the card before the app closes to install.
    const installing = updateState().kind === 'ready' && !busy();
    if (installing) await smart.stop();
    return takeUpdate(busy);
  });
  ipcMain.handle('backup:state', () => backupState());
  ipcMain.handle('backup:choose', () => chooseBackup());
  ipcMain.handle('backup:run', () => startBackup());
  ipcMain.handle('backup:cancel', () => backingUp?.abort());
  ipcMain.handle('backup:open', async () => {
    const { folder } = await readNote();
    if (folder) await shell.openPath(folder);
  });
  ipcMain.handle('history:rate', (_event, paths: string[], value: number) => rate(paths, value));
  ipcMain.handle('history:record', () => switchOn(RECORDING));
  ipcMain.handle('history:log', () => switchOn(LOGGING));
  ipcMain.handle('history:plays', () => {
    const root = connected();
    return inTurn(() => readPlays(root));
  });
  ipcMain.handle('history:autoupdate', () => switchOn(AUTOUPDATE));
  ipcMain.handle('card:marks', async () =>
    readFile(cardFile(connected(), MARKS), 'utf8').then(JSON.parse).catch(() => ({})));
  ipcMain.handle('card:save-marks', (_event, marks: Record<string, string>) => {
    const root = connected();
    writeCard(() => writeCardFile(root, MARKS, JSON.stringify(marks)));
  });
  ipcMain.handle('theme:list', async () => {
    const root = connected();
    return { themes: await cardThemes(root), fonts: await cardFonts(root) };
  });
  ipcMain.handle('theme:font', (_event, file: string) => fontBytes(connected(), file));
  ipcMain.handle('theme:open', (_event, name: string) => openTheme(connected(), name));
  ipcMain.handle('theme:save', (_event, design: Design, picture: Uint8Array | null) => writeTheme(design, picture));
  ipcMain.handle('playlist:export', (_event, name: string, entries: ImportedEntry[]) => exportPlaylist(name, entries));
  ipcMain.handle('playlist:import', () => importPlaylist());
  ipcMain.handle('card:eject', () => ejectCard());
  ipcMain.handle('card:space', async () => {
    const root = currentRoot();
    if (!root) return null;
    const space = await statfs(root).catch(() => null);
    return space && { free: space.bavail * space.bsize, total: space.blocks * space.bsize };
  });
  ipcMain.handle('card:duplicates', async () => {
    await checked;
    if (state.kind !== 'ready') throw new Error('The card is not connected.');
    const { root, tracks } = state.library;
    let reported = 0;
    scanning = true;
    return findDuplicates(root, tracks.map((t) => t.path), (done, total) => {
      if (done - reported < total / 100) return;
      reported = done;
      window?.webContents.send('card:duplicate-progress', done, total);
    }).finally(() => (scanning = false));
  });
  ipcMain.handle('card:remove-duplicates', (_event, choices: DuplicateChoice[]) => remove(choices));
  ipcMain.handle('card:undo', () => inTurn(undo));
  ipcMain.handle('covers:check', async (_event, paths?: string[]) => {
    await checked;
    if (state.kind !== 'ready') throw new Error('The card is not connected.');
    const { root, tracks } = state.library;
    const wanted = paths && new Set(paths);
    let reported = 0;
    return checkCovers(root, wanted ? tracks.filter((t) => wanted.has(t.path)) : tracks, (done, total) => {
      if (done - reported < total / 100 && done !== total) return;
      reported = done;
      window?.webContents.send('covers:progress', done, total);
    });
  });
  ipcMain.handle('covers:fix', (_event, paths: string[]) => inTurn(() => fixCovers(paths)));
  ipcMain.handle('covers:cancel', () => fixing?.abort());
  ipcMain.handle('gain:measure', (_event, path: string) => measureSong(path));
  ipcMain.handle('gain:write', (_event, run: number, songs: { path: string; tags: Record<string, string[]> }[]) =>
    inTurn(() => writeGain(run, songs)));
  ipcMain.handle('card:tags', async (_event, paths: string[]) => {
    const root = connected();
    const known = new Set(state.kind === 'ready' ? state.library.tracks.map((t) => t.path) : []);
    const tags: [string, string][][] = [];
    for (const path of paths) tags.push(known.has(path) ? (await readMeta(root, path)).other : []);
    return tags;
  });
  ipcMain.handle('card:edit', (_event, edit: SongEdit) => inTurn(() => editSongs(edit)));
  ipcMain.handle('card:save', (_event, changes: PlaylistChange[]) => save(changes));
  ipcMain.on('card:unsaved', (_event, value: boolean) => (unsaved = value));
  ipcMain.handle('card:get', () => state);
  ipcMain.handle('card:rescan', async () => {
    const root = currentRoot();
    // Asked for by hand, so every song is read again.
    if (root) await load(root, true);
    else publish({ kind: 'none' });
  });
  ipcMain.handle('card:choose', async () => {
    const result = await dialog.showOpenDialog(window!, {
      title: "Choose the player's card",
      properties: ['openDirectory'],
    });
    const root = result.filePaths[0];
    if (!root) return;
    if (!(await isCard(root))) {
      await dialog.showMessageBox(window!, {
        message: 'That folder does not look like a Rockbox card.',
        detail: 'Choose the card itself, not a folder inside it.',
      });
      return;
    }
    chosenRoot = root;
    await load(root);
  });

  // card://audio/<path> and card://art/<path>, with paths from the card's root.
  // Only songs found on the card are served.
  protocol.handle('card', async (request) => {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname.slice(1));
    const missing = () => new Response(null, { status: 404 });
    if (state.kind !== 'ready') return missing();
    const { root, tracks } = state.library;
    const track = tracks.find((t) => t.path === path);
    if (!track) return missing();
    try {
      if (url.host !== 'art') return await serveAudio(join(root, path), request.headers.get('range'));
      const cover = await coverFor(root, track, url.searchParams.has('large'));
      if (!cover) return missing();
      return new Response(new Uint8Array(cover), { headers: { 'Content-Type': 'image/jpeg' } });
    } catch {
      return missing();
    }
  });
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1150,
    height: 760,
    minWidth: 760,
    minHeight: 480,
    title: forcedRoot ? 'Rockbox UI (practice card)' : 'Rockbox UI',
    webPreferences: { preload: join(here, 'preload.cjs') },
  });
  // The page is local and never needs to go anywhere else.
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('page-title-updated', (event) => event.preventDefault());
  window.on('close', (event) => {
    if (!unsaved) return;
    const choice = dialog.showMessageBoxSync(window!, {
      message: 'Close without saving your playlist changes?',
      buttons: ['Keep editing', 'Discard changes'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 0) event.preventDefault();
  });
  window.on('closed', () => (window = null));
  void window.loadFile(join(here, '../renderer/index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    window?.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  // Saves what was heard, then quits.
  let saved = false;
  app.on('before-quit', (event) => {
    if (saved || !smart.active) return smart.close();
    event.preventDefault();
    void smart.stop().catch(() => {}).finally(() => {
      saved = true;
      smart.close();
      app.quit();
    });
  });
  // Not awaited: Electron cannot become ready until this module has finished loading.
  void app.whenReady().then(() => {
    // macOS expects its app menu, and takes copy, paste and quit shortcuts from the menu.
    Menu.setApplicationMenu(process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null);
    registerHandlers();
    createWindow();
    void watchCard();
    watchForUpdates((update) => window?.webContents.send('update:state', update));
  });
}
