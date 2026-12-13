/**
 * Listening to the card in the background, once asked to, and answering descriptions.
 * Only the file of what was heard is ever written.
 */
import { app, utilityProcess, type UtilityProcess } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canHear } from '../core/clips.js';
import { readSounds, writeSounds } from '../core/sounds.js';
import { closest, nextToHear, PLACES, progress, type Sound } from '../shared/smart.js';
import { suggest, type Suggestion } from '../shared/suggest.js';
import type { SmartState, Track } from '../shared/types.js';
import type { Answer, Ask } from './listener.js';

export interface Card {
  root: string;
  tracks: Track[];
}

export interface Host {
  card(): Card | null;
  /** Why listening should wait just now. */
  busy(): string | null;
  /** Not while the card is being copied. */
  mayWrite(): boolean;
  changed(state: SmartState): void;
}

const note = () => join(app.getPath('userData'), 'smart.json');
/** How often what has been heard is put on the card. */
const SAVE_EVERY = 45_000;
const BETWEEN_WHILE_PLAYING = 2000;
const SAVE_AFTER = 15_000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class Smart {
  /** null until read from this computer's note. */
  private on: boolean | null = null;
  private worker: UtilityProcess | null = null;
  private loaded = false;
  private asked = 0;
  private waiting = new Map<number, { done(v?: Float32Array): void; fail(e: Error): void; download?(p: number): void }>();
  private root = '';
  /** The reading of what was heard on that card; nothing may be added or saved before it. */
  private reading: Promise<void> = Promise.resolve();
  private sounds = new Map<string, Sound>();
  private skipped = new Set<string>();
  private unsaved = 0;
  private savedAt = 0;
  private later: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private stopping = false;
  private paused = false;
  /** A song is playing from the card, which listening should leave room for. */
  playing = false;
  private download: number | null = null;
  private problem = '';

  constructor(private readonly host: Host) {}

  private async enabled(): Promise<boolean> {
    this.on ??= await readFile(note(), 'utf8').then((t) => !!(JSON.parse(t) as { on?: boolean }).on, () => false);
    return this.on;
  }

  async state(): Promise<SmartState> {
    const card = this.host.card();
    const tracks = card?.tracks.filter((t) => canHear(t.path)) ?? [];
    if (card) await this.open(card.root).catch((error: Error) => (this.problem = error.message));
    return {
      // The model's runtime is not built for Intel Macs.
      available: !(process.platform === 'darwin' && process.arch === 'x64'),
      on: await this.enabled(),
      download: this.download,
      ...progress(tracks, this.sounds),
      unheard: (card?.tracks.length ?? 0) - tracks.length + this.skipped.size,
      paused: this.paused,
      waiting: this.host.busy(),
      working: !!this.running,
      problem: this.problem,
    };
  }

  private async tell(): Promise<void> {
    this.host.changed(await this.state());
  }

  /** Reads what was heard on this card, once, however many ask at the same time. */
  private open(root: string): Promise<void> {
    if (root !== this.root) {
      this.root = root;
      this.sounds = new Map();
      this.skipped = new Set();
      this.unsaved = 0;
      this.reading = readSounds(root).then((found) => {
        if (this.root === root) this.sounds = found;
      }, (error: Error) => {
        // Tried again next time. Carrying on would write over what could not be read.
        if (this.root === root) this.root = '';
        throw new Error(`What was heard before could not be read: ${error.message}`);
      });
    }
    return this.reading;
  }

  async turnOn(): Promise<void> {
    this.on = true;
    this.paused = false;
    await writeFile(note(), JSON.stringify({ on: true }), 'utf8');
    this.start();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.start();
    void this.tell();
  }

  /** Looks for work: called when a card arrives and when something that was busy ends. */
  start(): void {
    if (this.running || this.stopping) return;
    this.problem = '';
    this.running = this.work()
      .catch((error: Error) => {
        if (!this.stopping) this.problem = error.message;
      })
      .finally(() => {
        this.running = null;
        void this.tell();
      });
  }

  get active(): boolean {
    return !!this.running || this.unsaved > 0;
  }

  /** Finishes the song in hand, saves, and lets go of the card. */
  async stop(): Promise<void> {
    this.stopping = true;
    // A download or a model still loading has nothing to save, and is not waited for.
    if (this.running && !this.loaded) this.close();
    await this.running;
    await this.save();
    this.stopping = false;
  }

  private async work(): Promise<void> {
    if (!(await this.enabled())) return;
    await this.load();
    while (!this.stopping && !this.paused) {
      const card = this.host.card();
      if (!card) return;
      await this.open(card.root);
      if (this.host.busy()) {
        await this.save();
        await this.tell();
        await pause(2000);
        continue;
      }
      const job = nextToHear(card.tracks.filter((t) => canHear(t.path)), this.sounds, this.skipped);
      if (!job) break;
      const { track, stage } = job;
      try {
        const vector = await this.ask({
          kind: 'listen', file: join(card.root, track.path), places: PLACES[stage],
          before: stage === 2 ? this.sounds.get(track.path)!.vector : null,
        });
        this.sounds.set(track.path, { size: track.size, stage, vector: vector! });
        this.unsaved++;
      } catch (error) {
        // A card that has gone is no fault of the song's.
        if (this.host.card()?.root !== card.root) return;
        this.skipped.add(track.path);
        // The model itself stopping is not something to carry on past.
        if (!this.worker) throw error;
      }
      if (Date.now() - this.savedAt > SAVE_EVERY) await this.save();
      await this.tell();
      if (this.playing) await pause(BETWEEN_WHILE_PLAYING);
    }
    await this.save();
  }

  private async save(): Promise<void> {
    if (!this.unsaved || !this.host.mayWrite() || this.host.card()?.root !== this.root) return;
    await writeSounds(this.root, this.sounds);
    this.unsaved = 0;
    this.savedAt = Date.now();
  }

  /**
   * Keeps what was heard with songs whose tags or names the app has changed, as the
   * sound in them is as it was.
   */
  async changed(songs: readonly { from: string; to: string; was: number; size: number }[]): Promise<void> {
    const card = this.host.card();
    if (!card) return;
    try {
      await this.open(card.root);
      for (const { from, to, was, size } of songs) {
        const sound = this.sounds.get(from);
        if (!sound || sound.size !== was || (from === to && was === size)) continue;
        this.sounds.delete(from);
        this.sounds.set(to, { ...sound, size });
        this.unsaved++;
      }
      // The file is large, so many changes in a row are written together. While
      // listening is under way, its own next save takes these along.
      clearTimeout(this.later);
      if (!this.running) this.later = setTimeout(() => void this.save().catch(() => {}), SAVE_AFTER);
    } catch {
      // At worst these songs are listened to again.
    }
  }

  /** Songs for a description, from what has been heard so far. */
  async search(text: string, count: number): Promise<string[]> {
    if (!(await this.enabled())) throw new Error('Smart playlists are not turned on.');
    const card = this.host.card();
    if (!card) throw new Error('The card is not connected.');
    await this.open(card.root);
    await this.load();
    const vector = await this.ask({ kind: 'describe', text });
    return closest(vector!, card.tracks, this.sounds, count).map((t) => t.path);
  }

  /** Songs for a playlist. Tags serve without the model; what has been heard adds to them. */
  async suggest(paths: string[], count: number): Promise<Suggestion[]> {
    const card = this.host.card();
    if (!card) return [];
    let sounds: ReadonlyMap<string, Sound> = new Map();
    // A file of sounds that cannot be read is reported by the smart playlist page.
    if (await this.enabled()) await this.open(card.root).then(() => (sounds = this.sounds), () => {});
    return suggest(paths, card.tracks, sounds, count);
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      await this.ask({ kind: 'load', cache: join(app.getPath('userData'), 'models') }, (percent) => {
        this.download = percent;
        void this.tell();
      });
      this.loaded = true;
    } catch (error) {
      this.close();
      throw new Error(`The sound model could not be loaded: ${(error as Error).message}`);
    } finally {
      this.download = null;
    }
  }

  private ask(question: Ask extends infer A ? (A extends { id: number } ? Omit<A, 'id'> : never) : never,
    download?: (percent: number) => void): Promise<Float32Array | undefined> {
    this.worker ??= this.spawn();
    const id = ++this.asked;
    return new Promise((done, fail) => {
      this.waiting.set(id, { done, fail, download });
      this.worker!.postMessage({ ...question, id });
    });
  }

  private spawn(): UtilityProcess {
    const worker = utilityProcess.fork(join(fileURLToPath(new URL('.', import.meta.url)), 'listener.js'), [], { serviceName: 'Rockbox UI sounds' });
    worker.on('message', (answer: Answer) => {
      const waiting = this.waiting.get(answer.id);
      if (!waiting) return;
      if ('download' in answer) return waiting.download?.(answer.download);
      this.waiting.delete(answer.id);
      if (answer.ok) waiting.done(answer.vector);
      else waiting.fail(new Error(answer.message));
    });
    worker.on('exit', () => {
      if (this.worker === worker) this.close();
    });
    return worker;
  }

  close(): void {
    const worker = this.worker;
    this.worker = null;
    this.loaded = false;
    for (const { fail } of this.waiting.values()) fail(new Error('the listening process stopped'));
    this.waiting.clear();
    worker?.kill();
  }
}
