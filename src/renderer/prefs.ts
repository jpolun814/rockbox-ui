/** Choices remembered between launches, kept on this computer. */
import type { AlbumOrder } from '../shared/browse.js';
import type { Repeat } from '../shared/queue.js';

export interface Prefs {
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: Repeat;
  /** Table columns on show, besides the title. */
  columns: string[];
  albumOrder: AlbumOrder;
  queueOpen: boolean;
  /** The part of the library last looked at. */
  page: string;
}

const KEY = 'prefs';
const DEFAULTS: Prefs = {
  volume: 80, muted: false, shuffle: false, repeat: 'off',
  columns: ['artist', 'album', 'time', 'plays', 'rating'], albumOrder: 'name', queueOpen: false, page: 'songs',
};

function load(): Prefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) };
  } catch {
    return { ...DEFAULTS };
  }
}

export const prefs: Prefs = load();

export function remember(changes: Partial<Prefs>): void {
  Object.assign(prefs, changes);
  localStorage.setItem(KEY, JSON.stringify(prefs));
}
