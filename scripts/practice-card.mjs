// Opens the app on a practice card: your own playlists, song names and covers, with
// silence in place of each song. The real card is only read. Delete the practice folder
// to start over.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { parseFile } from 'music-metadata';
import { findCard } from '../dist/core/find-card.js';
import { readLibrary } from '../dist/core/library.js';
import { PRACTICE_MARKER } from '../dist/core/save.js';
import { flac, makeFakeCard } from './fake-card.mjs';

const target = join(process.env.LOCALAPPDATA ?? homedir(), 'rockbox-ui-practice-card');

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
    for (const track of library.tracks) {
      const tags = { title: track.title, artist: track.artist, album: track.album };
      if (track.albumArtist) tags.albumartist = track.albumArtist;
      if (track.trackNo !== null) tags.tracknumber = track.trackNo;
      if (track.discNo !== null) tags.discnumber = track.discNo;
      // MP3 names are kept so playlists still match; they just will not play.
      write(track.path, track.path.toLowerCase().endsWith('.flac') ? flac({ seconds: track.duration ?? 1, tags }) : '');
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
  write(PRACTICE_MARKER, 'This folder is a practice card made by rockbox-ui.\n');
}

if (!existsSync(join(target, PRACTICE_MARKER))) {
  // Left over from an interrupted build.
  rmSync(target, { recursive: true, force: true });
  await build();
}
console.log(`Practice card: ${target}`);
if (process.argv.includes('--build-only')) process.exit(0);

const electron = createRequire(import.meta.url)('electron');
spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, ROCKBOX_UI_CARD: target } })
  .on('exit', (code) => process.exit(code ?? 0));
