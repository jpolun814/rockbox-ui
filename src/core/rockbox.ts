/** What the player's own settings say about how its card is laid out. Read-only. */
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

const DEFAULT_PLAYLIST_FOLDER = 'Playlists';

/** The "playlist catalog directory" setting, as a path from the card's root. */
export async function playlistFolder(root: string): Promise<string> {
  const config = await readFile(join(root, '.rockbox', 'config.cfg'), 'utf8').catch(() => '');
  const value = config.match(/^playlist catalog directory:[ \t]*(.+?)[ \t]*\r?$/m)?.[1];
  if (!value) return DEFAULT_PLAYLIST_FOLDER;
  const path = posix.normalize(value.replace(/^\/(<[^>]+>)?/, '').replace(/^\/+|\/+$/g, '') || '.');
  // The top of the card, or anywhere outside it, is not a folder we will write playlists to.
  return path === '.' || path === '..' || path.startsWith('../') ? DEFAULT_PLAYLIST_FOLDER : path;
}
