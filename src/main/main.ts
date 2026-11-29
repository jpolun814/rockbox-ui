import { app, BrowserWindow, dialog, ipcMain, Menu, protocol } from 'electron';
import { stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDuplicates } from '../core/duplicates.js';
import { findCard, isCard } from '../core/find-card.js';
import { musicFolderFor, planImport, runImport } from '../core/import.js';
import { knownPaths, readLibrary, readPlaylists, readTrack } from '../core/library.js';
import { canRemove, planRemoval, removeDuplicates } from '../core/remove.js';
import { canSave, savePlaylists } from '../core/save.js';
import type { CardState, DuplicateChoice, ImportOutcome, ImportPlan, PlaylistChange, SaveResult } from '../shared/types.js';
import { coverFor, forgetCovers } from './art.js';
import { serveAudio } from './serve-audio.js';
import { musicFolder, saveSettings } from './settings.js';
import { isAudio } from '../shared/formats.js';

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
/** The zips last chosen, so that the page never names files to be read. */
let zips: string[] = [];
let importing = false;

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
  } catch (error) {
    publish({ kind: 'error', message: `Could not read ${root}: ${(error as Error).message}` });
  } finally {
    loading = false;
  }
}

/** Notices the card arriving or leaving, so what is on screen matches what is plugged in. */
async function watchCard(): Promise<void> {
  if (!loading) {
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
      detail: [
        shown.join('\n'),
        plan.summary.length ? `Playlists:\n${plan.summary.join('\n')}` : 'No playlist needs changing.',
        'One copy of each song is kept. Deleted files cannot be recovered.',
      ].join('\n\n'),
      buttons: ['Delete', 'Cancel'],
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

async function planFor(root: string): Promise<ImportPlan> {
  return planImport(zips, root, await musicFolderFor(root, await musicFolder()));
}

async function chooseZips(): Promise<ImportPlan | null> {
  if (state.kind !== 'ready') throw new Error('The card is not connected.');
  const { root } = state.library;
  // A practice card has its own downloads folder, holding a made-up album.
  const music = await musicFolder();
  const practice = (await musicFolderFor(root, music)) !== music;
  const result = await dialog.showOpenDialog(window!, {
    title: 'Choose the zip files to import',
    defaultPath: practice ? `${root.replace(/[\\/]+$/, '')}-downloads` : app.getPath('downloads'),
    filters: [{ name: 'Zip files', extensions: ['zip'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  zips = result.filePaths;
  return planFor(root);
}

async function chooseMusicFolder(): Promise<ImportPlan | null> {
  if (state.kind !== 'ready' || importing) return null;
  const { root } = state.library;
  const result = await dialog.showOpenDialog(window!, {
    title: 'Choose your Music folder',
    defaultPath: await musicFolder(),
    properties: ['openDirectory', 'createDirectory'],
  });
  const folder = result.filePaths[0];
  if (result.canceled || !folder) return null;
  const fromCard = relative(root, folder);
  if (!fromCard.startsWith('..') && !isAbsolute(fromCard)) {
    throw new Error('The Music folder cannot be on the card.');
  }
  await saveSettings({ musicFolder: folder });
  return zips.length ? planFor(root) : null;
}

async function importZips(): Promise<ImportOutcome> {
  if (state.kind !== 'ready' || importing) return { kind: 'failed', message: 'The card is not ready.' };
  const { library } = state;
  const { root } = library;
  importing = true;
  let outcome: ImportOutcome;
  let arrived: ImportPlan['files'] = [];
  try {
    // Worked out afresh, in case anything changed since the preview.
    const plan = await planFor(root);
    const result = await runImport(plan, (done, total) => window?.webContents.send('card:import-progress', done, total));
    outcome = {
      kind: 'done',
      message: `Done: ${result.cardSongs.length} songs added to the card, ${result.musicFiles} files added to ${plan.music}.`,
    };
  } catch (error) {
    outcome = { kind: 'failed', message: `The import stopped: ${(error as Error).message}` };
  } finally {
    // Looked at again to see what is on the card now, even after a failure partway.
    arrived = await planFor(root).then((p) => p.files, () => []);
    importing = false;
  }
  // Take in whatever arrived, without rereading the whole card.
  try {
    const known = new Set(library.tracks.map((t) => t.path.toLowerCase()));
    const tracks = [...library.tracks];
    for (const file of arrived) {
      if (file.card !== 'have' || !isAudio(file.path) || known.has(file.path.toLowerCase())) continue;
      tracks.push(await readTrack(root, file.path));
    }
    const playlists = await readPlaylists(root, library.playlistFolder, knownPaths(tracks.map((t) => t.path)));
    forgetCovers();
    publish({ kind: 'ready', library: { ...library, tracks, playlists } });
  } catch {
    publish({ kind: 'none' });
  }
  return outcome;
}

function registerHandlers(): void {
  ipcMain.handle('card:choose-zips', () => chooseZips());
  ipcMain.handle('card:import', () => importZips());
  ipcMain.handle('card:choose-music', () => chooseMusicFolder());
  ipcMain.handle('card:duplicates', () => {
    if (state.kind !== 'ready') throw new Error('The card is not connected.');
    const { root, tracks } = state.library;
    let reported = 0;
    return findDuplicates(root, tracks.map((t) => t.path), (done, total) => {
      if (done - reported < total / 100) return;
      reported = done;
      window?.webContents.send('card:duplicate-progress', done, total);
    });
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
      const cover = await coverFor(root, track);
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
    if (importing) {
      dialog.showMessageBoxSync(window!, { message: 'Music is still being copied. Wait for the import to finish.' });
      event.preventDefault();
      return;
    }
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
  // Not awaited: Electron cannot become ready until this module has finished loading.
  void app.whenReady().then(() => {
    // macOS expects its app menu, and takes copy, paste and quit shortcuts from the menu.
    Menu.setApplicationMenu(process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null);
    registerHandlers();
    createWindow();
    void watchCard();
  });
}
