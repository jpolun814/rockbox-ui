/** What plays, and what comes after it. */
import type { Track } from './types.js';

export type Repeat = 'off' | 'all' | 'one';

export class Queue {
  current: Track | null = null;
  /** The list playback started from, kept for repeating and for turning shuffle off. */
  private context: Track[] = [];
  private history: Track[] = [];
  /** Added by hand with "Play next" or "Add to queue"; these go first. */
  private manual: Track[] = [];
  private rest: Track[] = [];
  shuffle = false;

  constructor(private readonly random: () => number = Math.random) {}

  private shuffled(tracks: readonly Track[]): Track[] {
    const mixed = [...tracks];
    for (let i = mixed.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [mixed[i], mixed[j]] = [mixed[j]!, mixed[i]!];
    }
    return mixed;
  }

  /** Starts a list at the given song; with shuffle on, everything else follows in random order. */
  start(context: readonly Track[], index: number): void {
    this.context = [...context];
    this.current = context[index] ?? null;
    this.history = this.shuffle ? [] : context.slice(0, index);
    this.rest = this.shuffle ? this.shuffled(context.filter((_, i) => i !== index)) : context.slice(index + 1);
  }

  setShuffle(on: boolean): void {
    this.shuffle = on;
    const at = this.current ? this.context.indexOf(this.current) : -1;
    this.rest = on
      ? this.shuffled(this.context.filter((_, i) => i !== at))
      : this.context.slice(at + 1);
  }

  /** Moves on; false when there is nothing left to play. */
  next(repeatAll: boolean): boolean {
    let following = this.manual.shift() ?? this.rest.shift();
    if (!following && repeatAll && this.context.length) {
      const round = this.shuffle ? this.shuffled(this.context) : [...this.context];
      following = round.shift();
      this.rest = round;
      this.history = [];
      this.current = null;
    }
    if (!following) return false;
    if (this.current) this.history.push(this.current);
    this.current = following;
    return true;
  }

  previous(): boolean {
    const last = this.history.pop();
    if (!last) return false;
    if (this.current) this.rest.unshift(this.current);
    this.current = last;
    return true;
  }

  /** With nothing playing, these start the queue off. */
  playNext(tracks: readonly Track[]): void {
    this.manual.unshift(...tracks);
  }

  add(tracks: readonly Track[]): void {
    this.manual.push(...tracks);
  }

  upcoming(): Track[] {
    return [...this.manual, ...this.rest];
  }

  remove(position: number): void {
    if (position < this.manual.length) this.manual.splice(position, 1);
    else this.rest.splice(position - this.manual.length, 1);
  }

  /** Skips straight to one of the upcoming songs. */
  jump(position: number): void {
    const target = this.upcoming()[position];
    if (!target) return;
    if (position < this.manual.length) this.manual.splice(0, position + 1);
    else {
      this.rest.splice(0, position - this.manual.length + 1);
      this.manual = [];
    }
    if (this.current) this.history.push(this.current);
    this.current = target;
  }

  clearUpcoming(): void {
    this.manual = [];
    this.rest = [];
  }

  clear(): void {
    this.current = null;
    this.context = [];
    this.history = [];
    this.clearUpcoming();
  }
}
