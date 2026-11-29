// CommonJS because Electron's sandboxed preload cannot be an ES module.
import electron = require('electron');
import type { CardApi, CardState } from '../shared/types.js' with { 'resolution-mode': 'import' };

const { contextBridge, ipcRenderer } = electron;

const api: CardApi = {
  getState: () => ipcRenderer.invoke('card:get'),
  onState: (listener) => {
    ipcRenderer.on('card:state', (_event, state: CardState) => listener(state));
  },
  chooseFolder: () => ipcRenderer.invoke('card:choose'),
  rescan: () => ipcRenderer.invoke('card:rescan'),
  save: (changes, summary) => ipcRenderer.invoke('card:save', changes, summary),
  setUnsaved: (unsaved) => ipcRenderer.send('card:unsaved', unsaved),
  findDuplicates: () => ipcRenderer.invoke('card:duplicates'),
  onDuplicateProgress: (listener) => {
    ipcRenderer.on('card:duplicate-progress', (_event, done: number, total: number) => listener(done, total));
  },
  removeDuplicates: (choices) => ipcRenderer.invoke('card:remove-duplicates', choices),
  chooseZips: () => ipcRenderer.invoke('card:choose-zips'),
  runImport: () => ipcRenderer.invoke('card:import'),
  chooseMusicFolder: () => ipcRenderer.invoke('card:choose-music'),
  onImportProgress: (listener) => {
    ipcRenderer.on('card:import-progress', (_event, done: number, total: number) => listener(done, total));
  },
};

contextBridge.exposeInMainWorld('card', api);
