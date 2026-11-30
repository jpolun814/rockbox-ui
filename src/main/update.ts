/**
 * New versions, from the project's releases on GitHub. Looking is all that happens on its
 * own: nothing is downloaded or installed until asked.
 */
import { app, shell } from 'electron';
import electronUpdater from 'electron-updater';
import type { UpdateState } from '../shared/types.js';

const RELEASES = 'https://github.com/jpolun814/rockbox-ui/releases/latest';

let state: UpdateState = { kind: 'none' };
let tell: (state: UpdateState) => void = () => {};

function set(next: UpdateState): void {
  state = next;
  tell(state);
}

export const updateState = (): UpdateState => state;

/**
 * A Mac only lets a signed app replace itself, which this one is not, and on Linux only
 * the AppImage knows where it is. Elsewhere the button opens the download page.
 */
const canInstall = () => process.platform === 'win32' || !!process.env.APPIMAGE;

export function watchForUpdates(listener: (state: UpdateState) => void): void {
  tell = listener;
  // Run from the source, there is nothing to replace.
  if (!app.isPackaged) return;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on('update-available', ({ version }) => set({ kind: 'available', version, manual: !canInstall() }));
  autoUpdater.on('download-progress', ({ percent }) => {
    if (state.kind === 'downloading') set({ ...state, percent });
  });
  autoUpdater.on('update-downloaded', ({ version }) => set({ kind: 'ready', version }));
  // Having no connection is ordinary, and says nothing about the card or the app.
  autoUpdater.on('error', () => {});
  const look = () => {
    if (state.kind === 'none') void autoUpdater.checkForUpdates().catch(() => {});
  };
  look();
  setInterval(look, 6 * 60 * 60 * 1000);
}

/**
 * The button: downloads, then installs on the next press. `busy` says why the app should
 * not close just now. Resolves with what to tell the user, if anything.
 */
export async function takeUpdate(busy: () => string | null): Promise<string | null> {
  const { autoUpdater } = electronUpdater;
  if (state.kind === 'available') {
    if (state.manual) {
      await shell.openExternal(RELEASES);
      return null;
    }
    const { version } = state;
    set({ kind: 'downloading', version, percent: 0 });
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      set({ kind: 'available', version, manual: false });
      return `The update could not be downloaded: ${(error as Error).message}`;
    }
    return null;
  }
  if (state.kind === 'ready') {
    const why = busy();
    if (why) return why;
    // Quietly, into the same folder, and open again afterwards.
    autoUpdater.quitAndInstall(true, true);
  }
  return null;
}
