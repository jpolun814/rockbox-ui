// Opens the app on a practice card: your own playlists, song names and covers, with
// silence in place of each song. The real card is only read. Delete the practice folder
// to start over.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseFile } from 'music-metadata';
import { ZipFile } from 'yazl';
import { findDuplicates } from '../dist/core/duplicates.js';
import { findCard } from '../dist/core/find-card.js';
import { readLibrary } from '../dist/core/library.js';
import { PRACTICE_MARKER } from '../dist/core/save.js';
import { flac, makeFakeCard } from './fake-card.mjs';

const target = join(process.env.LOCALAPPDATA ?? homedir(), 'rockbox-ui-practice-card');

// Changing this rebuilds practice cards made by earlier versions.
const MARKER_TEXT = 'Practice card made by rockbox-ui, version 3.\n';

async function build() {
  const write = (path, data) => {
    mkdirSync(dirname(join(target, path)), { recursive: true });
    writeFileSync(join(target, path), data);
  };
  const real = await findCard();
  if (!real) {
    console.log('No player found, so the practice card gets a few made-up songs.');
    makeFakeCard(target);
  } else {
    console.log(`Copying song names and playlists from ${real} (about half a minute)…`);
    const library = await readLibrary(real);
    // Songs stored more than once on the real card share a mark, so the practice card
    // has the same duplicates. (Copies that only decoding would reveal are not carried over.)
    console.log('Looking for duplicate songs…');
    const marks = new Map(library.tracks.map((track, index) => [track.path, index + 1]));
    const { groups, unsure } = await findDuplicates(real, library.tracks.map((t) => t.path));
    for (const group of [...groups, ...unsure.flatMap((u) => u.sounds)]) for (const copy of group) marks.set(copy.path, marks.get(group[0].path));
    for (const track of library.tracks) {
      const tags = { title: track.title, artist: track.artist, album: track.album };
      if (track.albumArtist) tags.albumartist = track.albumArtist;
      if (track.trackNo !== null) tags.tracknumber = track.trackNo;
      if (track.discNo !== null) tags.discnumber = track.discNo;
      // MP3 names are kept so playlists still match; they just will not play.
      write(track.path, track.path.toLowerCase().endsWith('.flac') ? flac({ seconds: Math.max(1, track.duration ?? 1), tags, mark: marks.get(track.path) }) : '');
    }
    // One cover per album folder, so the practice card has pictures too.
    const folders = new Set();
    for (const track of library.tracks) {
      const folder = posix.dirname(track.path);
      if (folder === '.' || folders.has(folder)) continue;
      folders.add(folder);
      const picture = await parseFile(join(real, track.path)).then((m) => m.common.picture?.[0], () => null);
      if (picture) write(`${folder}/cover.${picture.format.includes('png') ? 'png' : 'jpg'}`, picture.data);
    }
    mkdirSync(join(target, 'Playlists'), { recursive: true });
    for (const name of await readdir(join(real, 'Playlists')).catch(() => [])) {
      await copyFile(join(real, 'Playlists', name), join(target, 'Playlists', name));
    }
  }
  write(PRACTICE_MARKER, MARKER_TEXT);
}

const marker = join(target, PRACTICE_MARKER);
if (!existsSync(marker) || readFileSync(marker, 'utf8') !== MARKER_TEXT) {
  // From an earlier version, or left over from an interrupted build.
  rmSync(target, { recursive: true, force: true });
  rmSync(`${target}-music`, { recursive: true, force: true });
  await build();
}
mkdirSync(`${target}-music`, { recursive: true });

// A made-up album to try the Import screen with, laid out like a downloaded album.
const sample = join(`${target}-downloads`, 'Practice Band - Practice Album.zip');
if (!existsSync(sample)) {
  mkdirSync(dirname(sample), { recursive: true });
  const zip = new ZipFile();
  for (const [number, title, hertz] of [[1, 'Low Tone', 262], [2, 'Middle Tone', 330], [3, 'High Tone', 392]]) {
    const tags = { title, artist: 'Practice Band', albumartist: 'Practice Band', album: 'Practice Album', tracknumber: number };
    zip.addBuffer(flac({ seconds: 5, hertz, tags }), `Practice Band - Practice Album/0${number} ${title}.flac`);
  }
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(sample));
}
console.log(`Practice zip: ${sample}`);
console.log(`Practice card: ${target}`);
if (process.argv.includes('--build-only')) process.exit(0);

const electron = createRequire(import.meta.url)('electron');
spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, ROCKBOX_UI_CARD: target } })
  .on('exit', (code) => process.exit(code ?? 0));
