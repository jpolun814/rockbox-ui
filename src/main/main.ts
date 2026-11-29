import { app, BrowserWindow, dialog, ipcMain, Menu, protocol } from 'electron';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCard, isCard } from '../core/find-card.js';
import { readLibrary } from '../core/library.js';
import type { CardState } from '../shared/types.js';
import { serveAudio } from './serve-audio.js';

const here = fileURLToPath(new URL('.', import.meta.url));
// Lets tests (and anyone without the player handy) point the app at a folder.
const forcedRoot = process.env.ROCKBOX_UI_CARD ?? null;

protocol.registerSchemesAsPrivileged([
  { scheme: 'card', privileges: { stream: true, supportFetchAPI: true, standard: true, secure: true, corsEnabled: true } },
]);

let window: BrowserWindow | null = null;
let state: CardState = { kind: 'none' };
let chosenRoot: string | null = forcedRoot;
let loading = false;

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
      const found = chosenRoot && (await isCard(chosenRoot)) ? chosenRoot : await findCard();
      if (found) await load(found);
    }
  }
  setTimeout(watchCard, 2000);
}

function registerHandlers(): void {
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

  // card://audio/<path from the card's root>. Only songs found on the card are served.
  protocol.handle('card', async (request) => {
    const path = decodeURIComponent(new URL(request.url).pathname.slice(1));
    if (state.kind !== 'ready' || !state.library.tracks.some((t) => t.path === path)) {
      return new Response(null, { status: 404 });
    }
    try {
      return await serveAudio(join(state.library.root, path), request.headers.get('range'));
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1150,
    height: 760,
    minWidth: 760,
    minHeight: 480,
    title: 'Rockbox UI',
    webPreferences: { preload: join(here, 'preload.cjs') },
  });
  // The page is local and never needs to go anywhere else.
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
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
    Menu.setApplicationMenu(null);
    registerHandlers();
    createWindow();
    void watchCard();
  });
}
