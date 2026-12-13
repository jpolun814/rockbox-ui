/** The Volume screen: measuring how loud songs are, so that the player can even them out. */
import { albumKey } from '../shared/browse.js';
import { canTag } from '../shared/formats.js';
import { gainTags, type Loudness } from '../shared/loudness.js';
import type { BulkResult, Library, Track } from '../shared/types.js';
import { audioUrl } from './player.js';

export interface VolumeHost {
  library(): Library | null;
  /** Called before the first write, and lets go of any of these files that are in use. */
  starting(): void;
  writing(paths: readonly string[]): void;
  write(run: number, songs: { path: string; tags: Record<string, string[]> }[]): Promise<BulkResult>;
  finished(changed: number, message: string): void;
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const number = new Intl.NumberFormat();
const several = (n: number, word: string) => `${number.format(n)} ${n === 1 ? word : `${word}s`}`;

/** Songs measured together: a whole album, or one song that is on none. */
interface Group { songs: Track[]; album: boolean }

const measurable = (track: Track) => canTag(track.path) && track.readable && !track.unmeasurable;

/** The songs to measure: every album that has any song without a measurement. */
function groups(tracks: readonly Track[], again: boolean): Group[] {
  const albums = new Map<string, Group>();
  for (const track of tracks) {
    const key = track.album ? albumKey(track) : track.path;
    const group = albums.get(key) ?? { songs: [], album: !!track.album };
    // An album with a song that cannot be measured has no volume of its own.
    if (measurable(track)) group.songs.push(track);
    else group.album = false;
    albums.set(key, group);
  }
  return [...albums.values()].filter((g) => g.songs.length && (again || g.songs.some((t) => !t.gain)));
}

/** How many songs are in hand at once, so that the card is read while others are measured. */
const AT_ONCE = 3;

async function loudness(track: Track): Promise<Loudness> {
  const known = await window.card.measureSong(track.path);
  if (known) return known;
  const data = await (await fetch(audioUrl(track.path))).arrayBuffer();
  // Decoding at the file's own rate avoids any resampling.
  const audio = await new OfflineAudioContext(2, 1, track.sampleRate ?? 44100).decodeAudioData(data);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i).slice());
  const worker = new Worker(new URL('./gain-worker.js', import.meta.url), { type: 'module' });
  return new Promise<Loudness>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Loudness>) => resolve(data);
    worker.onerror = () => reject(new Error('it could not be measured'));
    worker.postMessage({ channels, rate: audio.sampleRate }, channels.map((c) => c.buffer));
  }).finally(() => worker.terminate());
}

export class Volume {
  private running = false;
  private stopping = false;
  private done = 0;
  private total = 0;
  private current = '';
  private outcome = '';
  private failed: string[] = [];
  /** The card the outcome is about. */
  private root = '';
  private runs = 0;

  constructor(private readonly host: VolumeHost) {
    byId('loudness-start').onclick = () => void this.start(false);
    byId('loudness-again').onclick = () => void this.start(true);
    byId('loudness-stop').onclick = () => {
      this.stopping = true;
      this.draw();
    };
  }

  get working(): boolean {
    return this.running;
  }

  /** The card has gone or been swapped. */
  forget(): void {
    this.stopping = true;
    this.outcome = '';
    this.failed = [];
  }

  draw(): void {
    const library = this.host.library();
    if (!library || byId('loudness').hidden) return;
    if (library.root !== this.root && !this.running) {
      this.root = library.root;
      this.outcome = '';
      this.failed = [];
    }
    const usable = library.tracks.filter(measurable);
    const waiting = groups(library.tracks, false).reduce((sum, g) => sum + g.songs.length, 0);
    const unmeasured = usable.filter((t) => !t.gain).length;
    byId('loudness-title').textContent =
      this.running ? (this.stopping ? 'Stopping…' : `Measuring, ${number.format(this.done)} of ${number.format(this.total)}`)
      : unmeasured ? `${several(unmeasured, 'song')} not measured yet`
      : usable.length ? 'Every song is measured' : 'No songs that can be measured';
    byId('loudness-current').textContent = this.running ? this.current
      : waiting > unmeasured ? 'Albums are measured whole, so some songs are measured again.' : '';
    byId('loudness-off').hidden = !library.gainOff;
    const bar = byId<HTMLProgressElement>('loudness-progress');
    bar.hidden = !this.running;
    bar.value = this.total ? this.done / this.total : 0;
    const start = byId<HTMLButtonElement>('loudness-start');
    start.hidden = this.running || !unmeasured;
    start.textContent = `Measure ${several(waiting, 'song')}`;
    byId('loudness-again').hidden = this.running || unmeasured === usable.length;
    byId('loudness-stop').hidden = !this.running;
    byId('loudness-outcome').textContent = this.outcome;
    byId('loudness-failed').replaceChildren(...this.failed.slice(0, 50).map((line) => {
      const item = document.createElement('li');
      item.textContent = line;
      return item;
    }));
  }

  private async start(again: boolean): Promise<void> {
    const library = this.host.library();
    if (!library || this.running) return;
    const todo = groups(library.tracks, again);
    const root = library.root;
    const run = Date.now() + ++this.runs;
    this.running = true;
    this.stopping = false;
    this.done = 0;
    this.total = todo.reduce((sum, g) => sum + g.songs.length, 0);
    this.outcome = '';
    this.failed = [];
    this.host.starting();
    this.draw();
    // Songs are started a little ahead of being needed, across albums.
    const queue = todo.flatMap((g) => g.songs);
    const started = new Map<Track, Promise<Loudness | Error>>();
    let next = 0;
    const measured = (track: Track) => {
      for (const ahead of queue.slice(next, next + AT_ONCE)) {
        if (!started.has(ahead)) started.set(ahead, loudness(ahead).catch((error: Error) => error));
      }
      next++;
      return started.get(track)!;
    };
    let changed = 0;
    let problem = '';
    try {
      for (const group of todo) {
        if (this.stopping) break;
        const heard: { track: Track; loudness: Loudness }[] = [];
        for (const track of group.songs) {
          if (this.stopping) break;
          this.current = [track.title, track.artist].filter(Boolean).join(', ');
          this.draw();
          const found = await measured(track);
          if (found instanceof Error) {
            this.failed.push(`${track.path} could not be measured: ${found.message.replace(/^.*?Error: /, '')}`);
          } else {
            heard.push({ track, loudness: found });
          }
          this.done++;
        }
        // Stopped partway through an album, so there is nothing true to say about it.
        if (this.stopping || this.host.library()?.root !== root) break;
        const whole = group.album && heard.length === group.songs.length
          ? heard.map((m) => m.loudness) : null;
        const songs = heard.flatMap(({ track, loudness }) => {
          const tags = gainTags(loudness, whole);
          return tags ? [{ path: track.path, tags }] : [];
        });
        this.host.writing(songs.map((s) => s.path));
        const result = await this.host.write(run, songs);
        changed += result.changed;
        this.failed.push(...result.failed);
      }
    } catch (error) {
      problem = (error as Error).message.replace(/^.*?Error: /, '');
    }
    // After a stop, songs already in hand are let finish, so that the card is free.
    await Promise.allSettled(started.values());
    this.running = false;
    this.outcome = problem ? `Not finished: ${problem}`
      : `${this.stopping ? 'Stopped. ' : ''}Saved the volume of ${several(changed, 'song')}.`;
    this.host.finished(changed, this.outcome);
    this.draw();
  }
}
