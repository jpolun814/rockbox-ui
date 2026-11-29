# rockbox-ui

A desktop app for managing the music and playlists on a Rockbox player. See [PLAN.md](PLAN.md).

**So far (step 1):** browse the card, view playlists and play songs. Nothing is written to the card.

## Open it (Windows)

Plug in the player as a USB drive, then double-click `Start Rockbox UI.cmd`. A black window opens alongside the app; leave it open.

First time on a new computer: install Node.js 26, then run `npm install` in this folder.

## Development

- `npm test` builds and runs the tests.
- `node scripts/fake-card.mjs <empty folder>` makes a pretend card. Open it with "Choose folder…".
