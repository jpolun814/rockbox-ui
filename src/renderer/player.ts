import type { Track } from '../shared/types.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export const audioUrl = (path: string) =>
  `card://audio/${path.split('/').map(encodeURIComponent).join('/')}`;

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** The bar at the bottom: a queue of songs and the controls for it. */
export class Player {
  private readonly audio = byId<HTMLAudioElement>('audio');
  private readonly playButton = byId<HTMLButtonElement>('play');
  private readonly seek = byId<HTMLInputElement>('seek');
  private readonly volume = byId<HTMLInputElement>('volume');
  private queue: Track[] = [];
  private index = -1;
  private seeking = false;

  constructor(private readonly onChange: () => void) {
    const audio = this.audio;
    this.playButton.addEventListener('click', () => this.toggle());
    byId('next').addEventListener('click', () => this.go(this.index + 1));
    // Like most players: "previous" restarts the song unless it has only just begun.
    byId('previous').addEventListener('click', () => {
      if (audio.currentTime > 3 || this.index === 0) audio.currentTime = 0;
      else this.go(this.index - 1);
    });
    this.seek.addEventListener('input', () => {
      this.seeking = true;
      byId('elapsed').textContent = clock(this.seekTarget());
    });
    this.seek.addEventListener('change', () => {
      audio.currentTime = this.seekTarget();
      this.seeking = false;
    });
    const setVolume = () => (audio.volume = Number(this.volume.value) / 100);
    this.volume.addEventListener('input', setVolume);
    setVolume();

    audio.addEventListener('play', () => this.showPlaying(true));
    audio.addEventListener('pause', () => this.showPlaying(false));
    audio.addEventListener('ended', () => this.go(this.index + 1));
    audio.addEventListener('timeupdate', () => this.showTime());
    audio.addEventListener('durationchange', () => this.showTime());
    audio.addEventListener('error', () => {
      if (this.current) byId('now-artist').textContent = 'Could not play this file';
    });

    document.addEventListener('keydown', (event) => {
      if (event.code !== 'Space' || event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      this.toggle();
    });
  }

  get current(): Track | undefined {
    return this.queue[this.index];
  }

  play(queue: Track[], index: number): void {
    this.queue = queue;
    this.go(index);
  }

  /** Lets go of the file, so the card can be removed. */
  stop(): void {
    this.queue = [];
    this.index = -1;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    byId('now-title').textContent = 'Nothing playing';
    byId('now-artist').textContent = '';
    this.showTime();
    this.onChange();
  }

  private toggle(): void {
    if (!this.current) return;
    if (this.audio.paused) void this.audio.play();
    else this.audio.pause();
  }

  private go(index: number): void {
    const track = this.queue[index];
    if (!track) return;
    this.index = index;
    this.audio.src = audioUrl(track.path);
    // A failure shows through the "error" event; an interrupted start needs no report.
    this.audio.play().catch(() => {});
    byId('now-title').textContent = track.title;
    byId('now-artist').textContent = track.artist;
    this.onChange();
  }

  private seekTarget(): number {
    return (Number(this.seek.value) / 1000) * (this.audio.duration || 0);
  }

  private showPlaying(playing: boolean): void {
    this.playButton.textContent = playing ? '⏸' : '▶';
    this.playButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  private showTime(): void {
    const { currentTime, duration } = this.audio;
    const known = Number.isFinite(duration) && duration > 0;
    this.seek.disabled = !known;
    byId('length').textContent = clock(known ? duration : 0);
    if (this.seeking) return;
    this.seek.value = String(known ? Math.round((currentTime / duration) * 1000) : 0);
    byId('elapsed').textContent = clock(currentTime);
  }
}
