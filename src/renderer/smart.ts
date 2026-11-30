/** The smart playlist page: describe what you want to hear, and get songs that sound like it. */
import type { Library, SmartState, Track } from '../shared/types.js';
import { showArt } from './player.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const number = new Intl.NumberFormat();
const COUNT = 25;

export interface Host {
  library(): Library | null;
  play(list: Track[], index: number): void;
  newPlaylist(name: string, paths: string[]): void;
}

export class Smart {
  private state: SmartState | null = null;
  private found: Track[] = [];
  private described = '';
  private looking = false;
  private problem = '';

  constructor(private readonly host: Host) {
    window.card.onSmart((state) => {
      this.state = state;
      this.draw();
    });
    const audio = byId<HTMLAudioElement>('audio');
    audio.addEventListener('playing', () => window.card.playingSmart(true));
    for (const event of ['pause', 'ended', 'emptied']) audio.addEventListener(event, () => window.card.playingSmart(false));
    byId('smart-on').onclick = () => void window.card.turnOnSmart();
    // Resumes whatever stopped it, whether asked to or by a fault.
    byId('smart-pause').onclick = () => void window.card.pauseSmart(!!this.state?.working && !this.state.paused);
    const input = byId<HTMLInputElement>('smart-text');
    byId<HTMLFormElement>('smart-form').onsubmit = (event) => {
      event.preventDefault();
      void this.search(input.value.trim());
    };
    for (const example of document.querySelectorAll<HTMLButtonElement>('#smart-examples button')) {
      example.onclick = () => {
        input.value = example.textContent!;
        void this.search(input.value);
      };
    }
    byId('smart-play').onclick = () => this.host.play(this.found, 0);
    byId('smart-save').onclick = () => {
      // Playlist names cannot hold every character a description can.
      const name = this.described.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60).trim();
      this.host.newPlaylist(name[0]!.toUpperCase() + name.slice(1), this.found.map((t) => t.path));
    };
  }

  forget(): void {
    this.found = [];
    this.described = '';
    this.problem = '';
  }

  async show(): Promise<void> {
    this.draw();
    this.state = await window.card.smartState();
    this.draw();
  }

  private async search(text: string): Promise<void> {
    if (!text || this.looking) return;
    this.looking = true;
    this.problem = '';
    this.draw();
    try {
      const paths = await window.card.searchSmart(text, COUNT);
      const tracks = new Map(this.host.library()?.tracks.map((t) => [t.path, t]));
      this.found = paths.flatMap((p) => tracks.get(p) ?? []);
      this.described = text;
    } catch (error) {
      this.problem = (error as Error).message.replace(/^.*?Error: /, '');
    }
    this.looking = false;
    this.draw();
    this.list();
  }

  private draw(): void {
    if (byId('smart').hidden || !this.host.library()) return;
    const state = this.state;
    byId('smart-start').hidden = !state || state.on;
    byId('smart-main').hidden = !state?.on;
    byId('smart-on').hidden = state?.available === false;
    byId('smart-unavailable').hidden = state?.available !== false;
    if (!state?.on) return;

    const left = state.total - state.once;
    const status =
      state.download !== null ? `Downloading the sound model, ${state.download}%`
      : state.paused ? `Paused. ${number.format(state.once)} of ${number.format(state.total)} songs heard.`
      : state.waiting ? `Waiting ${state.waiting}. ${number.format(state.once)} of ${number.format(state.total)} songs heard.`
      : left > 0 ? `Listening to your music, ${number.format(state.once)} of ${number.format(state.total)} songs heard. You can search these already.`
      : state.twice < state.total ? `Every song has been heard once. Listening more closely, ${number.format(state.twice)} of ${number.format(state.total)}.`
      : `All ${number.format(state.total)} songs have been heard.`;
    byId('smart-status').textContent = [state.problem || status,
      state.unheard ? `${number.format(state.unheard)} cannot be heard, being neither FLAC nor MP3 or not readable.` : ''].join(' ');
    const bar = byId<HTMLProgressElement>('smart-progress');
    const unfinished = state.download !== null || state.twice < state.total;
    bar.hidden = !unfinished;
    bar.value = state.download !== null ? state.download / 100 : (state.once + state.twice) / Math.max(1, state.total * 2);
    const button = byId<HTMLButtonElement>('smart-pause');
    button.hidden = !unfinished || state.download !== null;
    button.textContent = state.paused || !state.working ? 'Resume' : 'Pause';

    byId<HTMLButtonElement>('smart-find').disabled = this.looking || !state.once;
    byId('smart-find').textContent = this.looking ? 'Finding…' : 'Find songs';
    byId('smart-problem').textContent = this.problem;
    byId('smart-results').hidden = !this.found.length;
    byId('smart-title').textContent = this.described;
  }

  private list(): void {
    byId('smart-songs').replaceChildren(...this.found.map((track, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = 'Play from here';
      button.onclick = () => this.host.play(this.found, index);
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
      button.append(art, words);
      const item = document.createElement('li');
      item.append(button);
      return item;
    }));
  }
}
