/**
 * The only code that deletes songs from a card. A song goes only while another copy of it
 * stays, and only after every playlist that used it points at that copy instead.
 * Nothing outside the card is touched.
 */
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { extname, join, posix } from 'node:path';
import { isAudio } from '../shared/formats.js';
import type { DuplicateChoice, PlaylistChange } from '../shared/types.js';
import { playlistFolder } from './rockbox.js';
import { cardPath, parsePlaylist, pathKey } from './playlist.js';
import { PRACTICE_MARKER, savePlaylists } from './save.js';

/**
 * Turned on after the card's owner tried removal on the practice card. When off,
 * only a practice card can have songs removed.
 */
const REAL_CARD_REMOVAL = true;

export async function canRemove(root: string): Promise<boolean> {
  return REAL_CARD_REMOVAL || stat(join(root, PRACTICE_MARKER)).then(() => true, () => false);
}

export interface RemovalPlan {
  /** Paths from the card's root. */
  files: string[];
  changes: PlaylistChange[];
  /** What will happen to the playlists, one line each. */
  summary: string[];
}

async function playlistFiles(root: string, folder = ''): Promise<string[]> {
  const found: string[] = [];
  for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
    if (item.name.startsWith('.') || item.name.toLowerCase() === 'system volume information') continue;
    const path = folder ? `${folder}/${item.name}` : item.name;
    if (item.isDirectory()) found.push(...(await playlistFiles(root, path)));
    else if (/\.m3u8?$/i.test(item.name)) found.push(path);
  }
  return found;
}

/** Works out everything a removal would do, and refuses if any part of it is unsafe. */
export async function planRemoval(root: string, choices: readonly DuplicateChoice[]): Promise<RemovalPlan> {
  const replacement = new Map<string, string>();
  const keepers = new Set(choices.map((c) => pathKey(c.keep.path)));
  const files: string[] = [];
  for (const { keep, remove } of choices) {
    for (const copy of [keep, ...remove]) {
      if (cardPath(`/${copy.path}`, '') !== copy.path || !isAudio(copy.path)) {
        throw new Error(`"${copy.path}" is not a song on the card.`);
      }
      const now = await stat(join(root, copy.path)).catch(() => null);
      if (!now || now.size !== copy.size || now.mtimeMs !== copy.mtimeMs) {
        throw new Error(`"${copy.path}" has changed since the card was checked. Check again.`);
      }
    }
    for (const copy of remove) {
      const key = pathKey(copy.path);
      if (keepers.has(key) || replacement.has(key)) {
        throw new Error(`"${copy.path}" was chosen both to keep and to remove.`);
      }
      replacement.set(key, keep.path);
      files.push(copy.path);
    }
  }

  const catalog = await playlistFolder(root);
  const changes: PlaylistChange[] = [];
  const summary: string[] = [];
  for (const file of await playlistFiles(root)) {
    const folder = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    const text = await readFile(join(root, file), 'utf8');
    const lines = parsePlaylist(text).lines.map((line) => {
      const path = cardPath(line.raw, folder);
      return { ...line, key: path === null ? null : pathKey(path) };
    });
    const affected = new Set(lines.flatMap((l) => (l.key && replacement.has(l.key) ? [pathKey(replacement.get(l.key)!)] : [])));
    if (!affected.size) continue;
    if (folder.toLowerCase() !== catalog.toLowerCase() || text.includes(String.fromCharCode(0xfffd))) {
      throw new Error(`The playlist "${file}" uses one of these songs and cannot be updated safely.`);
    }
    let moved = 0;
    let dropped = 0;
    const listed = new Set<string>();
    const entries = lines.flatMap(({ raw, comments, key }) => {
      const keep = key ? replacement.get(key) : undefined;
      const target = keep ? pathKey(keep) : key;
      // A list that held both copies would now name one file twice.
      if (target && affected.has(target)) {
        if (listed.has(target)) {
          dropped++;
          return [];
        }
        listed.add(target);
      }
      if (!keep) return [{ raw, comments }];
      moved++;
      const volume = raw.match(/^\/<[^>]+>\//)?.[0] ?? '/';
      return [{ raw: volume + keep, comments }];
    });
    const name = posix.basename(file, extname(file));
    changes.push({ file: posix.basename(file), base: text, name, entries });
    const parts = [];
    if (moved) parts.push(`${moved} ${moved === 1 ? 'entry' : 'entries'} switched to the kept copy`);
    if (dropped) parts.push(`${dropped} ${dropped === 1 ? 'repeat' : 'repeats'} removed`);
    summary.push(`"${name}": ${parts.join(', ')}`);
  }
  return { files, changes, summary };
}

/** Returns where the old playlists were backed up, or null if none needed changing. */
export async function removeDuplicates(
  root: string,
  plan: RemovalPlan,
  backupFolder: string,
): Promise<string | null> {
  if (!(await canRemove(root))) throw new Error('Removing songs from this card is switched off.');
  // Playlists first: if anything stops this, no song has been deleted yet.
  const backup = plan.changes.length
    ? await savePlaylists(join(root, await playlistFolder(root)), plan.changes, backupFolder)
    : null;
  for (const file of plan.files) await rm(join(root, file));
  return backup;
}
