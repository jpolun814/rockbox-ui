/** What the song table can show about each song, all of it read from the files. */
import type { Track } from '../shared/types.js';
import { clock } from './player.js';

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const dates = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

export const added = (track: Track): string => (track.added ? dates.format(track.added) : '');

/** "FLAC, 24-bit, 96 kHz" or "MP3, 320 kbps". */
export function quality(track: Track): string {
  const khz = track.sampleRate ? `${Math.round(track.sampleRate / 100) / 10} kHz` : '';
  const detail = track.bitDepth
    ? [`${track.bitDepth}-bit`, khz]
    : [track.bitrate ? `${Math.round(track.bitrate / 1000)} kbps` : '', khz];
  return [track.format, ...detail].filter(Boolean).join(', ');
}

export interface Column {
  id: string;
  label: string;
  text(track: Track): string;
  order(a: Track, b: Track): number;
}

const words = (id: string, label: string, text: (t: Track) => string): Column => ({
  id, label, text, order: (a, b) => compare(text(a), text(b)),
});

/** In the order they appear. The title is always shown and is not listed here. */
export const COLUMNS: Column[] = [
  words('artist', 'Artist', (t) => t.artist),
  words('album', 'Album', (t) => t.album),
  words('albumArtist', 'Album artist', (t) => t.albumArtist),
  words('genre', 'Genre', (t) => t.genres.join(', ')),
  { id: 'year', label: 'Year', text: (t) => (t.year ? String(t.year) : ''), order: (a, b) => (a.year ?? 0) - (b.year ?? 0) },
  words('composer', 'Composer', (t) => t.composer),
  words('label', 'Label', (t) => t.label),
  words('quality', 'Quality', quality),
  { id: 'added', label: 'Added', text: added, order: (a, b) => a.added - b.added },
  {
    id: 'time', label: 'Time',
    text: (t) => (t.duration === null ? '' : clock(t.duration)),
    order: (a, b) => (a.duration ?? 0) - (b.duration ?? 0),
  },
];

export const title: Column = words('title', 'Title', (t) => t.title);
