# rockbox-ui: plan for the first version

A desktop app for managing the music and playlists on the SD card of a Rockbox player. Windows comes first; Mac and Linux are expected later.

## Ground rules

- **The SD card is the library.** The app reads it directly and keeps no second copy to sync.
- **The Music folder only gains files.** The app never deletes, renames, moves or overwrites anything in it.
- **Nothing changes without your say-so.** Edits are collected, shown to you, then written when you press Save.
- **Playlists are backed up** to the PC before they are rewritten.
- **A song is removed from the card only after you confirm it**, and only once the playlists that use it can be pointed at the copy you keep.

## Screens

| Screen | What you can do |
|---|---|
| Library | See every song on the card, sorted by title; search; sort by artist, album or time; add songs to a playlist |
| Albums and Artists | Browse covers and open one album or artist; right-click any song to jump to its album or artist |
| Playlists | Create, rename, delete; reorder by dragging; remove songs; get a warning before adding a repeat |
| Duplicates | See repeated playlist entries and songs stored twice; choose which copy to keep |
| Import | Pick Qobuz zips; preview what will be added; copy to both the card and the Music folder |

A **player bar** stays at the bottom of every screen: play, pause, previous, next, seek and volume. Double-click a song to play it from the card through the computer, or play a whole playlist in order. Listening never changes anything on the card.

A duplicate song means **the same audio**, even if tags or artwork differ. The same song from a different release with different audio is not one.

## Technology

- **Electron with TypeScript**, on Node.js 26, chosen because it runs on Windows, Mac and Linux and leaves room for a browser version
- **Audio:** the built-in browser engine plays FLAC and MP3 and can decode them to compare duplicates (to be confirmed with real files)
- **music-metadata** to read the tags in your files

File handling is kept apart from the screens, and anything specific to one system (finding the card and the Music folder) is kept apart from the rest. A browser version is not being built now.

## Build order

Each step ends with something you can try.

1. **Look and listen:** open the card, browse the library, view playlists, play songs. Read-only.
2. **Edit playlists:** editing, repeat warnings, backups, Save.
3. **Duplicates:** first repeated entries, then identical files, then same audio with different tags.
4. **Import:** Qobuz zip to the card and the Music folder.

Development and tests use a pretend card (a folder of sample files). The real card is not written to until you have tried a step and agreed.

## Details to respect

- Playlists are UTF-8 with LF line endings, and entries look like `/<microSD0>/Album/01 Song.flac`. The app writes the same form.
- The player's own database does not see changes made on the PC until it is updated on the player.
- Removing or moving a song can break the player's "resume" list if that song is in it.
- Playback stops if the card is unplugged, and the app must let go of a file before removing it.

## Not in the first version

Tag editing, ratings, play counts, smart playlists, format conversion, changing album art (it is shown, not edited), tidying the loose top-level files, and releases for Mac or Linux.
