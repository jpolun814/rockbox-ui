# Rockbox UI

> [!WARNING]
> **About AI:** AI was used heavily to create this application, including its code, tests and documentation. I know, I hate it too. I just really wanted this thing to exist and didn't have the time to spend to learn how to make it myself. I'm putting this disclaimer here because I know that will bother some people and I want to be upfront about it. Anyway, the only AI feature in the application is [Smart Playlists](#smart-playlists), which finds songs that sound like your description. It uses a [LAION CLAP](https://github.com/LAION-AI/CLAP) machine learning model that runs on your computer, developed by Wu et al. in ["Large-scale Contrastive Language-Audio Pretraining with Feature Fusion and Keyword-to-Caption Augmentation"](https://arxiv.org/abs/2211.06687). If you turn Smart Playlists on, the same model also helps choose the suggested songs shown under a playlist.

Manage the music and playlists on your [Rockbox](https://www.rockbox.org/) player from your computer. It works directly on the player's card, so playlists you make on the player show up too.

Rockbox UI is an independent project, not part of Rockbox. It has been tested with Rockbox 4.0 on a HiFiWalker H2.

## Install

Download the file for your computer from the [Releases](https://github.com/jpolun814/rockbox-ui/releases/latest) page.

| Computer | File |
|---|---|
| Windows | the `.exe` |
| Mac with Apple Silicon | the `.dmg` ending in `arm64` |
| Mac with an Intel processor | the `.dmg` ending in `x64` |
| Linux | the `.AppImage` |

Your computer may warn you the first time, because the app is not signed with a paid certificate:

- **Windows:** choose **More info**, then **Run anyway**.
- **Mac:** drag the app to Applications and try to open it. Then go to **System Settings**, **Privacy & Security** and choose **Open Anyway**.
- **Linux:** allow the file to run as a program in its properties.

When a new version is out, an **Update** button appears at the bottom of the sidebar.

## Get started

1. Connect your player by USB and choose its storage (disk) mode, or put its card in a card reader.
2. Open Rockbox UI. If it does not find the card by itself, click **Choose folder…** and pick the card itself.
3. When you have finished, click the eject button before unplugging.

The first time takes a while, as every song is read. After that the card opens at once.

## Browse and play

- Browse by songs, albums, artists, genres or years, or see what was added recently.
- Click a column heading to sort, and right-click the headings to choose the columns.
- Right-click a song, album or artist to play it, queue it or add it to a playlist.
- Double-click a song to play it on your computer. **Up next** shows what is coming.
- **Not in any playlist**, on the Songs page, shows the songs you have not put anywhere yet.

## Playlists

- Click **New** beside **Playlists**, then drag songs onto its name, or select songs and click **Add to playlist**.
- Drag songs within a playlist to reorder them.
- Click **Save** to write your changes to the card. **Undo** takes them back.
- If a playlist has a song more than once, **Show repeats only** lists them and **Remove all repeats** keeps one of each.
- **Fix missing songs** finds songs that have been moved or renamed.
- **Import** and **Export** copy playlists to and from your computer as `.m3u8` files.
- **Suggested songs** appear under a playlist. Hover over the info icon beside one to see why.

## Edit songs

Right-click a song and choose **Song info** to change its title, artist, album, numbers, year, genre, composer, cover or file name. Select several songs first, or use **Edit album**, to change them together.

- Tags and covers can be changed in FLAC, MP3 and M4A files. Any song can be renamed.
- **More tags** holds the comment, grouping, label and everything else, and you can add your own.
- A renamed song keeps its place in playlists, its play count and its rating.

## Covers

**Covers** lists the albums whose cover your player cannot show, for example because it is a PNG. **Fix** makes each one a picture the player can use. For albums with no cover at all, **Choose picture…** lets you add one. It can also shrink covers that are larger than the player needs.

## Volume

**Volume** measures how loud each song is and notes it in the file, so your player can play them all at an even volume (ReplayGain). The sound itself is not changed. This works with FLAC, MP3 and AAC files; Apple Lossless files cannot be measured.

Measuring reads every song, and may need to save each one again, so the first time can take hours for a large collection over the player's cable. You can stop and carry on later. If your music is on a removable card, putting the card in a fast card reader is much quicker.

The player uses this unless **Settings**, **Playback Settings**, **Replaygain**, **Replaygain Type** is set to **Off**. There you can also choose between evening out single songs or whole albums.

## Play counts, ratings and stats

The app shows how often you have played each song on the player, and lets you rate songs by clicking the stars. To rate several, select them, right-click and choose **Rate…**. **Stats** shows your most played songs, artists, albums and genres.

- The player needs its database: **Settings**, **General Settings**, **Database**, **Initialize Now**. Only do this once, as it clears play counts and ratings.
- To count plays, **Gather Runtime Data** in the same menu must be on. Stats for a month or a year also need **Settings**, **Playback Settings**, **Logging**. The app offers to turn these on for you.

## Smart playlists

**Smart playlist** finds songs that sound like a description, such as "mellow acoustic, rainy evening".

Turn it on once to download the model (about 205 MB). Your music is not sent anywhere. The app then listens to your songs in the background, and you can search as soon as it has heard some. It works with FLAC and MP3, and is not available on Intel Macs.

## Duplicates

**Duplicates** finds songs that are on the card more than once, even if their tags or covers differ. Choose which copy to keep and remove the others. Your playlists are updated to match. Play counts and ratings of a removed copy are lost.

## Backup

**Backup** copies everything on the card to a folder you choose. Later backups copy only what is new or changed. Nothing in the backup is ever deleted.

## Themes

**Themes** lets you design your own look for players with a 320 by 240 colour screen. Start from a layout, drag the pieces where you want them, choose colours, fonts and a background, then click **Save to card**. On the player, choose **Settings**, **Theme Settings**, **Browse Theme Files**.

## Keyboard

On a Mac, use Cmd where this says Ctrl.

| Keys | Does |
|---|---|
| Space | Play or pause |
| Arrow keys, Page Up, Page Down, Home, End | Move through a list (with Shift, select) |
| Enter | Play the selected song |
| Ctrl+A | Select everything listed |
| Ctrl+F | Search |
| Ctrl+I | Song info |
| Ctrl+Z | Undo |
| Ctrl+S | Save |
| Delete | Remove from the playlist |
| Alt+Left | Back |
| Esc | Clear the search or selection |

## Your music is safe

The app never changes the music stored on your computer. Changes to the card can be undone until you make another or close the app, and copies of removed songs and replaced playlists are kept on your computer:

- Windows: `%APPDATA%\rockbox-ui`
- Mac: `~/Library/Application Support/rockbox-ui`
- Linux: `~/.config/rockbox-ui`

## Questions

**My changes don't show on the player.** Its database keeps its own copy of the tags. On the player, go to **Settings**, **General Settings**, **Database** and choose **Update Now**, or turn on **Auto Update**.

**Which music formats work?** You can organise and play FLAC, MP3, AAC, Apple Lossless, Ogg Vorbis, Opus, WAV, AIFF, WavPack, Monkey's Audio, Musepack and WMA. A few of these cannot be played on the computer.

**Something is wrong, or missing.** Open an issue on the [Issues](https://github.com/jpolun814/rockbox-ui/issues) page.

## License

Free to use, copy and change, under the [MIT License](LICENSE).
