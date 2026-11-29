# Developing Rockbox UI

Electron and TypeScript. Needs Node.js 26. Electron was chosen to run on Windows, macOS and Linux. File handling is in `src/core`, apart from the screens, and finding the card is the one system-specific part of it.

## Ground rules

- The card is the library. The app reads it directly and keeps no second copy to sync.
- The Music folder only gains files. Nothing in it is deleted, renamed, moved or overwritten.
- Nothing on the card changes without the user's say-so.
- Playlists are backed up to the computer before they are rewritten.
- A song is removed from the card only after confirmation, and only once the playlists that use it can be pointed at the kept copy.
- A duplicate means the same audio, even if tags or artwork differ.
- Tests and development use a pretend card, never a real one.

## Details to respect

- Playlists are UTF-8 with LF line endings, and entries look like `/<microSD0>/Album/01 Song.flac`. The app writes the same form.
- The player's database does not see changes made on the computer until it is updated on the player.
- Removing or moving a song can break the player's "resume" list if that song is in it.
- Playback stops if the card is unplugged, and the app must let go of a file before removing it.

## Running

- `npm install`, then `npm start`.
- `npm test` builds and runs the tests.
- `npm run practice` opens a stand-in made from the connected card (your playlists and song names, silence for audio) with its own pretend Music folder. It is kept in `%LOCALAPPDATA%\rockbox-ui-practice-card`, or in your home folder outside Windows; delete it to start over. To try Import, pick the made-up album zip that the file window opens on.
- `node scripts/fake-card.mjs <empty folder>` makes a small pretend card. Open it with "Choose folder…".

## Safety switches

Saving, removing and importing can each be switched off for real cards, by the `REAL_CARD_…` constants in `src/core`, until they have been tried on a practice card. Import is currently off. When turning it on, update the note about it in the README.

## Building and releasing

`npm run dist` makes the installer for the system it runs on, in `release/`.

On GitHub, `.github/workflows/build.yml` tests and builds on Windows, macOS and Linux for each push to `main` and each pull request. To publish a release:

1. `npm version patch` (or `minor`, `major`). This updates the version, commits and tags it. For the first release of the current version, use `git tag -a v0.1.0 -m v0.1.0`.
2. `git push --follow-tags`

Once all three builds pass, the installers appear on a new release named after the tag.
