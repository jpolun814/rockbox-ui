import { Queue, type Repeat } from '../shared/queue.js';
import type { Track } from '../shared/types.js';
import { icon, setIcon } from './icons.js';
import { prefs, remember } from './prefs.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const cardUrl = (kind: 'audio' | 'art', path: string) =>
  `card://${kind}/${path.split('/').map(encodeURIComponent).join('/')}`;
export const audioUrl = (path: string) => cardUrl('audio', path);
let artVersion = 0;
/** After a cover changes, pictures are asked for under new addresses. */
export const setArtVersion = (version: number) => (artVersion = version);
export const artUrl = (path: string) => `${cardUrl('art', path)}?v=${artVersion}`;

const DEFAULT_COVER = 'default-cover.svg';

/** The song's cover, or the default picture when it has none. */
export function showArt(image: HTMLImageElement, paths: string | readonly string[] | null, large = false): void {
  const left = typeof paths === 'string' ? [paths] : [...(paths ?? [])];
  const next = () => {
    const path = left.shift();
    if (path === undefined) {
      image.onerror = null;
      image.src = DEFAULT_COVER;
    } else {
      image.src = artUrl(path) + (large ? '&large' : '');
    }
  };
  image.classList.remove('shown');
  // "shown" marks a song's own cover, as opposed to the default one.
  image.onload = () => image.classList.toggle('shown', image.src.startsWith('card:'));
  image.onerror = next;
  next();
}

export const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** How many upcoming songs the list shows at once. */
const SHOWN = 100;

/** The bar at the bottom, and the "Up next" list beside the library. */
export class Player {
  private readonly audio = byId<HTMLAudioElement>('audio');
  private readonly playButton = byId<HTMLButtonElement>('play');
  private readonly seek = byId<HTMLInputElement>('seek');
  private readonly volume = byId<HTMLInputElement>('volume');
  private readonly queue = new Queue();
  private repeat: Repeat = prefs.repeat;
  private seeking = false;

  constructor(private readonly onChange: () => void) {
    const audio = this.audio;
    this.queue.shuffle = prefs.shuffle;
    this.playButton.addEventListener('click', () => this.toggle());
    byId('next').addEventListener('click', () => this.forward());
    byId('previous').addEventListener('click', () => this.back());
    byId('shuffle').addEventListener('click', () => {
      this.queue.setShuffle(!this.queue.shuffle);
      remember({ shuffle: this.queue.shuffle });
      this.showModes();
      this.showQueue();
    });
    byId('repeat').addEventListener('click', () => {
      this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
      remember({ repeat: this.repeat });
      this.showModes();
    });
    byId('queue-toggle').addEventListener('click', () => this.openQueue(!prefs.queueOpen));
    byId('queue-close').addEventListener('click', () => this.openQueue(false));
    byId('queue-clear').addEventListener('click', () => {
      this.queue.clearUpcoming();
      this.showQueue();
    });

    // The keyboard's media keys, and the system's own playback controls.
    const keys: [MediaSessionAction, () => void][] = [
      ['play', () => void audio.play()],
      ['pause', () => audio.pause()],
      ['nexttrack', () => this.forward()],
      ['previoustrack', () => this.back()],
    ];
    for (const [action, run] of keys) navigator.mediaSession.setActionHandler(action, run);

    this.seek.addEventListener('input', () => {
      this.seeking = true;
      byId('elapsed').textContent = clock(this.seekTarget());
    });
    this.seek.addEventListener('change', () => {
      audio.currentTime = this.seekTarget();
      this.seeking = false;
    });
    this.volume.value = String(prefs.volume);
    this.volume.addEventListener('input', () => {
      remember({ volume: Number(this.volume.value), muted: false });
      this.showVolume();
    });
    byId('mute').addEventListener('click', () => {
      remember({ muted: !prefs.muted });
      this.showVolume();
    });

    audio.addEventListener('play', () => this.showPlaying(true));
    audio.addEventListener('pause', () => this.showPlaying(false));
    audio.addEventListener('ended', () => {
      if (this.repeat !== 'one') return this.forward();
      audio.currentTime = 0;
      void audio.play();
    });
    audio.addEventListener('timeupdate', () => this.showTime());
    audio.addEventListener('durationchange', () => this.showTime());
    audio.addEventListener('error', () => {
      if (this.current) byId('now-artist').textContent = 'Could not play this file';
    });

    document.addEventListener('keydown', (event) => {
      // Space already means something on a control or in a dialog.
      const busy = (event.target as Element).closest('input, button, select, dialog, #menu, th');
      if (event.code !== 'Space' || busy) return;
      event.preventDefault();
      this.toggle();
    });

    this.showModes();
    this.showVolume();
    this.openQueue(prefs.queueOpen);
    this.showNow();
  }

  get current(): Track | undefined {
    return this.queue.current ?? undefined;
  }

  play(tracks: readonly Track[], index: number): void {
    this.queue.start(tracks, index);
    this.load();
  }

  /** Starts a list shuffled, and leaves shuffle on. */
  playShuffled(tracks: readonly Track[]): void {
    this.queue.shuffle = true;
    remember({ shuffle: true });
    this.showModes();
    this.play(tracks, Math.floor(Math.random() * tracks.length));
  }

  playNext(tracks: readonly Track[]): void {
    this.queue.playNext(tracks);
    this.queued();
  }

  addToQueue(tracks: readonly Track[]): void {
    this.queue.add(tracks);
    this.queued();
  }

  /** Lets go of the file, so the card can be removed. */
  stop(): void {
    this.queue.clear();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    navigator.mediaSession.metadata = null;
    this.showNow();
    this.showTime();
    this.showQueue();
    this.onChange();
  }

  private queued(): void {
    // With nothing playing, what was queued starts straight away.
    if (!this.queue.current && this.queue.next(false)) this.load();
    else this.showQueue();
  }

  private forward(): void {
    if (this.queue.next(this.repeat !== 'off')) this.load();
  }

  /** Like most players: "previous" restarts the song unless it has only just begun. */
  private back(): void {
    if (this.audio.currentTime <= 3 && this.queue.previous()) this.load();
    else this.audio.currentTime = 0;
  }

  private toggle(): void {
    if (!this.current) return;
    if (this.audio.paused) void this.audio.play();
    else this.audio.pause();
  }

  private load(): void {
    const track = this.queue.current;
    if (!track) return;
    this.audio.src = audioUrl(track.path);
    // A failure shows through the "error" event; an interrupted start needs no report.
    this.audio.play().catch(() => {});
    navigator.mediaSession.metadata = new MediaMetadata({ title: track.title, artist: track.artist, album: track.album });
    this.showNow();
    this.showQueue();
    this.onChange();
  }

  private showNow(): void {
    const track = this.queue.current;
    byId('now-title').textContent = track?.title ?? 'Nothing playing';
    byId('now-artist').textContent = track?.artist ?? '';
    byId<HTMLButtonElement>('now').disabled = !track;
    showArt(byId<HTMLImageElement>('now-art'), track?.path ?? null);
    for (const id of ['play', 'previous', 'next']) byId<HTMLButtonElement>(id).disabled = !track;
  }

  private showModes(): void {
    const shuffle = byId('shuffle');
    shuffle.setAttribute('aria-pressed', String(this.queue.shuffle));
    shuffle.title = this.queue.shuffle ? 'Shuffle is on' : 'Shuffle is off';
    const repeat = byId('repeat');
    repeat.setAttribute('aria-pressed', String(this.repeat !== 'off'));
    repeat.title = { off: 'Repeat is off', all: 'Repeating all', one: 'Repeating this song' }[this.repeat];
    repeat.setAttribute('aria-label', repeat.title);
    setIcon(repeat, this.repeat === 'one' ? 'repeatOne' : 'repeat');
  }

  private showVolume(): void {
    this.audio.volume = prefs.volume / 100;
    this.audio.muted = prefs.muted;
    const mute = byId('mute');
    mute.title = prefs.muted ? 'Unmute' : 'Mute';
    mute.setAttribute('aria-label', mute.title);
    setIcon(mute, prefs.muted || prefs.volume === 0 ? 'mute' : 'volume');
  }

  private openQueue(open: boolean): void {
    remember({ queueOpen: open });
    byId('queue').hidden = !open;
    byId('queue-toggle').setAttribute('aria-pressed', String(open));
    this.showQueue();
  }

  private showQueue(): void {
    if (!prefs.queueOpen) return;
    const upcoming = this.queue.upcoming();
    const item = (track: Track, position: number) => {
      const row = document.createElement('li');
      const jump = document.createElement('button');
      jump.className = 'queued';
      jump.title = 'Play this now';
      const title = document.createElement('span');
      title.textContent = track.title;
      const artist = document.createElement('small');
      artist.textContent = track.artist;
      const art = document.createElement('img');
      art.className = 'cover';
      art.alt = '';
      art.loading = 'lazy';
      showArt(art, track.path);
      const words = document.createElement('div');
      words.append(title, artist);
      jump.append(art, words);
      jump.onclick = () => {
        this.queue.jump(position);
        this.load();
      };
      const remove = document.createElement('button');
      remove.className = 'icon-button';
      remove.title = 'Remove from queue';
      remove.setAttribute('aria-label', `Remove ${track.title} from the queue`);
      remove.innerHTML = icon('close');
      remove.onclick = () => {
        this.queue.remove(position);
        this.showQueue();
      };
      row.append(jump, remove);
      return row;
    };
    byId('queue-list').replaceChildren(...upcoming.slice(0, SHOWN).map(item));
    byId('queue-note').textContent = !upcoming.length ? 'Nothing is queued.'
      : upcoming.length > SHOWN ? `and ${upcoming.length - SHOWN} more` : '';
    byId('queue-clear').hidden = !upcoming.length;
  }

  private seekTarget(): number {
    return (Number(this.seek.value) / 1000) * (this.audio.duration || 0);
  }

  private showPlaying(playing: boolean): void {
    this.playButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    setIcon(this.playButton, playing ? 'pause' : 'play');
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
