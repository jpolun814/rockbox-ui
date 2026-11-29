# Rockbox UI

Manage the music and playlists on your [Rockbox](https://www.rockbox.org/) player from your computer. It works directly on the player's card, so playlists you change on the player show up in the app the next time you connect it.

Rockbox UI is an independent project, not part of Rockbox.

## Compatibility

Tested with **Rockbox 4.0** on a HiFiWalker H2. Other versions and players have not been tried. The app works with ordinary files on the card (songs, `.m3u8` playlists and Rockbox's settings file), so many are likely to work.

## Install

Download the file for your computer from the project's **Releases** page.

| Computer | File |
|---|---|
| Windows | the `.exe` |
| Mac with Apple Silicon | the `.dmg` ending in `arm64` |
| Mac with an Intel processor | the `.dmg` ending in `x64` |
| Linux | the `.AppImage` |

The app is not signed with a paid developer certificate, so your computer may warn you the first time:

- **Windows:** choose **More info**, then **Run anyway**.
- **Mac:** drag the app to Applications and try to open it. Then go to **System Settings**, **Privacy & Security** and choose **Open Anyway**.
- **Linux:** allow the file to run as a program in its properties, or use `chmod +x`.

## Get started

1. Connect your player by USB and choose its storage (disk) mode, or put its card in a card reader.
2. Open Rockbox UI. It finds the card by itself. If it doesn't, click **Choose folder…** and pick the top level of the card, the folder that contains `.rockbox`.

Click **Rescan** if you change files on the card while the app is open. When you have finished, click **Eject** before unplugging. The space left on the card is shown beside it.

## Browse and play

- **Library** lists every song. Search it, or click a column heading to sort. **Not in any playlist** shows the songs you have not put anywhere yet.
- **Albums** and **Artists** show your music grouped.
- Right-click a song to play it, jump to its album or artist, or add it to a playlist.
- Right-click an album or artist to play all of it, or add all of it to a playlist.
- Double-click a song to play it on your computer. The space bar pauses, and your keyboard's media keys work too.

## Playlists

- Click **+ New playlist** to make one.
- Add songs by right-clicking them, dragging them onto a playlist's name, or using **Add to playlist**. Select several with Shift or Ctrl (Cmd on a Mac).
- Drag songs within a playlist to reorder them.
- If a playlist has repeated songs, **Show repeats only** lists them and **Remove all repeats** keeps one of each.
- If songs in a playlist have been moved or renamed, they show as missing. **Fix missing songs** finds them again, and right-clicking a missing song offers likely replacements.
- **Rename** and **Delete playlist** are above the song list. Deleting a playlist keeps its songs.

Nothing changes on the card until you click **Save**. **Undo** and **Discard changes** work until then.

## Duplicate songs

**Duplicates** finds songs stored on the card more than once, even if their tags or artwork differ. Choose which copy to keep, then remove the extras. Playlists are updated to use the copy you kept.

Different recordings or releases of a song are not treated as duplicates. For formats other than FLAC and MP3, only identical files are found.

## Keeping your music safe

- The app works on the card. It never changes or deletes the music stored on your computer.
- Removing duplicates deletes files from the card for good. It lists them and asks first, and one copy of each song is kept.
- Before playlists are changed, the old versions are copied to your computer:
  - Windows: `%APPDATA%\rockbox-ui\playlist-backups`
  - Mac: `~/Library/Application Support/rockbox-ui/playlist-backups`
  - Linux: `~/.config/rockbox-ui/playlist-backups`

## Questions

**My new songs or changes don't show in the player's database.** Rockbox keeps its own database. On the player, go to **Settings**, **General Settings**, **Database** and choose **Update Now**, or turn on **Auto Update**.

**Where does the app look for playlists?** In the player's playlist folder, normally `Playlists` at the top of the card. If you changed it in Rockbox, the app follows your setting.

**Which music formats work?** FLAC, MP3, AAC and ALAC (`.m4a`), Ogg Vorbis, Opus, WAV, AIFF, WavPack, Monkey's Audio, Musepack and WMA. Some of these cannot be played on the computer, but you can still organise them.
