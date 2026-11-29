# rockbox-ui

A desktop app for managing the music and playlists on a Rockbox player. See [PLAN.md](PLAN.md).

**So far:** browse songs, albums and artists, play them, edit playlists, and find songs stored more than once.

Removing duplicate songs deletes files from the card, after listing them and asking. A copy of each song stays on the card, and the Music folder is not touched.

Saving changes the playlist files on the card, after showing what will change. The versions being replaced are backed up to `%APPDATA%\rockbox-ui\playlist-backups`.

## Open it (Windows)

Plug in the player as a USB drive, then double-click `Start Rockbox UI.cmd`. A black window opens alongside the app; leave it open.

First time on a new computer: install Node.js 26, then run `npm install` in this folder.

## Try editing safely

Double-click `Try with a practice card.cmd`. It opens a copy with your own playlists and song names, with silence in place of each song, so saving there cannot harm anything. The first time needs the player plugged in. To start over, delete the folder `%LOCALAPPDATA%\rockbox-ui-practice-card`.

## Development

- `npm test` builds and runs the tests.
- `node scripts/fake-card.mjs <empty folder>` makes a pretend card. Open it with "Choose folder…".
