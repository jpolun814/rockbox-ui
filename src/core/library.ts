/** Reads a card. Nothing in this file writes to it. */
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, posix } from 'node:path';
import { parseFile } from 'music-metadata';
import { isAudio } from '../shared/formats.js';
import type { Library, Playlist, Track } from '../shared/types.js';
import { AUTOUPDATE, gainOff, isOn, LOGGING, readHistory, RECORDING } from './history.js';
import { pathKey, resolveEntries } from './playlist.js';
import { playlistFolder } from './rockbox.js';
import { ejectCommand } from './eject.js';

const PLAYLIST = new Set(['.m3u', '.m3u8']);
const SKIP_FOLDERS = new Set(['system volume information', '$recycle.bin']);

export async function findAudio(root: string, folder = ''): Promise<string[]> {
  const found: string[] = [];
  for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
    // Dot names cover .rockbox and the "._" files macOS leaves on cards.
    if (item.name.startsWith('.')) continue;
    const path = folder ? `${folder}/${item.name}` : item.name;
    if (item.isDirectory()) {
      if (!SKIP_FOLDERS.has(item.name.toLowerCase())) found.push(...(await findAudio(root, path)));
    } else if (item.isFile() && isAudio(item.name)) {
      found.push(path);
    }
  }
  return found;
}

export async function readTrack(root: string, path: string): Promise<Track> {
  const fileTitle = posix.basename(path, posix.extname(path));
  const folder = posix.dirname(path) === '.' ? '' : posix.basename(posix.dirname(path));
  const info = await stat(join(root, path)).catch(() => null);
  const file = {
    path,
    // Creation time is when the file was copied to the card. Some systems do not report it.
    added: info ? info.birthtimeMs || info.mtimeMs : 0,
    size: info?.size ?? 0,
    modified: info?.mtimeMs ?? 0,
    format: posix.extname(path).slice(1).toUpperCase(),
  };
  try {
    const { common, format } = await parseFile(join(root, path), { skipCovers: true });
    return {
      ...file,
      genres: common.genres ?? [],
      year: common.year ?? null,
      composer: common.composers?.join(', ') ?? '',
      label: common.labels?.join(', ') ?? '',
      sampleRate: format.sampleRate ?? null,
      bitDepth: format.bitsPerSample ?? null,
      bitrate: format.bitrate ?? null,
      title: common.title || fileTitle,
      artist: common.artist || common.albumArtist || '',
      albumArtist: common.albumArtist || common.artist || '',
      album: common.album || folder,
      trackNo: common.trackNumber ?? null,
      discNo: common.discNumber ?? null,
      duration: format.duration ?? null,
      readable: true,
      gain: common.replayGainTrackGain !== undefined,
      ...(/alac/i.test(format.codec ?? '') ? { unmeasurable: true as const } : {}),
    };
  } catch {
    return {
      ...file, title: fileTitle, artist: '', albumArtist: '', album: folder,
      trackNo: null, discNo: null, duration: null, readable: false, gain: false,
      genres: [], year: null, composer: '', label: '', sampleRate: null, bitDepth: null, bitrate: null,
    };
  }
}

export async function readPlaylists(
  root: string,
  folder: string,
  known: ReadonlyMap<string, string>,
): Promise<Playlist[]> {
  let names: string[];
  try {
    const items = await readdir(join(root, folder), { withFileTypes: true });
    names = items
      .filter((i) => i.isFile() && !i.name.startsWith('.') && PLAYLIST.has(extname(i.name).toLowerCase()))
      .map((i) => i.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const playlists = await Promise.all(
    names.map(async (fileName) => {
      const text = await readFile(join(root, folder, fileName), 'utf8');
      return {
        fileName,
        name: fileName.slice(0, -extname(fileName).length),
        entries: resolveEntries(text, folder, known),
        text,
        // Bytes that are not UTF-8 decode to this replacement character.
        readOnly: text.includes(String.fromCharCode(0xfffd)),
      };
    }),
  );
  return playlists.sort((a, b) => a.name.localeCompare(b.name));
}

export const knownPaths = (paths: readonly string[]) => new Map(paths.map((p) => [pathKey(p), p]));

/** Reads these songs, a few at a time: much faster than one by one without swamping the card. */
export async function readTracks(
  root: string,
  paths: readonly string[],
  onProgress: (done: number, total: number) => void = () => {},
): Promise<Track[]> {
  const tracks = new Array<Track>(paths.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < paths.length) {
      const index = next++;
      tracks[index] = await readTrack(root, paths[index]!);
      onProgress(++done, paths.length);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return tracks;
}

export async function readLibrary(
  root: string,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<Library> {
  return assemble(root, await readTracks(root, await findAudio(root), onProgress));
}

/** The library for these songs, with everything that is quick to read taken from the card. */
export async function assemble(root: string, songs: readonly Track[]): Promise<Library> {
  const tracks = songs.map(({ history, ...track }): Track => track);
  const history = await readHistory(root);
  for (const track of tracks) {
    const remembered = history?.get(pathKey(track.path));
    if (remembered) track.history = remembered;
  }
  const folder = await playlistFolder(root);
  const playlists = await readPlaylists(root, folder, knownPaths(tracks.map((t) => t.path)));
  return {
    root, tracks, playlists, playlistFolder: folder,
    canEject: ejectCommand(root) !== null,
    hasDatabase: history !== null, recording: await isOn(root, RECORDING), logging: await isOn(root, LOGGING),
    autoUpdate: await isOn(root, AUTOUPDATE), gainOff: await gainOff(root),
  };
}
