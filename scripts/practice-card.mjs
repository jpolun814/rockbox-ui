// Opens the app on a practice card: your own playlists, song names and covers, with
// silence or a short tone in place of each song. The real card is only read. Delete the practice folder
// to start over.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, cp, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFile } from 'music-metadata';
import { findDuplicates } from '../dist/core/duplicates.js';
import { findCard } from '../dist/core/find-card.js';
import { readLibrary } from '../dist/core/library.js';
import { writeSplices } from '../dist/core/splice.js';
import { planTags, readMeta } from '../dist/core/tags.js';
import { flac, makeFakeCard } from './fake-card.mjs';

/** Stand-ins for the formats that cannot be made up here. */
const fixture = (name) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));

const target = join(process.env.LOCALAPPDATA ?? homedir(), 'rockbox-ui-practice-card');

/** Says that a practice card was finished. */
const PRACTICE_MARKER = '.rockbox/rockbox-ui-practice';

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
    // Folders whose first song has been given its real cover.
    const covered = new Set();
    for (const track of library.tracks) {
      const tags = { title: track.title, artist: track.artist, album: track.album };
      if (track.albumArtist) tags.albumartist = track.albumArtist;
      if (track.trackNo !== null) tags.tracknumber = track.trackNo;
      if (track.discNo !== null) tags.discnumber = track.discNo;
      if (track.year !== null) tags.date = track.year;
      if (track.genres[0]) tags.genre = track.genres[0];
      if (track.composer) tags.composer = track.composer;
      if (track.label) tags.label = track.label;
      const kind = posix.extname(track.path).toLowerCase();
      if (kind === '.flac') {
        write(track.path, flac({ seconds: Math.max(1, track.duration ?? 1), tags, mark: marks.get(track.path) }));
      } else if (kind === '.mp3' || kind === '.m4a') {
        write(track.path, '');
        await copyFile(fixture(`tone${kind}`), join(target, track.path));
        const change = await planTags(target, track.path, { tags: {
          title: track.title, artist: track.artist, album: track.album, albumArtist: track.albumArtist,
          trackNo: String(track.trackNo ?? ''), year: String(track.year ?? ''), genre: track.genres.join(', '),
        } });
        if (change) await writeSplices(target, track.path, change.splices);
      } else {
        // The name is kept so playlists still match; it just will not play.
        write(track.path, '');
      }
      // One song in each folder carries the real song's cover, for the Covers page to look at.
      const folder = posix.dirname(track.path);
      if (covered.has(folder) || !['.flac', '.mp3', '.m4a'].includes(kind)) continue;
      covered.add(folder);
      const { shown } = await readMeta(real, track.path).catch(() => ({ shown: null }));
      if (!shown) continue;
      const change = await planTags(target, track.path, { shown: { item: shown.item } });
      if (change) await writeSplices(target, track.path, change.splices);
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
    // The player's fonts and themes, which the theme page works with.
    mkdirSync(join(target, '.rockbox'), { recursive: true });
    for (const kind of ['fonts', 'themes', 'wps']) {
      await cp(join(real, '.rockbox', kind), join(target, '.rockbox', kind), { recursive: true }).catch(() => {});
    }
    // The player's settings and database, for play counts and ratings.
    const kept = (await readdir(join(real, '.rockbox'))).filter((n) => n === 'config.cfg' || /^database_(idx|\d+)\.tcd$/.test(n));
    for (const name of kept) await copyFile(join(real, '.rockbox', name), join(target, '.rockbox', name));
  }
  write(PRACTICE_MARKER, 'Practice card made by rockbox-ui.\n');
}

const marker = join(target, PRACTICE_MARKER);
if (!existsSync(marker)) {
  // Anything there is left over from an interrupted build.
  rmSync(target, { recursive: true, force: true });
  await build();
}
console.log(`Practice card: ${target}`);
if (process.argv.includes('--build-only')) process.exit(0);

const electron = createRequire(import.meta.url)('electron');
spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, ROCKBOX_UI_CARD: target } })
  .on('exit', (code) => process.exit(code ?? 0));
