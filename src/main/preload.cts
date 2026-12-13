// CommonJS because Electron's sandboxed preload cannot be an ES module.
import electron = require('electron');
import type { CardApi, CardState } from '../shared/types.js' with { 'resolution-mode': 'import' };

const { contextBridge, ipcRenderer } = electron;

const api: CardApi = {
  getUpdate: () => ipcRenderer.invoke('update:get'),
  onUpdate: (listener) => {
    ipcRenderer.on('update:state', (_event, state: Parameters<typeof listener>[0]) => listener(state));
  },
  takeUpdate: () => ipcRenderer.invoke('update:take'),
  smartState: () => ipcRenderer.invoke('smart:state'),
  onSmart: (listener) => {
    ipcRenderer.on('smart:changed', (_event, state: Parameters<typeof listener>[0]) => listener(state));
  },
  turnOnSmart: () => ipcRenderer.invoke('smart:on'),
  pauseSmart: (paused) => ipcRenderer.invoke('smart:pause', paused),
  playingSmart: (playing) => ipcRenderer.send('smart:playing', playing),
  searchSmart: (text, count) => ipcRenderer.invoke('smart:search', text, count),
  suggestSongs: (paths, count) => ipcRenderer.invoke('smart:suggest', paths, count),
  getState: () => ipcRenderer.invoke('card:get'),
  onState: (listener) => {
    ipcRenderer.on('card:state', (_event, state: CardState) => listener(state));
  },
  chooseFolder: () => ipcRenderer.invoke('card:choose'),
  rescan: () => ipcRenderer.invoke('card:rescan'),
  save: (changes) => ipcRenderer.invoke('card:save', changes),
  setUnsaved: (unsaved) => ipcRenderer.send('card:unsaved', unsaved),
  findDuplicates: () => ipcRenderer.invoke('card:duplicates'),
  onDuplicateProgress: (listener) => {
    ipcRenderer.on('card:duplicate-progress', (_event, done: number, total: number) => listener(done, total));
  },
  removeDuplicates: (choices) => ipcRenderer.invoke('card:remove-duplicates', choices),
  checkCovers: (paths) => ipcRenderer.invoke('covers:check', paths),
  fixCovers: (paths) => ipcRenderer.invoke('covers:fix', paths),
  cancelCovers: () => ipcRenderer.invoke('covers:cancel'),
  onCoverProgress: (listener) => {
    ipcRenderer.on('covers:progress', (_event, done: number, total: number) => listener(done, total));
  },
  measureSong: (path) => ipcRenderer.invoke('gain:measure', path),
  writeGain: (run, songs) => ipcRenderer.invoke('gain:write', run, songs),
  readTags: (paths) => ipcRenderer.invoke('card:tags', paths),
  editSongs: (edit) => ipcRenderer.invoke('card:edit', edit),
  undo: () => ipcRenderer.invoke('card:undo'),
  getSpace: () => ipcRenderer.invoke('card:space'),
  eject: () => ipcRenderer.invoke('card:eject'),
  exportPlaylist: (name, entries) => ipcRenderer.invoke('playlist:export', name, entries),
  importPlaylist: () => ipcRenderer.invoke('playlist:import'),
  rate: (paths, rating) => ipcRenderer.invoke('history:rate', paths, rating),
  turnOnRecording: () => ipcRenderer.invoke('history:record'),
  turnOnLogging: () => ipcRenderer.invoke('history:log'),
  turnOnAutoUpdate: () => ipcRenderer.invoke('history:autoupdate'),
  soundMarks: () => ipcRenderer.invoke('card:marks'),
  saveSoundMarks: (marks) => ipcRenderer.invoke('card:save-marks', marks),
  plays: () => ipcRenderer.invoke('history:plays'),
  backupState: () => ipcRenderer.invoke('backup:state'),
  chooseBackup: () => ipcRenderer.invoke('backup:choose'),
  runBackup: () => ipcRenderer.invoke('backup:run'),
  cancelBackup: () => ipcRenderer.invoke('backup:cancel'),
  openBackup: () => ipcRenderer.invoke('backup:open'),
  onBackupProgress: (listener) => {
    ipcRenderer.on('backup:progress', (_event, done: number, total: number, path: string) => listener(done, total, path));
  },
  themes: () => ipcRenderer.invoke('theme:list'),
  themeFont: (file) => ipcRenderer.invoke('theme:font', file),
  openTheme: (name) => ipcRenderer.invoke('theme:open', name),
  saveTheme: (design, picture) => ipcRenderer.invoke('theme:save', design, picture),
};

contextBridge.exposeInMainWorld('card', api);
