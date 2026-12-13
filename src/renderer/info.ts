/** One song or several: what is known about them, and the fields that can be changed. */
import { canTag } from '../shared/formats.js';
import type { SongEdit, TagChange, TagName, Track } from '../shared/types.js';
import { added, lastPlayed, quality, stars } from './columns.js';
import { clock, showArt } from './player.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const dialog = () => byId<HTMLDialogElement>('info');

const VALUES: Record<TagName, (t: Track) => string> = {
  title: (t) => t.title,
  artist: (t) => t.artist,
  album: (t) => t.album,
  albumArtist: (t) => t.albumArtist,
  genre: (t) => t.genres.join(', '),
  year: (t) => (t.year === null ? '' : String(t.year)),
  trackNo: (t) => (t.trackNo === null ? '' : String(t.trackNo)),
  discNo: (t) => (t.discNo === null ? '' : String(t.discNo)),
  composer: (t) => t.composer,
};
const NUMBERS = new Set<TagName>(['year', 'trackNo', 'discNo']);

/** Tags most people would recognise, offered whether or not a file has them. */
const OFFERED = ['COMMENT', 'GROUPING', 'LABEL'];
const sentence = (key: string) => (OFFERED.includes(key) ? key[0] + key.slice(1).toLowerCase() : key);

/** Which opening of the window a late answer belongs to. */
let shown = 0;

interface OtherTags {
  /** What was changed, by name, or a reason it cannot be saved. */
  changes(): Record<string, string[]> | string;
}

/** The boxes for every other tag, built from what each file holds. */
function otherTags(files: readonly [string, string][][]): OtherTags {
  const box = byId('info-other');
  const perFile = files.map((tags) => {
    const byName = new Map<string, string[]>();
    for (const [key, value] of tags) byName.set(key, [...(byName.get(key) ?? []), value]);
    return byName;
  });
  const names = [...new Set([...OFFERED, ...perFile.flatMap((f) => [...f.keys()])])];
  const rows: { key: string; input: HTMLInputElement | HTMLTextAreaElement; was: string; removed: boolean }[] = [];

  const removeButton = (name: string, run: () => void) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'remove-tag';
    button.textContent = '✕';
    button.title = 'Remove this tag';
    button.setAttribute('aria-label', `Remove ${name}`);
    button.onclick = run;
    return button;
  };

  const field = (key: string, value: string, mixed: boolean) => {
    const label = document.createElement('label');
    const words = document.createElement('span');
    words.textContent = sentence(key);
    const input = document.createElement(value.includes('\n') ? 'textarea' : 'input');
    input.value = value;
    input.placeholder = mixed ? 'Several values' : '';
    input.setAttribute('aria-label', sentence(key));
    label.append(words, input);
    const row = { key, input, was: input.value, removed: false };
    rows.push(row);
    const line = document.createElement('div');
    line.className = 'tag';
    line.append(label);
    // The boxes offered to every song stay; emptying one is enough.
    if (!OFFERED.includes(key)) {
      line.append(removeButton(sentence(key), () => {
        row.removed = true;
        line.remove();
      }));
    }
    return line;
  };
  box.replaceChildren(...names.flatMap((key) => {
    const each = perFile.map((f) => f.get(key) ?? []);
    const same = each.every((values) => JSON.stringify(values) === JSON.stringify(each[0]));
    // A name a file holds twice gets a box for each.
    const values = same && each[0]!.length ? each[0]! : [''];
    return values.map((value) => field(key, value, !same));
  }));

  const added: [HTMLInputElement, HTMLInputElement][] = [];
  const add = document.createElement('button');
  add.type = 'button';
  add.textContent = 'Add a tag';
  add.onclick = () => {
    const row = document.createElement('div');
    row.className = 'new-tag';
    const [key, value] = [document.createElement('input'), document.createElement('input')];
    key.placeholder = 'Name, such as MOOD';
    key.setAttribute('aria-label', 'New tag name');
    value.placeholder = 'Value';
    value.setAttribute('aria-label', 'New tag value');
    const entry: [HTMLInputElement, HTMLInputElement] = [key, value];
    row.append(key, value, removeButton('the new tag', () => {
      added.splice(added.indexOf(entry), 1);
      row.remove();
    }));
    add.before(row);
    added.push(entry);
    key.focus();
  };
  box.append(add);

  return {
    changes() {
      const changed = new Set(rows.filter((r) => r.removed || r.input.value !== r.was).map((r) => r.key));
      const result: Record<string, string[]> = {};
      for (const key of changed) result[key] = rows.filter((r) => r.key === key && !r.removed).map((r) => r.input.value).filter(Boolean);
      for (const [name, value] of added) {
        const key = name.value.trim().toUpperCase();
        if (!key && !value.value) continue;
        if (!key) return 'Give the new tag a name.';
        if (!/^[ -<>-}]+$/.test(key)) return `"${name.value}" cannot be used as a tag name.`;
        if (names.includes(key)) return `${sentence(key)} already has a box above.`;
        if (value.value) result[key] = [...(result[key] ?? []), value.value];
      }
      return result;
    },
  };
}

/** Saves a change; resolves with what went wrong, or null. */
export type SaveEdit = (edit: SongEdit) => Promise<string | null>;

function facts(list: readonly Track[]): [string, string][] {
  const size = `${(list.reduce((sum, t) => sum + t.size, 0) / 1e6).toFixed(1)} MB`;
  const track = list[0]!;
  if (list.length > 1) return [['Size', size]];
  return [
    ['Label', track.label],
    ['Length', track.duration === null ? '' : clock(track.duration)],
    ['Quality', quality(track)],
    ['Bit rate', track.bitrate ? `${Math.round(track.bitrate / 1000)} kbps` : ''],
    ['Size', size],
    ['Added', added(track)],
    ['Plays', track.history ? String(track.history.plays) : ''],
    ['Last played', lastPlayed(track)],
    ['Rating', track.history ? stars(track.history.rating) : ''],
    ['File', track.path],
  ];
}

export function showInfo(
  list: readonly Track[], save: SaveEdit, read: (paths: string[]) => Promise<[string, string][][]>,
): void {
  const first = list[0];
  if (!first) return;
  const one = list.length === 1;
  const editable = list.every((t) => canTag(t.path) && t.readable);
  const file = first.path.slice(first.path.lastIndexOf('/') + 1);
  const dot = file.lastIndexOf('.');
  const stem = file.slice(0, dot);

  byId('info-title').textContent = one ? first.title : `${list.length} songs`;
  const art = byId<HTMLImageElement>('info-art');
  showArt(art, list.map((t) => t.path), true);
  byId('info-cover-buttons').hidden = !editable;
  byId('info-note').textContent = !editable ? 'Tags and cover pictures can be changed in FLAC, MP3 and M4A files.'
    : one ? '' : 'Only what you change is saved, to every one of these songs.';

  // What each box started as, to tell what was changed.
  const initial = new Map<HTMLInputElement, string>();
  for (const input of byId('info-fields').querySelectorAll('input')) {
    const values = new Set(list.map(VALUES[input.name as TagName]));
    input.value = values.size === 1 ? [...values][0]! : '';
    input.placeholder = values.size === 1 ? '' : 'Several values';
    input.disabled = !editable;
    const label = input.closest('label')!;
    label.hidden = !one && label.dataset.single !== undefined;
    initial.set(input, input.value);
  }

  byId('info-name-row').hidden = !one;
  const name = byId<HTMLInputElement>('info-name');
  name.value = stem;
  byId('info-extension').textContent = file.slice(dot);

  byId('info-list').replaceChildren(...facts(list).filter(([, value]) => value).flatMap(([label, value]) => {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    return [term, detail];
  }));

  const more = byId<HTMLDetailsElement>('info-more');
  more.hidden = !editable;
  more.open = false;
  byId('info-other').replaceChildren();
  const opening = ++shown;
  let others: OtherTags | null = null;
  if (editable) {
    read(list.map((t) => t.path)).then(
      (files) => { if (opening === shown) others = otherTags(files); },
      (error: Error) => { if (opening === shown) byId('info-other').textContent = `Could not read them: ${error.message}`; },
    );
  }

  let cover: Uint8Array | null | undefined;
  const picker = byId<HTMLInputElement>('info-cover-file');
  picker.value = '';
  byId('info-cover').onclick = () => picker.click();
  const preview = (source: string) => {
    art.onload = art.onerror = null;
    art.src = source;
  };
  picker.onchange = async () => {
    const chosen = picker.files?.[0];
    if (!chosen) return;
    cover = new Uint8Array(await chosen.arrayBuffer());
    preview(URL.createObjectURL(chosen));
  };
  byId('info-cover-remove').onclick = () => {
    cover = null;
    preview('default-cover.svg');
  };

  const problem = byId('info-problem');
  const button = byId<HTMLButtonElement>('info-save');
  problem.textContent = '';
  button.disabled = false;
  byId('info-close').onclick = () => dialog().close();
  byId<HTMLFormElement>('info-form').onsubmit = async (event) => {
    event.preventDefault();
    const tags: TagChange = {};
    for (const [input, was] of initial) {
      if (input.value === was) continue;
      const field = input.name as TagName;
      const value = input.value.trim();
      if (NUMBERS.has(field) && !/^\d{0,4}$/.test(value)) {
        problem.textContent = `${input.closest('label')!.textContent!.trim()} must be a number.`;
        return;
      }
      tags[field] = value;
    }
    const other = others?.changes() ?? {};
    if (typeof other === 'string') {
      problem.textContent = other;
      return;
    }
    const renamed = one && name.value !== stem ? name.value : undefined;
    const nothing = !Object.keys(tags).length && !Object.keys(other).length;
    if (nothing && cover === undefined && renamed === undefined) return dialog().close();
    button.disabled = true;
    problem.textContent = 'Saving…';
    const failed = await save({
      paths: list.map((t) => t.path), tags, other,
      ...(cover === undefined ? {} : { cover }),
      ...(renamed === undefined ? {} : { name: renamed }),
    });
    button.disabled = false;
    problem.textContent = failed ?? '';
    if (!failed) dialog().close();
  };
  dialog().showModal();
}
