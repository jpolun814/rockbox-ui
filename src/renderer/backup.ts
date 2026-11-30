/** The backup page: where the copy goes, what it is missing, and making it. */
import type { BackupState, Library } from '../shared/types.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' });
const several = (n: number, word: string) => `${number.format(n)} ${n === 1 ? word : `${word}s`}`;
const size = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
  : bytes >= 1024 ** 2 ? `${Math.round(bytes / 1024 ** 2)} MB`
  : `${Math.ceil(bytes / 1024)} KB`;

export class Backup {
  private state: BackupState | null = null;
  private running = false;
  private looking = false;
  private progress = { done: 0, total: 0, path: '' };
  private outcome = '';
  private failed: string[] = [];

  constructor(private readonly host: { library(): Library | null }) {
    byId('backup-choose').onclick = () => void this.choose();
    byId('backup-start').onclick = () => void this.start();
    byId('backup-stop').onclick = () => void window.card.cancelBackup();
    byId('backup-open').onclick = () => void window.card.openBackup();
    window.card.onBackupProgress((done, total, path) => {
      this.progress = { done, total, path };
      this.draw();
    });
  }

  /** The card changed, so what is missing from the copy may have too. */
  forget(): void {
    if (this.running) return;
    this.state = null;
    this.outcome = '';
    this.failed = [];
  }

  /** Looks at the card and the copy again each time the page is opened. */
  async show(): Promise<void> {
    this.draw();
    if (this.state || this.running || this.looking) return;
    this.looking = true;
    this.draw();
    try {
      this.state = await window.card.backupState();
    } catch (error) {
      this.outcome = (error as Error).message;
    }
    this.looking = false;
    this.draw();
  }

  private async choose(): Promise<void> {
    try {
      if (!(await window.card.chooseBackup())) return;
      this.outcome = '';
    } catch (error) {
      // Electron puts its own words in front of ours.
      this.outcome = (error as Error).message.replace(/^.*?Error: /, '');
      this.draw();
      return;
    }
    this.state = null;
    this.failed = [];
    await this.show();
  }

  private async start(): Promise<void> {
    this.running = true;
    this.outcome = '';
    this.failed = [];
    this.progress = { done: 0, total: 0, path: '' };
    this.draw();
    try {
      const result = await window.card.runBackup();
      this.failed = result.failed;
      this.outcome = result.cancelled ? `Stopped after ${several(result.copied, 'file')}. The rest will be copied next time.`
        : result.failed.length ? `${several(result.failed.length, 'file')} could not be copied.`
        : `Copied ${several(result.copied, 'file')}.`;
    } catch (error) {
      this.outcome = `Not backed up: ${(error as Error).message.replace(/^.*?Error: /, '')}`;
    }
    this.running = false;
    this.state = null;
    await this.show();
  }

  private draw(): void {
    if (byId('backup').hidden || !this.host.library()) return;
    const state = this.state;
    const folder = state?.folder ?? null;
    const missing = state?.files ?? 0;
    byId('backup-title').textContent =
      this.running ? 'Backing up'
      : this.looking ? 'Looking at the card…'
      : !folder ? 'Keep a second copy of your music'
      : state!.problem ? 'The backup folder is not available'
      : missing ? `${several(missing, 'file')} to back up` : 'Your card is backed up';
    byId('backup-text').textContent =
      this.running ? this.progress.path
      : this.looking ? ''
      : !folder ? 'Everything on the card is copied to a folder you choose, on this computer or another drive. Later backups copy only what is new or changed. Nothing in the backup is ever deleted.'
      : state!.problem ? state!.problem
      : missing ? [state!.bytes && `${size(state!.bytes)} to copy`, state!.last && `last backed up ${date.format(state!.last)}`].filter(Boolean).join(', ')
      : state!.last ? `Last backed up ${date.format(state!.last)}` : '';
    const bar = byId<HTMLProgressElement>('backup-progress');
    bar.hidden = !this.running;
    bar.value = this.progress.total ? this.progress.done / this.progress.total : 0;
    byId('backup-where').hidden = !folder;
    byId('backup-folder').textContent = folder ?? '';
    const start = byId<HTMLButtonElement>('backup-start');
    start.hidden = this.running || !folder || !missing;
    byId('backup-stop').hidden = !this.running;
    const choose = byId<HTMLButtonElement>('backup-choose');
    choose.hidden = this.running || this.looking;
    choose.textContent = folder ? 'Change folder…' : 'Choose folder…';
    choose.className = folder ? '' : 'primary';
    byId('backup-open').hidden = this.running || !folder || !!state?.problem || !state?.last;
    byId('backup-outcome').textContent = this.outcome;
    byId('backup-failed').replaceChildren(...this.failed.slice(0, 50).map((line) => {
      const item = document.createElement('li');
      item.textContent = line;
      return item;
    }));
  }
}
