# Developing Rockbox UI

Electron and TypeScript. Needs Node.js 26. Electron was chosen to run on Windows, macOS and Linux. File handling is in `src/core`, apart from the screens, and finding the card is the one system-specific part of it.

## Ground rules

- The card is the library. What the app remembers about a card is kept on it, in `.rockbox/rockbox-ui` (`src/core/card-files.ts`), and can always be rebuilt or lost without harming music. Keep as little as possible on the computer.
- Music stored on the computer is never deleted, renamed, moved or overwritten.
- Nothing on the card changes without the user's say-so. Pressing a button that says what it does is enough; make the action undoable rather than adding "are you sure" pop-ups. Removing song files is the exception, and asks once.
- Playlists are backed up to the computer before they are rewritten.
- A song is removed from the card only once a copy is on the computer, so it can be put back, and the playlists that use it can be pointed at the kept copy.
- A duplicate means the same audio, even if tags or artwork differ.
- Tests and development use a pretend card, never a real one.

## Details to respect

- Playlists are UTF-8 with LF line endings, and entries look like `/<microSD0>/Album/01 Song.flac`. The app writes the same form.
- The player's database does not see changes made on the computer until it is updated on the player.
- Removing or moving a song can break the player's "resume" list if that song is in it.
- Playback stops if the card is unplugged, and the app must let go of a file before removing it.

## Themes

`src/shared/theme.ts` writes only a small part of Rockbox's theme language, for a 320x240 colour screen. `.github/workflows/themes.yml` builds Rockbox 4.0's `checkwps` for `erosqnative` and runs `scripts/check-themes.mjs` against it. Add any new tag to the designs in that script. The checker reads syntax only; how a theme looks still has to be seen on a player.

Themes are written only to `.rockbox/themes` and `.rockbox/wps`, and never over a theme without the app's marker and `design.json`.

## Play counts and ratings

`src/core/history.ts` reads Rockbox's database (`database_idx.tcd` and `database_4.tcd`; layout from `apps/tagcache.c` in Rockbox 4.0). A rating writes two numbers in a song's entry, the rating and the "changed" flag, in place, as Rockbox does itself. A rename rewrites the name in `database_4.tcd` and moves the positions that follow it, because Rockbox checks that each entry points exactly at its name when it loads the database into memory. Rockbox's own "Import Modifications" is no use for this: it skips songs that already have recorded plays.

`.rockbox/playback.log` has a line per play: `time:elapsed:length:path`, with times in the player's local time written as if UTC. A song stopped and resumed is logged twice, so time listened can be a little high.

## Changing songs

`src/core/tags.ts` picks the writer for a file: `flac.ts`, `id3.ts` or `mp4.ts`. Each returns the stretches of the file to replace, and `splice.ts` writes them, so the audio is carried over byte for byte and every change can be turned round. An MP4 file's `moov` box records where the audio is, so those positions move when it grows ahead of the audio. `src/core/rename.ts` renames a file and everything that refers to it by name. A tag change alters the file's time, so Rockbox's Update Now adds the song again and carries its statistics over by file name and length.

The small files in `scripts/fixtures` are one second of a tone, made with ffmpeg, for the tests and the practice card.

## Covers

Rockbox 4.0 shows only the first picture in a song, and only a JPEG that is not progressive; in M4A files it must also be a JFIF one (`apps/playback.c`, `lib/rbcodec/metadata`). Otherwise it looks for `.jpg`, `.jpeg` or `.bmp` files named after the song or album or `cover`, or `folder.jpg` (`apps/recorder/albumart.c`). `src/core/covers.ts` follows these rules.

## Volume

`src/shared/loudness.ts` is ReplayGain 2: BS.1770 loudness, with -18 LUFS as the target. FLAC and MP3 are decoded a piece at a time in a thread of the main process (`src/core/measure.ts`). AAC is decoded on the screen's side with Web Audio, which cannot decode Apple Lossless. Rockbox takes the first ReplayGain value it finds in a file, so the writers remove every older one.

Nothing is taken out of a file to make room, the seek table included. A file without padding is rewritten once, with 8 KB left spare, so later changes are written in place.

## Running

- `npm install`, then `npm start`.
- `npm test` builds and runs the tests.
- `npm run practice` opens a stand-in made from the connected card (your playlists and song names, silence for audio). It is kept in `%LOCALAPPDATA%\rockbox-ui-practice-card`, or in your home folder outside Windows; delete it to start over.
- `node scripts/fake-card.mjs <empty folder>` makes a small pretend card. Open it with "Choose folder…".

## Building and releasing

`npm run dist` makes the installer for the system it runs on, in `release/`.

On GitHub, `.github/workflows/build.yml` tests and builds on Windows, macOS and Linux for each push to `main` and each pull request.

To publish a release, run the **Build** workflow on `main` from the Actions tab with **release** set to patch, minor or major, or:

```
gh workflow run build.yml --ref main -f release=minor
```

The workflow counts up from the newest release tag, so the version is never set by hand: `package.json` stays at `0.0.0`. Once all three builds pass, it creates the tag and the release. A version that already exists is never changed or replaced; to fix a release, publish a new one.

## What is stored on the card

In `.rockbox/rockbox-ui`: `library.json` (what was read from each song), `covers.json` (songs given a cover of their own), `duplicates.json` (what duplicate checks have compared) and `sounds.bin` (what smart playlists have heard). All can be rebuilt. Settings turned on from the app are lines in `.rockbox/fixed.cfg`.

## Backup

`src/core/backup.ts` only reads the card. In the backup folder it never deletes or writes over a file: a changed one is moved to "Earlier versions" before the new copy takes its place, and each copy is read back and compared first. The one thing it removes is its own unfinished `.part-of-backup` file.

## Updates

`electron-updater` reads `latest.yml` (and `latest-linux.yml`) from the newest GitHub release, so those and the `.blockmap` files must stay among the release files. macOS builds are not signed, so they only link to the download page.

## Smart playlists

`src/main/listener.ts` runs the model in a utility process; `src/main/smart.ts` decides what it hears and when. A description and a song are both 512 numbers, compared by dot product. The model revision is pinned. Changing the model or how clips are chosen needs a new `MODEL` string in `src/core/sounds.ts`, so that old results are heard again.

Installers leave out the other systems' ONNX binaries (see `build` in package.json). onnxruntime-node ships none for Intel Macs.

A description is not compared as typed: see `asMusic` and `lookFor` in `src/shared/smart.ts`. The rule was chosen on 200 songs, by how few songs opposite words (happy and sad) shared and how often genre words found that genre.
