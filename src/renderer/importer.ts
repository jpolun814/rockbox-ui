/** The Import screen: choose zips, see what they would add, then add it. */
import { isAudio } from '../shared/formats.js';
import type { ImportFile, ImportPlan, ImportStatus } from '../shared/types.js';

export interface ImporterHost {
  /** Called whenever the heading or the screen needs drawing again. */
  changed(): void;
  imported(): void;
}

const container = () => document.getElementById('import')!;
const size = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const WORDS: Record<ImportStatus, string> = {
  add: 'will be added',
  have: 'already there',
  differs: 'a different file has this name, left alone',
  skip: 'not copied to the card',
};

export class Importer {
  private plan: ImportPlan | null = null;
  private status = '';
  private working = false;
  constructor(private readonly host: ImporterHost) {}

  /** The card changed, so what was worked out for it no longer holds. */
  forget(): void {
    if (this.working) return;
    this.plan = null;
    this.status = '';
  }

  progress(done: number, total: number): void {
    if (!this.working) return;
    this.status = `Copying… ${done} of ${total} files. Leave the player plugged in.`;
    this.host.changed();
  }

  summary(): string {
    return this.status || (this.plan ? '' : 'Add music from downloaded zip files.');
  }

  private async choose(): Promise<void> {
    this.working = true;
    this.status = 'Reading the zip files…';
    this.host.changed();
    try {
      const plan = await window.card.chooseZips();
      if (plan) this.plan = plan;
      this.status = '';
    } catch (error) {
      this.status = `Could not read them: ${(error as Error).message}`;
    }
    this.working = false;
    this.host.changed();
  }

  private async changeMusicFolder(): Promise<void> {
    try {
      const plan = await window.card.chooseMusicFolder();
      if (plan) this.plan = plan;
      this.status = '';
    } catch (error) {
      this.status = (error as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    }
    this.host.changed();
  }

  private async run(): Promise<void> {
    this.working = true;
    this.status = 'Copying…';
    this.host.changed();
    const result = await window.card.runImport();
    this.working = false;
    if (result.kind === 'cancelled') this.status = '';
    else {
      this.status = result.message;
      // A failed import may have added some files, so the old preview is out of date.
      this.plan = null;
      this.host.imported();
    }
    this.host.changed();
  }

  render(): void {
    const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
      const made = document.createElement(tag);
      made.textContent = text;
      made.className = className;
      return made;
    };
    const bar = element('div', '', 'dupe-bar');
    const pick = element('button', this.plan ? 'Choose other zips…' : 'Choose zip files…');
    pick.disabled = this.working;
    pick.onclick = () => void this.choose();
    bar.append(pick);

    const plan = this.plan;
    if (!plan) {
      container().replaceChildren(bar);
      return;
    }
    const adding = (f: ImportFile) => f.card === 'add' || f.music === 'add';
    const songs = plan.files.filter((f) => isAudio(f.path) && adding(f)).length;
    const go = element('button', songs ? `Import ${count(songs, 'song')}` : 'Import');
    go.disabled = this.working || !plan.allowed || !plan.files.some(adding) || plan.cardBytes > plan.cardFree;
    go.onclick = () => void this.run();
    bar.append(go, element('span', !plan.allowed
      ? 'Importing to this card is switched off.'
      : !plan.files.some(adding) ? 'Everything here is already on the card and in your Music folder.'
      : `Adds ${size(plan.cardBytes)} to the card, which has ${size(plan.cardFree)} free.`));

    const where = element('p', `Card: ${plan.root}\nMusic folder: ${plan.music} `, 'where');
    const change = element('button', 'Change…');
    change.disabled = this.working;
    change.onclick = () => void this.changeMusicFolder();
    where.append(change);
    const problems = plan.problems.map((p) => element('p', p, 'problem'));

    const folders = new Map<string, ImportFile[]>();
    for (const file of plan.files) {
      const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
      folders.set(folder, [...(folders.get(folder) ?? []), file]);
    }
    const sections = [...folders].map(([folder, files]) => {
      const section = element('section', '', 'dupe');
      const head = element('div', '', 'dupe-head');
      const fresh = files.filter(adding).length;
      head.append(
        element('strong', folder || 'Songs without a folder'),
        element('small', fresh ? `${count(fresh, 'file')} to add` : 'nothing to add'),
      );
      section.append(head, ...files.map((file) => {
        const row = element('div', '', 'dupe-copy');
        const text = element('div', '', 'dupe-text');
        const state = file.card === file.music
          ? `Card and Music: ${WORDS[file.card]}`
          : `Card: ${WORDS[file.card]}. Music: ${WORDS[file.music]}`;
        text.append(element('div', file.path.slice(folder ? folder.length + 1 : 0)), element('small', state));
        row.append(text, element('small', size(file.size)));
        return row;
      }));
      return section;
    });
    container().replaceChildren(bar, where, ...problems, ...sections);
  }
}
