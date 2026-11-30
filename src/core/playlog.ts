/**
 * Rockbox's playback log. The card is only read. Every line seen is also kept in a file
 * on the computer, because the player starts new logs as they fill and some of its
 * add-ons delete them.
 */
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseLog, type Play } from '../shared/listening.js';

/** "playback.log", and the full ones Rockbox sets aside as "playback_0001.log". */
const LOG = /^playback(_\d+)?\.log$/i;

const lines = (text: string) => text.split(/\r?\n/).filter((line) => parseLog(line).length);

const read = (path: string) =>
  readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });

/** One read at a time, as each may rewrite the copy on the computer. */
let busy: Promise<unknown> = Promise.resolve();

/** Everything ever logged, oldest first: what the card holds now and what was seen before. */
export function readPlays(root: string, archive: string): Promise<Play[]> {
  const result = busy.then(() => merge(root, archive));
  busy = result.catch(() => {});
  return result;
}

async function merge(root: string, archive: string): Promise<Play[]> {
  const folder = join(root, '.rockbox');
  const names = (await readdir(folder)).filter((n) => LOG.test(n));
  const kept = lines(await read(archive));
  const seen = new Set(kept);
  const before = seen.size;
  for (const name of names) {
    for (const line of lines(await read(join(folder, name)))) seen.add(line);
  }
  const all = [...seen];
  if (seen.size !== before) {
    await mkdir(dirname(archive), { recursive: true });
    // Whole or not at all: this may be the only copy of older lines.
    await writeFile(`${archive}.new`, `${all.join('\n')}\n`, 'utf8');
    await rename(`${archive}.new`, archive);
  }
  return parseLog(all.join('\n')).sort((a, b) => a.at - b.at);
}
