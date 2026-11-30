/** Everything known about one song. */
import type { Track } from '../shared/types.js';
import { added, lastPlayed, quality, stars } from './columns.js';
import { clock, showArt } from './player.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function showInfo(track: Track): void {
  const number = [
    track.discNo === null ? '' : `Disc ${track.discNo}`,
    track.trackNo === null ? '' : `Track ${track.trackNo}`,
  ].filter(Boolean).join(', ');
  const facts: [string, string][] = [
    ['Artist', track.artist],
    ['Album', track.album],
    ['Album artist', track.albumArtist],
    ['Year', track.year ? String(track.year) : ''],
    ['Genre', track.genres.join(', ')],
    ['Composer', track.composer],
    ['Label', track.label],
    ['Number', number],
    ['Length', track.duration === null ? '' : clock(track.duration)],
    ['Quality', quality(track)],
    ['Bit rate', track.bitrate ? `${Math.round(track.bitrate / 1000)} kbps` : ''],
    ['Size', `${(track.size / 1e6).toFixed(1)} MB`],
    ['Added', added(track)],
    ['Plays', track.history ? String(track.history.plays) : ''],
    ['Last played', lastPlayed(track)],
    ['Rating', track.history ? stars(track.history.rating) : ''],
    ['File', track.path],
  ];
  byId('info-title').textContent = track.title;
  showArt(byId<HTMLImageElement>('info-art'), track.path, true);
  byId('info-list').replaceChildren(...facts.filter(([, value]) => value).flatMap(([name, value]) => {
    const term = document.createElement('dt');
    term.textContent = name;
    const detail = document.createElement('dd');
    detail.textContent = value;
    return [term, detail];
  }));
  byId<HTMLDialogElement>('info').showModal();
}
