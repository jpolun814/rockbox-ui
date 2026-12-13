/** The Duplicates screen: songs stored more than once, and which copy of each to keep. */
import type { DuplicateChoice, DuplicateCopy, DuplicateScan, Library, Track } from '../shared/types.js';
import { audioUrl, showArt } from './player.js';

interface Group {
  copies: DuplicateCopy[];
  keep: string;
  include: boolean;
}

export interface DuplicatesHost {
  library(): Library | null;
  play(track: Track): void;
  /** Called whenever the heading or the screen needs drawing again. */
  changed(): void;
  remove(choices: DuplicateChoice[]): Promise<void>;
  /** Why removing is not possible right now, or null when it is. */
  blocked(): string | null;
}

const container = () => document.getElementById('dupes')!;
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

type Marks = Record<string, string>;

/**
 * Decoding takes a second or two a song, so each answer is kept on the card for as long
 * as the file is unchanged. `used` collects the ones this check needed.
 */
async function soundOf(copy: DuplicateCopy, sampleRate: number, channels: number, known: Marks, used: Marks): Promise<string> {
  const key = `${copy.path}:${copy.size}:${copy.mtimeMs}`;
  const sound = known[key] ?? await decodedHash(copy.path, sampleRate, channels);
  used[key] = sound;
  return sound;
}

/** Runs the jobs a few at a time. */
async function inParallel(jobs: (() => Promise<void>)[], width: number): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < jobs.length) await jobs[next++]!();
  }));
}

/** A fingerprint of the sound itself, for files that stored it differently. */
async function decodedHash(path: string, sampleRate: number, channels: number): Promise<string> {
  const data = await (await fetch(audioUrl(path))).arrayBuffer();
  // Decoding at the file's own rate avoids any resampling.
  const audio = await new OfflineAudioContext(channels, 1, sampleRate).decodeAudioData(data);
  const hashes: number[] = [audio.length];
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const digest = await crypto.subtle.digest('SHA-256', audio.getChannelData(channel) as Float32Array<ArrayBuffer>);
    hashes.push(...new Uint8Array(digest));
  }
  return hashes.join('.');
}

export class Duplicates {
  private groups: Group[] | null = null;
  private status = '';
  /** Songs that could not be decoded, so were not compared. */
  private failed = 0;
  /** Goes up whenever the card changes, so a check still running is thrown away. */
  private run = 0;
  private working = false;
  private fraction = 0;

  constructor(private readonly host: DuplicatesHost) {}

  forget(): void {
    this.run++;
    this.groups = null;
    this.working = false;
    this.status = '';
  }

  progress(done: number, total: number): void {
    if (!this.working) return;
    this.fraction = done / total;
    this.status = `Checking the card… ${Math.round(this.fraction * 100)}%`;
    this.host.changed();
  }

  summary(): string {
    if (!this.groups) return this.status;
    const extra = this.groups.reduce((sum, g) => sum + g.copies.length - 1, 0);
    const unchecked = this.failed ? `, ${this.failed} ${this.failed === 1 ? 'file' : 'files'} could not be checked` : '';
    return this.groups.length
      ? `${this.groups.length} ${this.groups.length === 1 ? 'song' : 'songs'} stored more than once, ${extra} extra ${extra === 1 ? 'copy' : 'copies'}${unchecked}`
      : `No song is stored more than once${unchecked}.`;
  }

  async check(scan: () => Promise<DuplicateScan>): Promise<void> {
    if (this.groups || this.working) return;
    const run = ++this.run;
    this.working = true;
    this.status = 'Checking the card…';
    this.fraction = 0;
    this.host.changed();
    try {
      const found = await scan();
      const groups = [...found.groups];
      const sound = new Map<string, string>();
      const total = found.unsure.reduce((sum, u) => sum + u.sounds.length, 0);
      const known = await window.card.soundMarks();
      const used: Marks = {};
      let done = 0;
      let failed = 0;
      await inParallel(found.unsure.flatMap(({ sounds, sampleRate, channels }) => sounds.map((same) => async () => {
        if (run !== this.run) return;
        const first = same[0]!;
        try {
          sound.set(first.path, await soundOf(first, sampleRate, channels, known, used));
        } catch {
          // It still matches its exact twins, just nothing else.
          sound.set(first.path, first.path);
          failed++;
        }
        if (run !== this.run) return;
        this.status = `Comparing audio… ${++done} of ${total}`;
        this.fraction = done / total;
        this.host.changed();
      })), 4);
      if (run !== this.run) return;
      await window.card.saveSoundMarks(used);
      this.failed = failed;
      for (const { sounds } of found.unsure) {
        const bySound = new Map<string, DuplicateCopy[]>();
        for (const same of sounds) {
          const key = sound.get(same[0]!.path)!;
          bySound.set(key, [...(bySound.get(key) ?? []), ...same]);
        }
        groups.push(...[...bySound.values()].filter((copies) => copies.length > 1));
      }
      this.failed += found.skipped;
      if (run !== this.run) return;
      this.groups = groups.map((copies) => ({ copies, keep: this.suggest(copies), include: true }))
        .sort((a, b) => a.keep.localeCompare(b.keep));
      this.status = '';
    } catch (error) {
      if (run !== this.run) return;
      this.status = `Could not check the card: ${(error as Error).message}`;
    }
    this.working = false;
    this.host.changed();
  }

  private playlistsUsing(path: string): string[] {
    return (this.host.library()?.playlists ?? [])
      .filter((p) => p.entries.some((e) => e.path === path))
      .map((p) => p.name);
  }

  /** The copy in an album folder, then the one more playlists use, then the shorter path. */
  private suggest(copies: DuplicateCopy[]): string {
    const score = (c: DuplicateCopy) => (c.path.includes('/') ? 1000 : 0) + this.playlistsUsing(c.path).length;
    return [...copies].sort((a, b) => score(b) - score(a) || a.path.length - b.path.length)[0]!.path;
  }

  private choices(): DuplicateChoice[] {
    return (this.groups ?? []).filter((g) => g.include).map((g) => ({
      keep: g.copies.find((c) => c.path === g.keep)!,
      remove: g.copies.filter((c) => c.path !== g.keep),
    }));
  }

  render(): void {
    const library = this.host.library();
    if (!library || !this.groups?.length) {
      if (library && this.working) {
        const wait = document.createElement('div');
        wait.className = 'dupe-wait';
        const bar = document.createElement('progress');
        bar.value = this.fraction;
        bar.setAttribute('aria-label', 'Progress');
        const words = document.createElement('p');
        words.textContent = 'Songs that could be copies are compared by their sound, so one with different tags or artwork is still found. This can take a few minutes.';
        wait.append(bar, words);
        container().replaceChildren(wait);
        return;
      }
      const none = document.createElement('p');
      none.className = 'dupe-wait';
      none.textContent = 'Every song on the card is there just once.';
      container().replaceChildren(...(library && this.groups ? [none] : []));
      return;
    }
    const tracks = new Map(library.tracks.map((t) => [t.path, t]));
    const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
      const made = document.createElement(tag);
      made.textContent = text;
      made.className = className;
      return made;
    };

    const bar = element('div', '', 'dupe-bar');
    const choices = this.choices();
    const files = choices.flatMap((c) => c.remove);
    const button = element('button', `Remove ${files.length} extra ${files.length === 1 ? 'copy' : 'copies'}`);
    const blocked = this.host.blocked();
    button.disabled = !files.length || !!blocked;
    button.onclick = () => void this.host.remove(this.choices());
    const note = blocked ?? `Frees ${megabytes(files.reduce((sum, f) => sum + f.size, 0))} on the card. You can undo this.`;
    bar.append(button, element('span', note));

    const sections = this.groups.map((group, index) => {
      const section = element('section', '', 'dupe');
      const head = element('label', '', 'dupe-head');
      const include = element('input');
      include.type = 'checkbox';
      include.checked = group.include;
      include.onchange = () => {
        group.include = include.checked;
        this.render();
      };
      const identical = new Set(group.copies.map((c) => c.fileHash)).size === 1;
      const first = tracks.get(group.keep);
      head.append(
        include,
        element('strong', first ? [first.title, first.artist].filter(Boolean).join(', ') : group.keep),
        element('small', identical ? 'Identical files' : 'Same audio, different tags or artwork'),
      );
      section.append(head, ...group.copies.map((copy) => {
        const track = tracks.get(copy.path);
        const row = element('div', '', 'dupe-copy');
        const keep = element('input');
        keep.type = 'radio';
        keep.name = `keep-${index}`;
        keep.checked = copy.path === group.keep;
        keep.disabled = !group.include;
        keep.onchange = () => {
          group.keep = copy.path;
          this.render();
        };
        const choice = element('label', '', 'dupe-keep');
        choice.append(keep, element('span', !group.include ? 'Leave' : keep.checked ? 'Keep' : 'Remove'));
        const image = element('img', '', 'cover');
        image.alt = '';
        image.loading = 'lazy';
        showArt(image, copy.path);
        const used = this.playlistsUsing(copy.path);
        const text = element('div', '', 'dupe-text');
        text.append(
          element('div', copy.path),
          element('small', [
            track ? `${track.title} on ${track.album || 'no album'}` : '',
            megabytes(copy.size),
            used.length ? `in ${used.join(', ')}` : 'in no playlist',
          ].filter(Boolean).join(', ')),
        );
        const play = element('button', '▶');
        play.title = 'Play this copy';
        play.onclick = () => track && this.host.play(track);
        row.append(choice, image, text, play);
        return row;
      }));
      return section;
    });
    container().replaceChildren(bar, ...sections);
  }
}
