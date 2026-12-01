/** Songs that would suit the open playlist, under its list, each saying why on hover. */
import type { Suggestion } from '../shared/suggest.js';
import type { Library, Track } from '../shared/types.js';
import { icon } from './icons.js';
import { showArt } from './player.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const COUNT = 10;

export interface Host {
  play(list: Track[], index: number): void;
  add(playlist: string, path: string): void;
}

export class Suggestions {
  /** What the list shown, or on its way, was made for. */
  private made: { library: Library; playlist: string; paths: string } | null = null;
  private asked = 0;

  constructor(private readonly host: Host) {
    byId('scroller').addEventListener('scroll', () => this.hideTip());
    window.addEventListener('resize', () => this.hideTip());
    document.addEventListener('keydown', (event) => event.key === 'Escape' && this.hideTip());
  }

  /** Called with null wherever suggestions do not belong. */
  show(library: Library | null, playlist: string, paths: string[] | null): void {
    if (!library || !paths?.length) return this.clear();
    const joined = paths.join('\n');
    if (this.made?.library === library && this.made.playlist === playlist && this.made.paths === joined) return;
    // The old list stays up while a changed playlist is looked at again, but not for another one.
    if (this.made?.playlist !== playlist || this.made.library.root !== library.root) this.clear();
    this.made = { library, playlist, paths: joined };
    const asked = ++this.asked;
    void window.card.suggestSongs(paths, COUNT).then(
      (found) => asked === this.asked && this.list(library, playlist, found),
      () => asked === this.asked && this.clear(),
    );
  }

  private clear(): void {
    this.made = null;
    this.asked++;
    this.hideTip();
    byId('suggestions').hidden = true;
    byId('suggested-songs').replaceChildren();
  }

  private list(library: Library, playlist: string, found: Suggestion[]): void {
    const tracks = new Map(library.tracks.map((t) => [t.path, t]));
    const shown = found.flatMap((s) => {
      const track = tracks.get(s.path);
      return track ? [{ track, reasons: s.reasons }] : [];
    });
    const songs = shown.map((s) => s.track);
    this.hideTip();
    byId('suggestions').hidden = !shown.length;
    byId('suggested-songs').replaceChildren(...shown.map(({ track, reasons }, index) => {
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'suggested';
      play.title = 'Play';
      play.onclick = () => this.host.play(songs, index);
      const art = document.createElement('img');
      art.className = 'cover';
      art.alt = '';
      art.loading = 'lazy';
      showArt(art, track.path);
      const words = document.createElement('span');
      const title = document.createElement('span');
      title.textContent = track.title;
      const artist = document.createElement('small');
      artist.textContent = track.artist;
      words.append(title, artist);
      play.append(art, words);

      const why = document.createElement('button');
      why.type = 'button';
      why.className = 'icon-button why';
      why.innerHTML = icon('info');
      why.setAttribute('aria-label', `Why ${track.title} is suggested: ${reasons.join('. ')}`);
      for (const type of ['mouseenter', 'focus', 'click']) why.addEventListener(type, () => this.showTip(why, reasons));
      for (const type of ['mouseleave', 'blur']) why.addEventListener(type, () => this.hideTip());

      const add = document.createElement('button');
      add.type = 'button';
      add.textContent = 'Add';
      add.setAttribute('aria-label', `Add ${track.title}`);
      add.onclick = () => this.host.add(playlist, track.path);

      const item = document.createElement('li');
      item.append(play, why, add);
      return item;
    }));
  }

  /** Placed over the page, so that the list's edges cannot cut it off. */
  private showTip(beside: HTMLElement, reasons: string[]): void {
    const tip = byId('tip');
    tip.replaceChildren(...reasons.map((reason) => {
      const line = document.createElement('p');
      line.textContent = reason;
      return line;
    }));
    tip.hidden = false;
    const at = beside.getBoundingClientRect();
    const above = at.top - tip.offsetHeight - 6;
    tip.style.top = `${above >= 8 ? above : at.bottom + 6}px`;
    tip.style.left = `${Math.max(8, Math.min(at.right - tip.offsetWidth, innerWidth - tip.offsetWidth - 8))}px`;
  }

  private hideTip(): void {
    byId('tip').hidden = true;
  }
}
