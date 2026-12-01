import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, protocol, shell } from 'electron';
import { mkdir, readFile, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupFolder, planBackup, runBackup } from '../core/backup.js';
import { findDuplicates } from '../core/duplicates.js';
import { eject } from '../core/eject.js';
import { findCard, isCard } from '../core/find-card.js';
import { LOGGING, RECORDING, setRating, turnOn } from '../core/history.js';
import { readPlays } from '../core/playlog.js';
import { knownPaths, readLibrary, readPlaylists } from '../core/library.js';
import { canRemove, planRemoval, removeDuplicates } from '../core/remove.js';
import { canSave, savePlaylists } from '../core/save.js';
import { bitmap, cardFonts, cardThemes, fontBytes, nameState, openTheme, saveTheme } from '../core/theme.js';
import { decodePlaylist, exportText, matchEntries } from '../core/transfer.js';
import type { Design } from '../shared/theme.js';
import type { BackupState, CardState, DuplicateChoice, ImportedEntry, PlaylistChange, SaveResult } from '../shared/types.js';
import { coverFor, forgetCovers } from './art.js';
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

const smart = new Smart({
  card: () => (state.kind === 'ready' ? state.library : null),
  busy: () =>
    ejecting ? 'for the card to be ejected'
    : backingUp ? 'for the backup to finish'
    : scanning ? 'for the duplicate check to finish'
    : powerMonitor.isOnBatteryPower() ? 'for the computer to be plugged in'
    : null,
  mayWrite: () => !backingUp,
  changed: (next) => window?.webContents.send('smart:changed', next),
});

function publish(next: CardState): void {
  state = next;
  window?.webContents.send('card:state', state);
}

const currentRoot = (): string | null => (state.kind === 'ready' ? state.library.root : null);

async function load(root: string): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    let shown = 0;
    publish({ kind: 'loading', root, done: 0, total: 0 });
    forgetCovers();
    const library = await readLibrary(root, (done, total) => {
      if (done - shown >= 25 || done === total) {
        shown = done;
        publish({ kind: 'loading', root, done, total });
      }
    });
    publish({ kind: 'ready', library });
    smart.start();
    await readPlays(root, join(app.getPath('userData'), 'listening', 'playback-log.txt')).catch(() => {});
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

/** Shows what will change, then writes it. */
async function save(changes: PlaylistChange[], summary: string[]): Promise<SaveResult> {
  if (state.kind !== 'ready') return { kind: 'failed', message: 'The card is not connected.' };
  const { library } = state;
  if (!(await canSave(library.root))) {
    return { kind: 'failed', message: 'Saving to this card is switched off.' };
  }
  const answer = await dialog.showMessageBox(window!, {
    message: `Save these changes to ${library.root}?`,
    detail: summary.join('\n'),
    buttons: ['Save', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  });
  if (answer.response !== 0) return { kind: 'cancelled' };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let result: SaveResult;
  try {
    const backup = await savePlaylists(
      join(library.root, library.playlistFolder),
      changes,
      join(app.getPath('userData'), 'playlist-backups', stamp),
    );
    result = { kind: 'saved', backup };
  } catch (error) {
    result = { kind: 'failed', message: (error as Error).message };
  }
  // Show what is really on the card now, without rereading every song.
  try {
    const known = knownPaths(library.tracks.map((t) => t.path));
    publish({ kind: 'ready', library: { ...library, playlists: await readPlaylists(library.root, library.playlistFolder, known) } });
  } catch {
    publish({ kind: 'none' });
  }
  return result;
}

/** Shows exactly which files will go and what happens to playlists, then does it. */
async function remove(choices: DuplicateChoice[]): Promise<SaveResult> {
  if (state.kind !== 'ready') return { kind: 'failed', message: 'The card is not connected.' };
  const { library } = state;
  const { root } = library;
  if (!(await canRemove(root))) {
    return { kind: 'failed', message: 'Removing songs from this card is switched off.' };
  }
  let result: SaveResult;
  let planned: string[] = [];
  try {
    const plan = await planRemoval(root, choices);
    const shown = plan.files.slice(0, 15);
    if (plan.files.length > shown.length) shown.push(`and ${plan.files.length - shown.length} more`);
    const answer = await dialog.showMessageBox(window!, {
      type: 'warning',
      message: `Delete ${plan.files.length} ${plan.files.length === 1 ? 'file' : 'files'} from ${root}?`,
      // The buttons say what they do.
      detail: [
        shown.join('\n'),
        plan.summary.length ? `Playlists:\n${plan.summary.join('\n')}` : 'No playlist needs changing.',
        'One copy of each song is kept. Deleted files cannot be recovered.',
      ].join('\n\n'),
      buttons: [`Delete ${plan.files.length} ${plan.files.length === 1 ? 'file' : 'files'}`, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (answer.response !== 0) return { kind: 'cancelled' };
    planned = plan.files;
    // Check once more: the card may have changed while the question was open.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = await removeDuplicates(
      root,
      await planRemoval(root, choices),
      join(app.getPath('userData'), 'playlist-backups', stamp),
    );
    result = { kind: 'saved', backup };
  } catch (error) {
    result = { kind: 'failed', message: (error as Error).message };
  }
  // Show what is really on the card now.
  try {
    const gone = new Set<string>();
    for (const path of planned) {
      if (!(await stat(join(root, path)).then(() => true, () => false))) gone.add(path);
    }
    const tracks = library.tracks.filter((t) => !gone.has(t.path));
    const playlists = await readPlaylists(root, library.playlistFolder, knownPaths(tracks.map((t) => t.path)));
    publish({ kind: 'ready', library: { ...library, tracks, playlists } });
  } catch {
    publish({ kind: 'none' });
  }
  return result;
}

async function ejectCard(): Promise<string | null> {
  if (state.kind !== 'ready' || ejecting) return 'The card is not connected.';
  if (scanning) return 'Wait for the duplicate check to finish.';
  if (backingUp) return 'Wait for the backup to finish, or stop it first.';
  ejecting = true;
  try {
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
    if (!(await canSave(root))) return { kind: 'failed', message: 'Saving to this card is switched off.' };
    const existing = await nameState(root, design.name);
    const answer = await dialog.showMessageBox(window!, {
      message: existing === 'replace'
        ? `Replace the theme "${design.name}" on ${root}?`
        : `Save the theme "${design.name}" to ${root}?`,
      detail: 'Only the theme is written. Your music and your other themes are not changed.',
      buttons: [existing === 'replace' ? 'Replace theme' : 'Save theme', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    if (answer.response !== 0) return { kind: 'cancelled' };
    await saveTheme(root, design, picture && bitmap(picture));
    return { kind: 'saved', backup: null };
  } catch (error) {
    return { kind: 'failed', message: (error as Error).message };
  }
}

/** One at a time: ratings can be clicked faster than the card writes. */
let rating = Promise.resolve();
/** Where the database as it was before this run's first rating is kept, for each card. */
const databaseBackups = new Map<string, string>();

async function rate(paths: string[], value: number): Promise<SaveResult> {
  const write = async (): Promise<SaveResult> => {
    if (state.kind !== 'ready' || ejecting) return { kind: 'failed', message: 'The card is not connected.' };
    const { library } = state;
    if (!(await canSave(library.root))) return { kind: 'failed', message: 'Saving to this card is switched off.' };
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
  const result = rating.then(write);
  rating = result.then(() => {}, () => {});
  return result;
}

const SWITCHES = {
  [RECORDING]: { ask: 'Have the player count plays and keep ratings?', name: 'Gather Runtime Data', done: { recording: true } },
  [LOGGING]: { ask: 'Have the player log each play?', name: 'Logging', done: { logging: true } },
};

/** Turns on one of the player's settings, after saying how. */
async function switchOn(setting: keyof typeof SWITCHES): Promise<SaveResult> {
  const { ask, name, done } = SWITCHES[setting];
  try {
    const root = connected();
    if (!(await canSave(root))) return { kind: 'failed', message: 'Saving to this card is switched off.' };
    const answer = await dialog.showMessageBox(window!, {
      message: ask,
      detail: `This turns on "${name}" from the next time the player starts, `
        + 'by adding a line to .rockbox/fixed.cfg on the card. It stays on until that line is removed.',
      buttons: ['Turn on', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    if (answer.response !== 0) return { kind: 'cancelled' };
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
  if (ejecting || scanning) return 'Wait for the card to be finished with first.';
  return null;
}

async function turnOnSmart(): Promise<void> {
  const root = connected();
  if (!(await canSave(root))) throw new Error('Saving to this card is switched off.');
  const answer = await dialog.showMessageBox(window!, {
    message: 'Turn on smart playlists?',
    detail: 'A sound model of about 205 MB is downloaded once from huggingface.co. It runs on this computer; '
      + 'your music is not sent anywhere.\n\nYour songs are then listened to in the background, which takes a '
      + 'while the first time. What was heard is saved in one file in the .rockbox folder on the card.',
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
  ipcMain.handle('history:plays', () => readPlays(connected(), join(app.getPath('userData'), 'listening', 'playback-log.txt')));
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
  ipcMain.handle('card:duplicates', () => {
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
  ipcMain.handle('card:save', (_event, changes: PlaylistChange[], summary: string[]) => save(changes, summary));
  ipcMain.on('card:unsaved', (_event, value: boolean) => (unsaved = value));
  ipcMain.handle('card:get', () => state);
  ipcMain.handle('card:rescan', async () => {
    const root = currentRoot();
    if (root) await load(root);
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
        detail: 'Pick the top level of the card, the folder that contains ".rockbox".',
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
