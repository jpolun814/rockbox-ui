/** Rockbox's playback log, which is only read apart from renaming a song in it. */
import { readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { parseLog, type Play } from '../shared/listening.js';
import { writeFlushed } from './save.js';

/** "playback.log", and the full ones Rockbox sets aside as "playback_0001.log". */
const LOG = /^playback(_\d+)?\.log$/i;

const lines = (text: string) => text.split(/\r?\n/).filter((line) => parseLog(line).length);

const read = (path: string) =>
  readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });

const logFiles = async (root: string): Promise<string[]> => {
  const folder = join(root, '.rockbox');
  return (await readdir(folder)).filter((n) => LOG.test(n)).map((n) => join(folder, n));
};

/** Everything in the player's logs, oldest first. */
export async function readPlays(root: string): Promise<Play[]> {
  const all: string[] = [];
  for (const file of await logFiles(root)) all.push(...lines(await read(file)));
  return parseLog(all.join('\n')).sort((a, b) => a.at - b.at);
}

/** Keeps a renamed song's plays with it. */
export async function renameInLogs(root: string, from: string, to: string): Promise<void> {
  for (const file of await logFiles(root)) {
    const text = await read(file);
    // time:elapsed:length:path
    const next = text.replace(/^(\d+:\d+:\d+:\/(?:<[^>\r\n]*>\/)?)([^\r\n]+)/gm,
      (line, start: string, path: string) => (path.toLowerCase() === from.toLowerCase() ? start + to : line));
    if (next === text) continue;
    // Whole or not at all.
    await writeFlushed(`${file}.new`, next);
    await rename(`${file}.new`, file);
  }
}
