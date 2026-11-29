/** Reads a card. Nothing in this file writes to it. */
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, posix } from 'node:path';
import { parseFile } from 'music-metadata';
import type { Library, Playlist, Track } from '../shared/types.js';
import { pathKey, resolveEntries } from './playlist.js';

const AUDIO = new Set(['.flac', '.mp3']);
const PLAYLIST = new Set(['.m3u', '.m3u8']);
const SKIP_FOLDERS = new Set(['system volume information', '$recycle.bin']);
const PLAYLIST_FOLDER = 'Playlists';

async function findAudio(root: string, folder = ''): Promise<string[]> {
  const found: string[] = [];
  for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
    // Dot names cover .rockbox and the "._" files macOS leaves on cards.
    if (item.name.startsWith('.')) continue;
    const path = folder ? `${folder}/${item.name}` : item.name;
    if (item.isDirectory()) {
      if (!SKIP_FOLDERS.has(item.name.toLowerCase())) found.push(...(await findAudio(root, path)));
    } else if (item.isFile() && AUDIO.has(extname(item.name).toLowerCase())) {
      found.push(path);
    }
  }
  return found;
}

async function readTrack(root: string, path: string): Promise<Track> {
  const fileTitle = posix.basename(path, posix.extname(path));
  const folder = posix.dirname(path) === '.' ? '' : posix.basename(posix.dirname(path));
  try {
    const { common, format } = await parseFile(join(root, path), { skipCovers: true });
    return {
      path,
      title: common.title || fileTitle,
      artist: common.artist || common.albumArtist || '',
      album: common.album || folder,
      trackNo: common.trackNumber ?? null,
      discNo: common.discNumber ?? null,
      duration: format.duration ?? null,
      readable: true,
    };
  } catch {
    return {
      path, title: fileTitle, artist: '', album: folder,
      trackNo: null, discNo: null, duration: null, readable: false,
    };
  }
}

async function readPlaylists(root: string, known: ReadonlyMap<string, string>): Promise<Playlist[]> {
  let names: string[];
  try {
    const items = await readdir(join(root, PLAYLIST_FOLDER), { withFileTypes: true });
    names = items
      .filter((i) => i.isFile() && !i.name.startsWith('.') && PLAYLIST.has(extname(i.name).toLowerCase()))
      .map((i) => i.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const playlists = await Promise.all(
    names.map(async (fileName) => ({
      fileName,
      name: fileName.slice(0, -extname(fileName).length),
      entries: resolveEntries(
        await readFile(join(root, PLAYLIST_FOLDER, fileName), 'utf8'),
        PLAYLIST_FOLDER,
        known,
      ),
    })),
  );
  return playlists.sort((a, b) => a.name.localeCompare(b.name));
}

export async function readLibrary(
  root: string,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<Library> {
  const paths = await findAudio(root);
  const tracks = new Array<Track>(paths.length);
  let next = 0;
  let done = 0;
  // A few files at a time: much faster than one by one without swamping the card.
  const worker = async () => {
    while (next < paths.length) {
      const index = next++;
      tracks[index] = await readTrack(root, paths[index]!);
      onProgress(++done, paths.length);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const known = new Map(paths.map((p) => [pathKey(p), p]));
  return { root, tracks, playlists: await readPlaylists(root, known) };
}
