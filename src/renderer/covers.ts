/** The Covers screen: albums whose cover the player cannot show, and putting that right. */
import type { CoverProblem, Library, Track } from '../shared/types.js';
import { showArt } from './player.js';

export interface CoversHost {
  library(): Library | null;
  /** Called when the line under the heading needs drawing again. */
  changed(): void;
  fix(paths: string[]): Promise<void>;
  /** Opens the song info window, where a picture can be chosen. */
  edit(list: Track[]): void;
}

const container = () => document.getElementById('covers')!;
const number = new Intl.NumberFormat();
const several = (n: number, word: string) => `${number.format(n)} ${n === 1 ? word : `${word}s`}`;

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
  const made = document.createElement(tag);
  made.textContent = text;
  made.className = className;
  return made;
};

const SECTIONS: [CoverProblem['kind'], string][] = [
  ['hidden', 'The player shows no cover for these'],
  ['missing', 'No cover to show'],
  ['large', 'Larger than the player needs'],
];

export class Covers {
  private problems: CoverProblem[] | null = null;
  private unread = 0;
  private working: 'checking' | 'fixing' | null = null;
  private fraction = 0;
  private error = '';
  /** Goes up when the card changes, so that an answer about another card is thrown away. */
  private run = 0;

  constructor(private readonly host: CoversHost) {
    window.card.onCoverProgress((done, total) => {
      this.fraction = done / total;
      this.render();
    });
  }

  forget(): void {
    this.run++;
    this.problems = null;
    this.working = null;
    this.error = '';
  }

  get fixing(): boolean {
    return this.working === 'fixing';
  }

  summary(): string {
    if (this.error) return this.error;
    if (!this.problems || this.working) return '';
    const count = this.problems.filter((p) => p.kind !== 'large').length;
    const unread = this.unread ? `, ${several(this.unread, 'file')} could not be checked` : '';
    return `${count ? `${several(count, 'album')} without a cover on the player` : 'Every checked song has a cover the player can show'}${unread}`;
  }

  /** Looks at every song, the first time the screen is opened. */
  async check(): Promise<void> {
    if (this.problems || this.working) return;
    const run = this.run;
    this.working = 'checking';
    this.fraction = 0;
    this.error = '';
    this.render();
    try {
      const found = await window.card.checkCovers();
      if (run !== this.run) return;
      this.problems = found.problems;
      this.unread = found.unread;
    } catch (error) {
      if (run !== this.run) return;
      this.error = `Could not check the covers: ${(error as Error).message.replace(/^.*?Error: /, '')}`;
    }
    this.working = null;
    this.host.changed();
    this.render();
  }

  /** Looks again at songs that have just changed. */
  async recheck(paths: readonly string[]): Promise<void> {
    if (!this.problems || !paths.length) return;
    const run = this.run;
    const found = await window.card.checkCovers([...paths]).catch(() => null);
    if (!found || run !== this.run || !this.problems) return;
    const again = new Set(paths);
    const kept = this.problems.map((p) => ({ ...p, paths: p.paths.filter((path) => !again.has(path)) }));
    this.problems = [...kept.filter((p) => p.paths.length), ...found.problems]
      .sort((a, b) => a.album.localeCompare(b.album) || a.artist.localeCompare(b.artist));
    this.host.changed();
    this.render();
  }

  private async fix(problems: readonly CoverProblem[]): Promise<void> {
    if (this.working) return;
    const paths = problems.flatMap((p) => p.paths);
    const run = this.run;
    this.working = 'fixing';
    this.fraction = 0;
    this.render();
    await this.host.fix(paths);
    if (run !== this.run) return;
    this.working = null;
    await this.recheck(paths);
    this.render();
  }

  private row(problem: CoverProblem, tracks: Map<string, Track>): HTMLElement {
    const row = element('div', '', 'problem');
    const image = element('img', '', 'cover');
    image.alt = '';
    image.loading = 'lazy';
    showArt(image, problem.paths[0]!);
    const text = element('div', '', 'problem-text');
    const name = problem.album || tracks.get(problem.paths[0]!)?.title || problem.paths[0]!;
    text.append(
      element('div', [name, problem.artist].filter(Boolean).join(', ')),
      element('small', `${problem.reason}, ${several(problem.paths.length, 'song')}`),
    );
    const button = element('button', problem.fixable ? 'Fix' : 'Choose picture…');
    button.onclick = () => {
      if (problem.fixable) return void this.fix([problem]);
      this.host.edit(problem.paths.flatMap((p) => tracks.get(p) ?? []));
    };
    row.append(image, text, button);
    return row;
  }

  render(): void {
    const library = this.host.library();
    if (!library || container().hidden) return;
    if (this.working) {
      const wait = element('div', '', 'dupe-wait');
      const bar = element('progress');
      bar.value = this.fraction;
      bar.setAttribute('aria-label', 'Progress');
      wait.append(bar, element('p', this.working === 'checking' ? 'Looking at the cover in every song…' : 'Fixing covers…'));
      if (this.working === 'fixing') {
        const stop = element('button', 'Stop');
        stop.onclick = () => void window.card.cancelCovers();
        wait.append(stop);
      }
      container().replaceChildren(wait);
      return;
    }
    if (!this.problems) return container().replaceChildren();
    const tracks = new Map(library.tracks.map((t) => [t.path, t]));
    const listed = this.problems
      .map((p) => ({ ...p, paths: p.paths.filter((path) => tracks.has(path)) }))
      .filter((p) => p.paths.length);

    const bar = element('div', '', 'dupe-bar');
    const broken = listed.filter((p) => p.kind === 'hidden');
    if (broken.length) {
      const all = element('button', `Fix ${several(broken.length, 'album')}`, 'primary');
      all.onclick = () => void this.fix(broken);
      bar.append(all);
    }
    const again = element('button', 'Check again');
    again.onclick = () => {
      this.problems = null;
      this.host.changed();
      void this.check();
    };
    bar.append(again, element('span', broken.length ? 'Fixing saves a copy of the cover inside each song. You can undo it.' : ''));

    const sections = SECTIONS.flatMap(([kind, title]) => {
      const some = listed.filter((p) => p.kind === kind);
      if (!some.length) return [];
      const heading = element('div', '', 'problem-heading');
      heading.append(element('h2', title));
      if (kind === 'large') {
        const shrink = element('button', `Shrink ${several(some.length, 'album')}`);
        shrink.onclick = () => void this.fix(some);
        heading.append(shrink);
      }
      return [heading, ...some.map((p) => this.row(p, tracks))];
    });
    container().replaceChildren(bar, ...sections);
  }
}
