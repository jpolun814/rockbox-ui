# Rockbox UI

> [!WARNING]
> **About AI:** AI was used heavily to create this application, including its code, tests and documentation. I know, I hate it too. I just really wanted this thing to exist and didn't have the time to spend to learn how to make it myself. I'm putting this disclaimer here because I know that will bother some people and I want to be upfront about it. Anyway, the only AI feature in the application is [Smart Playlists](#smart-playlists), which finds songs that sound like your description. It uses a [LAION CLAP](https://github.com/LAION-AI/CLAP) machine learning model that runs on your computer, developed by Wu et al. in ["Large-scale Contrastive Language-Audio Pretraining with Feature Fusion and Keyword-to-Caption Augmentation"](https://arxiv.org/abs/2211.06687). If you turn Smart Playlists on, the same model also helps choose the suggested songs shown under a playlist.

Manage the music and playlists on your [Rockbox](https://www.rockbox.org/) player from your computer. It works directly on the player's card, so playlists you change on the player show up in the app the next time you connect it.

Rockbox UI is an independent project, not part of Rockbox.

## Compatibility

Tested with **Rockbox 4.0** on a HiFiWalker H2. Other versions and players have not been tried. The app works with ordinary files on the card (songs, `.m3u8` playlists and Rockbox's settings file), so many are likely to work.

## Install

When a newer version is released, an **Update** button appears at the bottom of the sidebar. It downloads the new version and installs it when you restart the app. On a Mac it opens the download page instead. To find out about new versions, the app asks GitHub when it starts and every few hours; nothing about you or your music is sent.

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

The first time the app sees a card it reads every song, which takes a while. It keeps the result on the card, so after that the card is shown at once, on any computer, and only new and changed songs are read, in the background.

The card and its free space are shown at the top left. If you change files on the card while the app is open, choose **Rescan** from the **⋯** button there. When you have finished, click the eject button before unplugging.

## Browse

- **Songs** lists everything. **Recently added** puts the newest files first.
- **Albums**, **Artists**, **Genres** and **Years** show your music grouped, using the information stored in the files. An artist's page shows their albums above their songs. Albums can be sorted by name, artist, year or date added.
- Click a column heading to sort. The button at the end of the headings (or right-clicking them) chooses what is shown: artist, album, album artist, genre, year, composer, label, audio quality, date added and length.
- Right-click a song, or use its **⋯** button, to play it, queue it, go to its album or artist, add it to a playlist, or see **Song info**.
- Right-click an album, artist, genre or year to play, shuffle, queue or add all of it.
- **Back** returns to where you were.

## Play

- Click a song to select it, and click it again to unselect it.
- Double-click a song to play it on your computer. **Play** and **Shuffle** above a list start the whole list.
- The bar at the bottom has shuffle, repeat (all songs or just one), volume and **Up next**.
- **Up next** shows what is coming. **Play next** and **Add to queue** put songs there.
- Click the song in the bar to find it in your library.
- Your keyboard's media keys work too.

The app remembers your volume, shuffle, repeat, columns and where you were.

## Change songs

Right-click a song and choose **Song info** (or press Ctrl+I) to change its title, artist, album, numbers, year, genre, composer, cover picture or file name, then click **Save**.

- Select several songs first to change what they share, or use **Edit album** on an album's page to change the whole album.
- Tags and cover pictures can be changed in FLAC files; any song's file can be renamed. The sound is never touched.
- **Undo** takes the last change back, until you change something else or close the app.
- A renamed song keeps its place in playlists, its play count and its rating.
- To see new tags in the player's database, choose **Update Now** on the player, or keep **Auto Update** on. Play counts and ratings are kept.
- When the database has **Auto Update** off, the app says so and can turn it on, from the player's next start, with a line in `.rockbox/fixed.cfg`. Delete the line to control the setting on the player again.
- **More tags**, in the same window, holds the comment, grouping, label and every other tag in the file, and you can add your own. **✕** removes one. A tag is a name and a value stored in the file; players and programs show the names they know and ignore the rest.
- A cover picture is saved inside the song as a JPEG, at most 1000 pixels across. If the player is set to prefer image files, a `cover.jpg` in the folder still wins.

## Play counts and ratings

The app shows how often your player has played each song, and lets you rate songs.

- The **Plays** and **Rating** columns are on to begin with. The column chooser also offers **Last played**.
- Click the stars to rate a song, to the nearest half star. Click the same rating again to remove it. To rate several, select them, right-click and choose **Rate…**.
- Five stars are Rockbox's ratings of 0 to 10, so two and a half stars is 5 on the player.
- A rating is saved to the card as soon as you click.

These are kept in the player's database, not in your music files. For them to work:

- The player needs its database: **Settings**, **General Settings**, **Database**, **Initialize Now** (only the first time).
- **Gather Runtime Data**, in the same menu, must be on to count plays. If it is off, the app says so and can turn it on, from the player's next start. It does that with a line in `.rockbox/fixed.cfg`; delete the line to control the setting on the player again.
- Songs added since the database was last updated have no counts or stars until you choose **Update Now** on the player.

Only plays on the player are counted. The player remembers the order songs were played in, not the dates. **Initialize Now** clears counts and ratings, so use **Update Now** for new music.

## Stats

**Stats** lists your most played songs, artists, albums and genres, with how long you listened to each. **Overview** also suggests favourites you have not played lately and songs you have never played. For a month or year it shows new and rising artists and the days and times you listen.

- **All time** comes from the player's database, so it includes plays from before you used the app (see below for what it needs).
- Months, years, time of day and days in a row come from the player's play log. Turn on **Settings**, **Playback Settings**, **Logging** on the player, or use the button on the page. Only plays from then on are logged.
- These go as far back as the player's log does, so clearing it clears them. The **Last.fm scrobbler** on the player deletes the log after exporting it, unless you turn that off.
- Dates and times are the player's clock, so check that it is set.

## Playlists

- Click **New** beside **Playlists** to make one.
- Add songs by right-clicking them, dragging them onto a playlist's name, or selecting them and clicking **Add to playlist**. Select several with Shift or Ctrl (Cmd on a Mac).
- Drag songs within a playlist to reorder them.
- If a playlist has repeated songs, **Show repeats only** lists them and **Remove all repeats** keeps one of each.
- If songs in a playlist have been moved or renamed, they show as missing. **Fix missing songs** finds them again, and right-clicking a missing song offers likely replacements.
- **Not in any playlist**, on the Songs page, shows the songs you have not put anywhere yet.
- The **⋯** button above a playlist renames, exports or deletes it. Deleting a playlist keeps its songs.
- **Export** saves a copy of a playlist on your computer. **Import** adds a `.m3u` or `.m3u8` file as a new playlist, matching its entries to the songs on the card.

Nothing changes on the card until you click **Save**. **Undo** works until then, even after **Discard changes**.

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

## Duplicate songs

**Duplicates** finds songs stored on the card more than once, even if their tags or artwork differ. Choose which copy to keep, then remove the extras. Playlists are updated to use the copy you kept.

Play counts and ratings belong to each file, so those of a removed copy are not carried over to the one you keep.

Different recordings or releases of a song are not treated as duplicates. For formats other than FLAC and MP3, only identical files are found.

## Suggested songs

Below a playlist, the app suggests songs from your card to add to it. Hover over the info icon beside one to see why: it may share an artist, album, genre, composer, label or period with songs already there.

With smart playlists turned on, songs that have been listened to are also suggested for sounding like songs in the playlist.

## Smart playlists

**Smart playlist** finds songs that sound like a description, such as "mellow acoustic, rainy evening". It uses the [LAION CLAP](https://github.com/LAION-AI/CLAP) sound model, which runs on your computer.

- It is off until you turn it on. The model (about 205 MB) is then downloaded once from huggingface.co. Your music is not sent anywhere.
- The app listens to your songs in the background: ten seconds from the middle of every song first, then four more places in each. You can search as soon as some have been heard.
- It waits while the computer is on battery, and during a backup or duplicate check. It slows down while you play music in the app.
- What was heard is saved in `.rockbox/rockbox-ui/sounds.bin` on the card, so it is done once. Your music files are not changed.
- It reads FLAC and MP3, and is not available on Intel Macs.

## Backup

**Backup** copies everything on the card (music, playlists, play counts, ratings, themes and settings) to a folder you choose on your computer or another drive. Later backups copy only what is new or changed, and each copy is checked against the card.

The card is only read. Nothing in the backup is ever deleted: songs you remove from the card stay in it, and when a file changes, the older copy is moved to **Earlier versions**. The **Card** folder inside the backup has the same layout as your card.

## Themes

**Themes** lets you design your own look for the player.

1. Start from a layout: cover on the left, big cover, or words only.
2. Drag the pieces around the preview, and drag a corner to resize one. Tick the pieces you want, such as the title, progress bar, battery or clock.
3. Choose colours, fonts from your player, and a background picture if you like.
4. Name it and click **Save to card**. If you made a theme with that name before, the button says **Replace theme**.
5. On the player, choose **Settings**, **Theme Settings**, **Browse Theme Files**, then your theme.

Themes you made here can be opened and changed again. Other themes on the card are left as they are.

The designer is for 320 by 240 colour screens. The preview uses your player's fonts; bars and menus may look slightly different on the player.

## What is stored where

The app adds these to `.rockbox/rockbox-ui` on the card. They describe that card, so they go where it goes:

| File | Holds |
|---|---|
| `library.json` | What was read from each song, so the card opens quickly |
| `covers.json` | Songs you gave a cover of their own |
| `duplicates.json` | What duplicate checks have compared, so they are quicker next time |
| `sounds.bin` | What smart playlists have heard |

Your computer holds safety copies of what was changed or removed, the place of your backup, the smart playlist model and the app's own settings.

## Keeping your music safe

- The app works on the card. It never changes or deletes the music stored on your computer.
- Before a song's tags are changed, the old ones are copied to `edited-songs` on your computer. So are playlists and the player's database before a rename.
- Removing duplicates keeps one copy of each song. It asks first, then moves the others off the card to `removed-songs` on your computer, and **Undo** puts them back. They stay there until you delete them.
- Before your first rating, the player's database is copied to `database-backups` in the same place as the playlist backups below.
- Before playlists are changed, the old versions are copied to your computer:
  - Windows: `%APPDATA%\rockbox-ui\playlist-backups`
  - Mac: `~/Library/Application Support/rockbox-ui/playlist-backups`
  - Linux: `~/.config/rockbox-ui/playlist-backups`

  `removed-songs` is in the same place.

## Questions

**My new songs or changes don't show in the player's database.** Rockbox keeps its own database. On the player, go to **Settings**, **General Settings**, **Database** and choose **Update Now**, or turn on **Auto Update**.

**Where does the app look for playlists?** In the player's playlist folder, normally `Playlists` at the top of the card. If you changed it in Rockbox, the app follows your setting.

**Which music formats work?** FLAC, MP3, AAC and ALAC (`.m4a`), Ogg Vorbis, Opus, WAV, AIFF, WavPack, Monkey's Audio, Musepack and WMA. Some of these cannot be played on the computer, but you can still organise them.

## Feature requests and problems

Open an issue on the project's **Issues** page.

## License

Free to use, copy and change, under the [MIT License](LICENSE).
