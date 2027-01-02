# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [1.8.0] - 2027-01-03

### Added

**Library and import**

- **Library integrity checker**: **Settings → System → Maintenance → Check File Integrity** checks the files of every game for silent corruption and incomplete archives. It uses a checksum file next to the file (`.sfv`, `.md5`, `.sha1`, `.sha256`), an archive check (a missing volume of a split archive, a truncated `.zip` or `.7z`) or a recorded SHA-256 baseline, never changes a file, and reads at a limited speed (50 MB/s by default) so a NAS is not saturated. It is off by default; **Check Now** runs it on demand, and a game that turns corrupted, incomplete or missing raises one notification with a **Search for a new copy** action (Questarr-mgmt#122, #1557). See [Library integrity checker](INTEGRITY.md).
- **Change a game's platform and move its files**: changing the **Automatic download target** of an imported game offers to move its files to the new platform's folder and update the stored path, with a **Move files**, **Change platform only** or **Cancel** choice. A move that cannot be done safely changes nothing (Questarr-mgmt#139, #1553). See [Library import](LIBRARY_IMPORT.md#change-the-platform-of-an-imported-game).
- **Linux support filter**: a **Linux** filter in the Library, and a compact one in Wishlist and Discover, keeps games IGDB lists for Linux or SteamOS (**Native Linux only**), or those plus games with no platform data (**Native Linux or unknown**) (Questarr-mgmt#127, #1554). A **Native or Proton-playable** filter mode, Native/ProtonDB/Steam Deck badges on the game page and a setting that skips games not playable on Linux during auto-search add Proton and Steam Deck compatibility (#1560). See [Discover](DISCOVER.md#linux-support-filter).
- **itch.io library import**: save an itch.io API key in **Settings → Connections**, preview the games you own (purchases, claimed bundles and free keys) and import the selected ones as **Owned**. It runs on the server like the Steam import and can be retried (Questarr-mgmt#118, #1556). See [itch.io library import](ITCH_LIBRARY.md).
- **Release markers in the download dialog**: search results show **Downloaded**, **Downloading**, **Grabbed** or **Aborted** for releases already grabbed for the game, and **Newer** or **Maybe newer** for releases ahead of the installed version (#1562, thanks to @MrHoroX). See [Updates](UPDATES.md#release-markers-in-the-download-dialog).

**Discover and wishlist**

- **Manual game entry**: when IGDB has no match or is not configured, the Add Game dialog offers **Add "<title>" manually** with a title, an optional platform and an optional release date. The game is saved without an IGDB id, and a duplicate title is refused with a warning (Questarr-mgmt#151, #1643). Covers cannot be added yet.
- **Store wishlist import**: **Wishlist → Import** adds the games on a public GOG wishlist (by username) or a pasted or loaded list of titles (Epic Games or any store, `.txt` or `.csv`, up to 200 at a time) as **Wanted**. Games already in your library are left untouched and nothing is ever removed. The same import is available to scripts at `POST /api/integration/wishlist/import` (Questarr-mgmt#123, #1559). See [Import a store wishlist](WISHLIST_IMPORT.md).
- **Watcharr import**: **Wishlist → Import → Watcharr** reads your `watcharr-export.json` in the browser, keeps only the games and adds them with a matching status (planned: Wanted, watching: Playing, finished: Completed, on hold or dropped: Shelved) and your rating. Games already in your library are left untouched and nothing is removed (Questarr-mgmt#117, #1592). See [Import a store wishlist](WISHLIST_IMPORT.md#watcharr-export).
- **Same franchise**: a game's page lists the other games of its IGDB franchises and collections, with a per-game **Add** menu and **Add all missing** (Questarr-mgmt#140, #1555). See [Discover](DISCOVER.md#same-franchise).

- **Top of the year, birth year and quiz**: Discover opens with **Top of <year>** (switchable to all-time popular games), a birth-year row once you set your year in Discovery Settings, and a **Find your next game** quiz. Game pages also list **Same developer / publisher** games (Questarr-mgmt#9, #1610).
- **Discover redesign**: a sticky jump bar, a hero card with the top recommendation and compact quiz and birth-year cards. No new endpoints or database changes (Questarr-mgmt#9, #1620).

**Statistics and import**

- **Your year in gaming (Questarr Wrapped)**: a swipeable yearly recap at `/wrapped` (play time, top games, genres, streaks, library and achievements) with a player type and per-card "Save as image". Linked from the Statistics page. It opens full-screen like a story with game covers as backgrounds, and has an optional background music button (off by default). The music is AI-generated and labelled as such. (Questarr-mgmt#145, #1583). See [Play time](PLAY_TIME.md).
- **Hardlink only**: a new option under Settings → Import (Hardlink mode) that makes a file that cannot be hardlinked fail the import, instead of being copied. The links the attempt made are removed and the source stays in place, so you can fix your mounts and retry. (#1564, #1582). See [Library import](LIBRARY_IMPORT.md).

- **Play time growth chart**: the Statistics page has a **Play time growth** area chart of cumulative play time over the selected range, following the range selector. Undated imports (Steam and Playnite imports) are left out of the curve (Questarr-mgmt#135, #1612). See [Play time](PLAY_TIME.md).

**Hardware Reality Check**

- **Steam system requirements**: Questarr now reads the minimum and recommended requirements (OS, CPU, GPU, RAM, VRAM when stated, disk) that Steam lists for games with a Steam app id, and keeps them with the game. A daily task refreshes them (30-day freshness, a few dozen games at a time, never overwriting good data when Steam fails), and `POST /api/games/:id/requirements/refresh` refreshes one game. Its results are shown in the next entry (Questarr-mgmt#121, #1587).
- **Hardware profiles**: **Settings → Hardware** lets you describe the PCs and handhelds you play on (CPU, GPU, RAM, VRAM, free disk, OS). A preset for Steam Deck (LCD and OLED), ROG Ally or Legion Go fills in the hardware values, and one profile can be the default library filter. Profiles stay on your server (Questarr-mgmt#121, #1594). See [API](API.md#hardware-profiles).
- **Will it run?**: each game page has a panel with a verdict for every hardware profile, and library covers show a badge for the default profile (or the first one). The verdict compares the game's Steam requirements with the GPU, CPU and memory of the profile, using a render benchmark as a rough proxy, and says **unknown** rather than guess when a model is missing from the data. Steam Deck profiles use the game's Deck status. Scores are not game benchmarks (Questarr-mgmt#121, #1599). See [API](API.md#hardware-profiles).
- **Library filter and sort by hardware fit**: **Filters → Hardware fit** keeps games that should run on, or meet the recommended specs of, the chosen profile (games Questarr cannot judge are hidden), **Filters → Hardware profile** picks the profile, and **Sort → Hardware Fit** puts the best fit first. They appear once a profile exists. See [Hardware check](HARDWARE_CHECK.md) (Questarr-mgmt#121, #1601).

- **Steam app ids**: a missing Steam app id is filled in from IGDB when it has exactly one Steam match, and Playnite syncs store the Steam app id the extension sends when the title matches a single game (Questarr-mgmt#121, #1626, #1629).

**Soundtrack**

- **Soundtrack jukebox (phase 1)**: a **Soundtrack** section on a game page lists the original soundtrack files found in the game's folder (from Soundtrack, OST, Music, BGM or Audio folders), and a mini-player above the mobile navigation plays them while you browse. It has play and pause, previous and next, seek, volume and close, and it keeps playing when you move between pages. A music server adds the rest: **Settings → Connections → Music server** can play the soundtrack from a Navidrome or Subsonic server or from Jellyfin when the game folder has none, with a Test button and the album remembered per game. **Spotify** is a third source for games with neither, and needs your own Spotify developer app and Premium. A **Radio** button on the Library page shuffles soundtracks across your games, filtered by status or genre. As a last fallback, a game page can play a YouTube video or playlist you paste (shown in a player only after you click, and never in the radio or the mini-player) (Questarr-mgmt#137, #1593, #1595, #1602, #1604, #1605). Track titles, artists and albums come from the file tags, a Settings switch turns soundtracks off entirely, and an optional mouse-over preview plays a track without leaving the page (Questarr-mgmt#137, #1625). See [Soundtracks](SOUNDTRACK.md).

**Library targets and search**

- **Retrom integration**: a Retrom card under **Settings → Import**. After an import, Questarr asks Retrom to rescan its library. Add your Questarr library folder to Retrom as a content directory; the default naming pattern already produces the one-folder-per-platform layout Retrom reads. An optional sync marks the wanted games that Retrom already has as owned, every six hours or with a button; it is off by default and never changes games you are playing, have shelved or have completed (Questarr-mgmt#23, #1608, #1654).
- **Title filter on search**: the Search page has a **Title contains** field that keeps releases whose title contains any of a comma-separated list of terms, for example `nsp, xci`. It matches the release title only and combines with the date filter (#1606).
- **Hydra catalogs**: add an indexer with the **Hydra catalog** protocol and the HTTPS address of a Hydra-format JSON file, and its magnet and HTTPS torrent links join the search results. Every query word must match the release title (Questarr-mgmt#41, #1613).
- **TorBox usenet**: a TorBox downloader now also takes NZBs. Questarr fetches the NZB itself, so TorBox never sees the indexer link, and tracks the download with the usenet status (Questarr-mgmt#116, #1614). NZB URLs with credentials are refused over plain HTTP. It is not yet tested with a real TorBox account, so please report problems.

- **Gaseous library target**: a Gaseous card under **Settings → Import**. After an import, Questarr signs in to Gaseous with a dedicated administrator account and starts a library scan. It is one of the library targets that share the post-import notifier. An optional sync marks the wanted games that Gaseous already has as owned, matched by IGDB id, every six hours or with a button; it is off by default (Questarr-mgmt#24, #1622, #1654).
- **GameVault library target**: a GameVault card under **Settings → Import**. When sync is on, eligible imported archives or installers are linked or copied to GameVault's files folder and GameVault is asked to reindex. Publishes run one at a time, and a newer import replaces an older one that is still in progress. A sync problem never interrupts the import (Questarr-mgmt#26, #1623, #1676).

- **LANCommander library target**: a LANCommander card under **Settings → Import**. When enabled, an imported game's ZIP archive is uploaded to the LANCommander game with the same title, only when there is exactly one ZIP and one match. An upload problem never interrupts the import (Questarr-mgmt#28, #1624).
- **Plex and Jellyfin rescan after soundtrack imports**: when an import brings a soundtrack, Questarr can ask Plex and Jellyfin to rescan so the album appears without a manual scan. Off by default; a Test button checks the connection without starting a scan (Questarr-mgmt#142, #1652).
- **Platform filter on Discover**: a platform selector at the top of Discover filters the rows to one platform and is remembered between visits. Cards show a platform badge (#1636, #1644).

**Game page and calendar**

- **PDF manuals and booklet viewer**: each game page has a **Manuals** block to upload, rename and delete PDF manuals (40 MB limit). Uploads are checked by their content, not their name, and the viewer shows two-page spreads on wide screens and one page at a time on phones. Manuals are kept with the game's screenshots, so backup, restore and game deletion cover them (Questarr-mgmt#129, #1627). The **Find manual** button searches the Internet Archive and imports the PDFs it has (Questarr-mgmt#129). See [Backups](BACKUPS.md).
- **Generated game booklet**: the Manuals block starts with a **Game booklet** built from the game's own data: a cover, the story, screenshots and a **Player notes** page. Notes are private to you, save automatically as you type, and are kept in the database so backups include them. A stale tab cannot overwrite newer notes: the editor offers **Keep mine** or **Use theirs** (Questarr-mgmt#129, #155, #1632, #1641).
- **Flippable case cover**: the cover on a game page can be flipped like a physical case. The back shows the summary, up to three screenshots, game modes, genres and platforms from data Questarr already has (sections without data are hidden). PEGI and ESRB age ratings are shown on the back (#1618). Controller icons come in a later phase (Questarr-mgmt#129, #1607, #1618).
- **Solo session planner**: plan a gaming session on a library game from the Calendar, see it in the Month and Week views, and download it as an `.ics` file. Invitees are free-text names for now, and each session can send a reminder (none, 15 minutes, 1 hour, 3 hours or 1 day before) through in-app and Apprise notifications, and a co-op or multiplayer filter narrows the game picker (Questarr-mgmt#73, #1611, #1617).

**Shelf view**

- **Library shelf view**: the Library has a **Shelf View** option that stands the game cases upright on shelves, like a physical collection. Each case links to its game page, and motion follows the reduced-motion setting (Questarr-mgmt#129, #1621).

**Achievements and import**

- **GOG and Epic achievements**: GOG achievements are read directly after you sign in to GOG once. GOG and Epic achievements also come through the Playnite extension, which sends the progress that the SuccessStory extension already holds, and never talks to GOG or Epic itself. The first total of a game is a baseline, and only a later increase raises the unlock notification. Growth reported by both the direct GOG sync and the Playnite upload notifies once (Questarr-mgmt#78, #1609, #1637).
- **GOG library import**: a GOG tab in the library import previews the games you own on GOG and imports them as **Owned**, using the GOG sign-in of the achievements card. Soundtracks, art books and other extras are skipped (Questarr-mgmt#149, #1609).

**Settings and interface**

- **Compact settings pages**: the General, Search & Downloads, Release Scoring, Notifications and Connections settings use collapsible rows, one open at a time, with a one-line summary per row. Unsaved edits survive opening another row (#1619, #1628).

**Packaging**

- **TrueNAS**: Questarr is in the TrueNAS community app catalog (needs v1.7.1 or later). See [Installation](INSTALLATION.md) and [Home server apps](HOME_SERVER_APPS.md) (#1551).
- **Playnite extension package**: every stable release now attaches a ready-to-install `Questarr_Integration_<version>.pext` (open it in Playnite instead of copying a folder) and an installer manifest that lists every released version, so Playnite can offer updates (#1615). Questarr is not yet in Playnite's add-on browser; submissions wait for its new portal.

### Fixed

- **rTorrent path mapping**: a remote rTorrent path with doubled or trailing slashes, or a mapping typed with a trailing slash, now matches. When no mapping matches, the import error names the path the client reported (#1640).
- **Playnite in-flight marker**: the marker survives a queue-lock timeout, and stale markers from earlier sessions are cleaned up at startup (#1585).
- **Download client readings**: SABnzbd reports speed in KB/s and its average age in days, NZBGet's documented statuses such as repairing, unpacking and moving are shown correctly, a refused Synology create call returns a failure instead of an error, Transmission returns the info hash, and qBittorrent's moving and forced metadata states are no longer shown as paused or completed (Questarr-mgmt#157 to #162, #1646).
- **Steam achievement percentages**: they are always numbers from 0 to 100, including values sent as decimal strings. Missing or invalid values show as unknown (#1656, thanks to @shi1720).
- **Backups and PDF manuals**: a backup that a restore would refuse now fails before copying, with a message about turning off screenshots and manuals. A PDF whose delete failed is retried later instead of being left behind (Questarr-mgmt#152, #153, #1638).
- **TorBox from the game dialog**: a download sent from the game dialog is tracked against its game, and a link-only download no longer moves the installed version baseline, so the upgrade loop does not jump to a release you never fetched (Questarr-mgmt#146, #147, #167, #1639, #1677). The dialog warns when a download could not be tracked, and a download removed from the Downloads page is not settled by a later background check.
- **Link-only downloads**: a completed link-only download on the Downloads page now says it is ready at your provider and that Questarr does not save the files, so use **Download** or **Copy link** (Questarr-mgmt#156, #1661).
- **Faster large libraries**: the library grid and list views render only the rows on screen from 100 games up, and the Wrapped recap loads faster (Questarr-mgmt#163, #164, #1650).
- **Unknown seeder counts**: torrent results from sources that do not report seeders (the built-in FitGirl source and Hydra catalogs) showed a red **0 seeds** and were dropped by any minimum seeders setting. They now show **?** (or **Seeds unknown** on mobile). A reported 0 still shows as 0 (#1633).
- **RAR extraction on arm64**: the Docker image shipped an x64 `unrar` that could not run on a Raspberry Pi or other arm64 hosts. The image now builds `unrar` from the checksummed RARLAB source release, so every architecture gets a native binary (Questarr-mgmt#144, #1576).
- **Clean shutdown in Docker**: `docker stop` ended with a forced kill because Questarr ignored SIGTERM. It now lets running scheduled tasks finish, closes the web server, WebSocket connections and the database, and exits cleanly, with a hard 8-second deadline (Questarr-mgmt#143, #1576).
- **Playnite play time**: on Playnite 10.67 the start and stop hooks failed with "Cannot index into a null array", so no session reached Questarr. The extension now re-creates its start map when it is missing (#1571, thanks to @MrHoroX).
- **Apprise alerts with in-app notifications off**: a download that a client aborted (or that failed in a usenet client) sent no Apprise alert, and neither did Game Available, Multiple Results Found, Game Updates Available, Game Packs Available, Download Started, Download Completed or Version replaced. Apprise now gets them whenever it is on, whatever the in-app setting (#1591, #1675).

### Security

- **Database values in logs (CWE-532)**: a failed database write logged the values it was writing (profile details, and for other tables possibly personal data or hashes). The logger and the automatic error report now keep the SQL placeholders and the cause and replace the values with `[redacted]`, for every table. A database's own error text can still quote one bad value (#1596).
- **Docker image on Node.js 26.15.1**: the image was built on Node.js 26.7.0, which is affected by the critical `JSON.parse()` advisory CVE-2026-143945 (Node.js 26.x up to 26.15.0). Both stages of the `Dockerfile` now use `node:26.15.1-alpine`. If you run the 1.7.2 image, update to 1.8.0 or later. (#1574, reported in #1568)

- **Symlinked libraries on delete (CWE-22, CWE-59)**: deleting a game with the delete-files option compared path strings only, so a library path could reach files outside the library through a symlink. Deletion now resolves symlinks, blocks any that leave the allowed platform folder, and removes a symlinked game folder as a link only (Questarr-mgmt#165, #1651).
- **Screenshot file paths (CWE-200)**: the game screenshot API no longer returns the absolute path of each file on the server. The `url` field is unchanged (Questarr-mgmt#160, #1648).

- **HTTPS requests pinned to the checked address**: outgoing HTTPS requests were not pinned to the address that passed the private-network check, so a hostname could resolve to another address before the connection. The connection now goes to the validated address, with certificate checks unchanged (#1642).

### Dependencies

- Dependency updates: #1546, #1547, #1548, #1549, #1558, #1579, #1580, #1581, #1586, #1598, #1679, #1683.

### Vulnerabilities Addressed

#### Runtime

- **Node.js** 26.7.0 → 26.15.1 (Docker base image) — fixes **CVE-2026-143945** (critical): `JSON.parse()` advisory affecting Node.js 26.x up to 26.15.0 (#1574).

#### Production dependencies

- **axios** 1.21.1 → 1.22.0 — fixes **CVE-2026-144616** (MODERATE, CWE-918, server-side request forgery): `allowAbsoluteUrls` could be bypassed to redirect requests from a slash-only base URL.
- **node-forge** 1.4.4 → 1.5.0 — fixes **29 advisories** (13 HIGH, 9 MODERATE, 7 LOW), among them **CVE-2026-161284** and **CVE-2026-161286** (TLS certificate verification bypasses), **CVE-2026-161318** and **CVE-2026-159117** (certificate name constraint bypasses), and **CVE-2026-161312** (prototype pollution in `forge.form.serialize()`). The main weakness classes are CWE-295 (improper certificate validation), CWE-400 (resource exhaustion), CWE-20 (input validation) and CWE-347 (signature verification). The server uses it to read certificates for the SSL check in `server/ssl.ts`.
- **ws** 8.23.1 → 8.23.4 — fixes four HIGH advisories: **CVE-2026-162250** (CWE-409, decompression continued after the payload limit), **CVE-2026-162251** (event loop blocked while parsing frames), **CVE-2026-162252** (uncaught TypeError while parsing frames) and **CVE-2026-162253** (memory exhaustion from retained buffers). The realtime Socket.io server uses it.
- **minimatch** 11.0.12 → 11.0.28 and **@isaacs/nonrecursive-glob-match** 1.1.0 → 1.1.14 — fix **CVE-2026-162207** (superlinear compile-time CPU use), **CVE-2026-162208** (cache eviction bypass, excess memory retention) and **CVE-2026-162209** (cache weight ignores row expansion, heap exhaustion) (MODERATE). The backup archiver reaches minimatch through `readdir-glob`.

#### Development dependencies

- **postcss-selector-parser** 7.1.6 → 7.2.1 — fixes **CVE-2026-144684** (MODERATE, CWE-407, CWE-1333): quadratic complexity in selector parsing could exhaust the CPU. Build and test tooling only, not shipped to users.

#### First-party

- **Symlinks on game deletion** — fixes **CWE-22** (path traversal) and **CWE-59** (improper link resolution before file access) (#1651).
- **Screenshot file paths in API responses** — fixes **CWE-200** (information exposure) (#1648).
- **Outgoing HTTPS requests** — fixes **CWE-367** (time-of-check to time-of-use: the address was checked, then resolved again before connecting, so DNS rebinding could reach a private address) and **CWE-918** (server-side request forgery) (#1642).

## [1.7.3] - 2026-12-25

### Fixed

- **Security**: pinned the transitive `es-toolkit` dependency to a patched release for GHSA-mc5p-3gj7-h877 (high severity), so the release audit gate passes and the Docker `latest` image can move to the 1.7 line.

## [1.7.2] - 2026-12-16

### Fixed

- **IGDB name search**: the exact-name lookup used an operator IGDB rejects, so it always failed and searches fell back to looser matching. (#1563)
- **Update badge**: owned games are no longer flagged "update available" because of hotfix releases for versions older than the installed one. (#1550)
- **Security**: updated the `minimatch` dependency used by `readdir-glob` for GHSA-3924-r96c-gp9w (low severity). (#1552)

### Vulnerabilities Addressed

#### Production dependencies

- **minimatch** 10.2.6/11.0.9 → 10.2.6/11.0.12 (npm `overrides` pin, because `readdir-glob` still resolved 11.0.9) — fixes **CVE-2026-141514** (LOW, CWE-1321): a prototype key bypasses cache-key weighting in minimatch's shared matcher cache (#1552).

## [1.7.1] - 2026-12-13

### Fixed

- **Non-root containers**: Questarr exited right after startup when the container ran as a user other than `questarr` (for example uid 568 on TrueNAS), because the server log could not be created in `/app`. The log now goes to `/app/data/server.log` in that case, and `LOG_FILE` sets the path explicitly. (#1541)

## [1.7.0] - 2026-12-13

### Added

**Search and downloads**

- **FitGirl and DODI repacks**: FitGirl is a built-in search source that works even with no indexer (set `FITGIRL_SEARCH=false` to turn it off). RSS items keep the first magnet link of their post and show a **Magnet** button that sends it to your torrent downloader. Fresh installs also get the DODI Repacks feed, and its titles (`880- Game (v1.2) [DODI Repack]`) are cleaned before the game search (Questarr-mgmt#133, #136, #1509, #1515). See [RSS feeds](RSS.md#magnet-links) and [Indexers](INDEXERS.md#fitgirl-search).
- **Real-Debrid downloader**: a new **Real-Debrid** type under **Downloaders → Add Downloader**. Real-Debrid fetches the torrent on its servers, then Questarr copies the finished files to a staging folder and imports them. Connect with the device-code flow or paste a private API token (stored encrypted). Pause and resume are not available (#1395). See [Real-Debrid](REAL-DEBRID.md).
- **TorBox downloader**: a new **TorBox** type that works in link-only mode by default: finished files stay on TorBox and the **Downloads** page shows **Copy link** and **Download** buttons. Turn on **Fetch files to this server** to copy files to a staging folder and import them. Options: **Cached torrents only**, a **Seeding** mode, and a guard that refuses private tracker torrents unless **Allow private tracker torrents** is on. Common TorBox errors are shown in plain words. Not tested against a real account yet (Questarr-mgmt#44, #134, #1414, #1418, #1426, #1511). See [TorBox](TORBOX.md).
- **Direct-download links**: with a Real-Debrid or TorBox downloader, a game's **Download** menu has **Add download links**. Paste hoster links (one per line, or a whole forum post: Questarr picks out the links) or attach a DLC, CCF or RSDF container (containers and folder links need Real-Debrid). Up to 500 links per submission, counted across all downloaders. With several debrid downloaders, each link goes to the first one by priority that supports its host, and the dialog shows which. An RSS feed can be marked **Items carry file-hoster download links**; matched items then get a button that opens the dialog with the links filled in (Questarr-mgmt#109, #1411, #1412, #1512). See [Real-Debrid](REAL-DEBRID.md#direct-download-links), [TorBox](TORBOX.md#direct-download-links) and [RSS feeds](RSS.md#direct-download-feeds).
- **AllDebrid downloader**: a new **AllDebrid (file-hoster links)** type under **Downloaders → Add Downloader**. It handles hoster links only (no torrents or magnets), checks the whole list at once without unlocking anything, then unlocks and copies each link to a staging folder for import. Not tested against a real account yet. See [AllDebrid](ALLDEBRID.md).
- **Feed field mapping and hoster caps**: the sliders button on an RSS feed opens **Map fields** to choose which feed field holds the title, the post link and the hoster links, with a preview of the first items. A debrid downloader's edit dialog gets **Daily traffic caps per hoster** (gigabytes per hoster per day, counted in UTC): a job whose next part would go over the cap pauses until 00:00 UTC without using a retry (the first part of a day is always let through, even one larger than the whole cap), and with several debrid services the link goes to the next one that supports it (Questarr-mgmt#109, #1532). See [Direct downloads](DIRECT-DOWNLOADS.md).
- **Automatic upgrades of owned games**: **Settings → Search & Downloads → Updates for Owned Games** (and a per-game **Updates** field) is **Notify me** (default), **Off** or **Download automatically**. Automatic mode downloads a release whose name proves a newer version than the installed one: a full release with a higher version, or an update patch that starts from the installed version. Anything it cannot prove is left alone and flagged. Each upgrade appears in **Activity → History** and sends an "Upgrade Started" notification. It needs a scoring profile (Questarr-mgmt#53, #97, #1339).
- **Update and extras options**: the download dialog lists small extras (soundtrack, artbook...) you can tick with the game, up to a size set in **Auto-download rules → Suggest extras up to**. Three switches, all off by default, sit in **Auto-download rules**: **Include updates automatically** (take the newest matching update patch with an auto-downloaded release), **Prefer update-only releases** (a patch from the installed version beats a full release) and **Replace owned releases with better-scored ones** (with **Minimum score gain** and **Stop at score**). A fourth, **Auto-download the best-scored release**, picks the top release instead of stopping when several remain (Questarr-mgmt#40, #97, #1403, #1406).
- **Indexer protection**: searches no longer hammer indexers shared with Sonarr, Radarr or Prowlarr. An abandoned search stops its requests, identical searches share one request, each indexer serves 2 searches at once per line (`SEARCH_MAX_CONCURRENT_PER_INDEXER`), and an indexer that answers 429 is left alone for its `Retry-After` or a growing delay. `SEARCH_INDEXER_TIMEOUT_MS` and a per-indexer **Request timeout** set timeouts (#1315, #1337, Questarr-mgmt#61). See [Indexers](INDEXERS.md#protect-shared-indexers).
- **Search cache**: manual indexer searches are cached for a few minutes, so repeating a search is instant and does not query your indexers again (#1439).
- **Search fallback**: when the full title finds nothing, the search retries with simpler titles and says which one it used. Sequels are still refused. Releases that none of your download clients can take (Usenet with only torrent clients, or the opposite) are flagged (#1312).
- **Persistent classification cache**: release verdicts are kept in the database, so a restart or Docker update no longer repeats paid cloud calls. **Settings → Release Scoring → Clear classification cache** empties it (Questarr-mgmt#59, #1311).
- **Recommended for You**: a **Discover** row built from your genres, themes, developers and modes, weighted by your ratings and play. Each game says why it is suggested, and games already in your library, wishlist or hidden are never suggested. It appears once your library says something about your taste (Questarr-mgmt#74, #1413).

**Library and import**

- **Import into library**: copy, move or hardlink a game found in an external root folder into your library root with your naming pattern, from **Library → Library Import** (Questarr-mgmt#49, #1310). See [Library import](LIBRARY_IMPORT.md#discover-games-already-on-disk).
- **Automatic root folder rescan**: **Library Import → Auto rescan** rescans your root folders every hour, 6 hours, 12 hours, day or week (off by default) and is listed under **System Tasks** (#1308).
- **Import options** in **Settings → Import**: **Folder for single-file releases** (on by default; off keeps a single file directly in the platform folder), **Updates and DLC in subfolders** (`update/` and `dlc/` inside the game's folder, the layout RomM reads; off by default) and **Previous version after an upgrade** (**Keep it** by default, or move it to `.questarr-replaced` or delete it once the new version is imported) (Questarr-mgmt#120, #1375).
- **Fix misplaced RomM folders**: **Settings → Import → RomM** lists games stored in a RomM platform folder that does not match their platform and moves them after confirmation (#1393).
- **Manual import progress**: a manual import shows its progress (security scan, extraction, transfer) and keeps it if you close the dialog or reload (#1404).
- **Installed version detection**: scans and imports read a game's version from `version.txt`, a GOG `goggame-*.info`, a Steam `appmanifest_*.acf` or an `.nfo` file. A version you typed yourself is kept until a strictly newer download replaces it (#1342).
- **Needs Review**: each candidate shows its IGDB cover and release year, a year in the folder name only breaks ties, and `{igdb-1234}` or `{steam-620}` in a folder name selects the game exactly (#1317). A folder that stays in Needs Review is explained in the server log (#1340).
- **Steam library import**: preview your public Steam library in **Settings → Connections** and import the selected games as **Owned**. It runs on the server, survives restarts and can be retried for failed games (#1273). See [Steam library import](STEAM_LIBRARY.md).
- **Game tags**: your own private labels, managed in **Settings → General → Tags**, added from a game's page and usable as a library filter and in the backlog roulette (Questarr-mgmt#75, #1323).
- **Game modes and personal screenshots**: IGDB game modes are shown on the game and usable as a smart collection rule (#1295). You can upload your own JPEG, PNG or WebP screenshots (up to 8 MB) under **Media → Your screenshots** (#1296). See [Personal screenshots](PERSONAL_SCREENSHOTS.md).

**Play time and backlog**

- **Play time**: start a timer on a playing game or add a session by hand, then fix it later by editing, merging or splitting sessions (imported and estimated sessions can only be deleted). Statistics show hours per week and month, most played games, genres, platforms and streaks, with a **Range** selector, per-day heatmap, weekday and time-of-day split, session lengths and **Export CSV / JSON** (Questarr-mgmt#71, #84, #94, #1318, #1320, #1396). See [Play time](PLAY_TIME.md).
- **Play time from Steam and Playnite**: **Settings → Connections → Steam play time** adds the growth of each game's Steam total as an estimated session every 6 hours (off by default), and **Preview import** brings in the time Steam held before tracking. The Playnite extension (1.1.0) can send each finished session (Questarr-mgmt#82, #83, #1325, #1398).
- **Backlog burn-down and finish-by goals**: **Statistics** shows the games left to finish, the time left, your pace over 28 days and the date the backlog would be cleared. A **Finish-by goal** on a game compares your target day with its Time to Beat and your pace (**On track**, **Behind**, **Overdue**, **Done**) (#1351, #1397). See [Play time](PLAY_TIME.md#backlog-burn-down).
- **Backlog roulette**: weighted draws (**Favour**, **Mood**, genre, platform, tag, **Only installed games**), plus **Not now** to snooze a game (#1417). See [Backlog roulette](BACKLOG_ROULETTE.md).
- **Backlog quests**: each week and month, Questarr picks a few quests from your owned and playing games (Weekend Sprint, Backlog Cleanup, Backlog Slayer, Retro Explorer, Monthly Finisher) with history, medals and progress on **Stats** and **Playing**. Turn them off in **Settings → General → Backlog quests** (#1416, #1498). See [Backlog roulette](BACKLOG_ROULETTE.md#backlog-quests).

**Integrations**

- **Achievements**: sync every 12 hours or on demand from **Settings → Connections** for Steam (the profile's Game details must be public), RetroAchievements (username and Web API key), PlayStation (saved NPSSO token, an unofficial sign-in Sony can change) and Xbox (OpenXBL key). Library cards and **Stats** show progress, game details list achievements, and new unlocks send a notification. Secrets are stored encrypted. The first Steam sync only records your current progress (Questarr-mgmt#78, #1419, #1427).
- **Playnite extension**: **Sync library to Questarr** runs in the background without freezing Playnite. The extension (1.2.0 to 1.4.0) imports your GOG and Epic libraries as owned and sends their play time as estimated sessions, and pushes play statuses (a status you set yourself is never overwritten; **Keep mine** hands one back). The settings page shows the last syncs and failures (Questarr-mgmt#86 to #89, #1450).
- **Steam Web API key in Settings**: the key for the library import, play time and achievements can be saved in **Settings → Connections** instead of `STEAM_API_KEY`. It is stored encrypted and overrides the variable.
- **Outbound webhooks**: signed JSON events to your own automation when a download completes or fails, an import fails, or a game is released or delayed, with retries, a **Send test** button and the last 50 deliveries (Questarr-mgmt#81). See [Webhooks](WEBHOOKS.md).
- **Admin API keys** (scope `admin`) can call the webhook routes and more integration routes (#1357).

**Setup and operations**

- **Setup wizard**: a step-by-step wizard (`/setup-wizard`) asks which platforms you manage, whether Questarr should search and download, and whether you want notifications, then shows only the settings that apply (IGDB, indexers, download clients, Steam, achievements, Apprise and more). New installs open it after account creation, older installs get a dismissible prompt once, and it can be rerun from **Settings → General → Setup wizard**. When a later release adds steps, the prompt comes back once and names them (Questarr-mgmt#124).
- **Diagnostics page**: checks the library root, root folders, path mappings, every indexer and download client, and the tools (7-Zip, unrar, ClamAV, Apprise), explains how to fix each problem and changes nothing. **Copy report** redacts domains, keys and personal paths, but review it before pasting: a bare hostname such as `seedbox` and configured paths are not masked (#1405).
- **Support diagnostics**: **Send Logs** and automatic error reports now attach a short, secret-free description of your instance, hide user names and IP details, and are de-duplicated before they reach the issue tracker (#1354, #1442, #1447).
- **Backup and restore**: the **Backups** page (under Activity) saves the database, `config.yaml` and optionally journal screenshots to a checksummed `.zip`, on SQLite and Postgres. A scheduled backup runs every 7 days (kept 28 days), and you can back up on demand, download backups and restore from a saved or uploaded file. A restore checks the archive, saves a "Before restore" copy and applies at the next start (Questarr-mgmt#5). See [Backups](BACKUPS.md).
- **Packaging**: tagged releases attach macOS (`arm64`, `x64`) and Linux (`x64`, `arm64`) tarballs with SHA-256 files. They bundle Node.js and include `install.sh` (a launchd agent on macOS, a systemd service on Linux) and, on macOS only, `uninstall.sh`. The macOS archives are not signed or notarized (Questarr-mgmt#108). The Helm chart is published as an OCI chart (`helm install questarr oci://ghcr.io/doezer/charts/questarr`) and listed on [Artifact Hub](https://artifacthub.io/packages/search?repo=questarr) (#1389). Questarr can be installed on ZimaOS from its own store (#1408). See [Home server apps](HOME_SERVER_APPS.md#zimaos).
- **Docker as a fixed non-root user** (TrueNAS Apps, Kubernetes `runAsUser`, `docker run --user`): the image now starts, ignores `PUID` and `PGID`, and checks that `/app/data` is writable (Questarr-mgmt#104).

### Changed

- **Naming pattern is the full path**: the **Naming Pattern** now includes the platform folder (default `{Platform}/{Title} ({Region})`), `/` is allowed up to 4 levels, and a pattern without `{Platform}/` puts games directly under the root. Existing installs keep their paths: saved patterns get `{Platform}/` added in front (#1502, #1517). See [Library import](LIBRARY_IMPORT.md#naming-pattern).
- **Extracted files are scanned**: after an archive import, ClamAV also scans the extracted folder, since it cannot look inside split RAR volumes. A detection quarantines the folder and raises a Security Alert; an incomplete scan completes the import with a warning (#1473, #1510).
- **Settings reorganized**: each section has its own page under `/settings` with a sidebar: **General**, **Search & Downloads**, **Release Scoring**, **Notifications**, **Connections** (formerly Integrations), **Import**, **Security** and **System**. Each card shows unsaved changes and saves on its own, and text and buttons meet WCAG AA contrast (#1378, #1380, #1381, #1382, #1390, #1501).
- **Help for fresh installs**: the login page links to the password reset steps, and searching without IGDB credentials logs one warning a minute instead of one per request (Questarr-mgmt#126).
- **Add Game search** ignores case and accents, so `pokemon` finds Pokémon (Questarr-mgmt#119, #1441).
- **Bigger touch targets on phones** for the Downloads controls, the notification bell and the setup prompt (#1463).

### Fixed

- **Download clients**: qBittorrent 5.x pause and resume work again (they returned 404). SABnzbd pausing one download no longer pauses the whole queue (#1489, closes #1484, thanks to @radouane-tamouss), a job still unpacking is no longer counted as complete, single-file jobs import from the right path (#1456), and auto-delete after import behaves correctly.
- **Search results**: several Newznab indexers no longer share one 50-result limit (#1504, closes #1461), a Torznab result with an `.nzb` link goes to your usenet client (#1233, #1401), scores refresh after you change a release profile (#1376), and release matching ignores accents and compares whole words (#1449, thanks to @egamer24).
- **Release matching**: Switch 2, Nintendo 64 and remakes are told apart from other platforms and games (#1345, #1356, #1365, #1407), region words (EUR, USA, PAL...) are treated as metadata, and ambiguous matches no longer block the auto-download of a clear one (#1391, #1394).
- **Version and size reading**: release names with a spaced version (`v7 1`) are read as `v7.1`, a single-number version is compared with a dotted one by its major number, and a download size such as `25 GB` is no longer mistaken for the Game Boy platform. In the **Add Game** search, the base game titled like your query now ranks ahead of its DLC instead of being pushed off the first page by later releases (#1531).
- **xREL and Prowlarr**: a malformed xREL reply is treated as unavailable, never as empty (#1305, #1306, #1307, #1309), and a wrong or unreachable Prowlarr gives a clear 400 or 502 instead of a server error.
- **Imports**: a confirmed import merges into the existing game folder instead of deleting it (#1455, closes #1453), uses the game's target platform folder (#1457), a Switch 2 game goes to RomM's `switch-2` folder (#1393, #1402), confirming twice no longer transfers files twice (#1275, #1359), linked finished downloads now start their import (#1324), and large archives with long file lists no longer fail (#1300, thanks @JEFF7712).
- **Needs Review**: manual IGDB search results are ordered by how well they match, and bracketed years, id tags and a trailing "-Men" no longer confuse the score (#1335).
- **Add Game search**: when undated games are hidden, an announced game with no release date (for example a TBA remake) still shows if its title contains every word you typed; loosely related undated entries stay hidden (#1535).
- **Phones**: the sort menu and the Steam key field no longer cut off their text on narrow screens (#1537).
- **Backlog quests** count a game that goes straight from Wanted (or any other status) to Completed; only a game added directly as Completed is ignored (#1536).
- **Dates and time zones**: IGDB release dates are formatted in UTC, so games no longer land a day early west of UTC (#1470, thanks to @mrbolton93).
- **IGDB platform discovery** no longer breaks on platform names with punctuation (#1454, thanks to @mrbolton93).
- **Download dialog**: ticked updates are tracked by release, so fresh results can no longer shift a tick onto another (even blacklisted) release.
- **Interface**: the **Sync Steam** button shows right after login or setup (#1500), Diagnostics, System tasks, Backups, History and Blocklist scroll when tall (#1499), open pages refresh after a background play-time sync (#1336), game cards name the game in their rating and date controls (#1331), and Send Logs detects an identical report as a duplicate (#1513).
- **Docker entrypoint** on Alpine/BusyBox: the ownership check on the data volume works again (#1480).
- **PCGamingWiki link**: the game page no longer calls the PCGamingWiki Cargo API (which could cache errors), and `GET /api/external/pcgamingwiki` is removed.
- **Path checks** also reject Windows system paths, the `ADMIN$` share and the macOS `/private/etc` alias, and SeerrNG assets are validated against your real library roots (#1304).

### Vulnerabilities Addressed

#### Production dependencies

- **node-forge** 1.4.1 → 1.4.4 — fixes 5 advisories:
  - **CVE-2026-125333** (MODERATE, CWE-1333) — ReDoS in `forge.http` response header and cookie trimming
  - **CVE-2026-125334** (MODERATE, CWE-476) — TLS client crash on a handshake record received without a session
  - **CVE-2026-125332** (MODERATE, CWE-20 and CWE-248) — TLS client crash on an unsupported ServerHello compression method
  - **CVE-2026-125335** (LOW, CWE-347) — Ed25519 signature verification accepts small-order public keys
  - **CVE-2026-140099** (LOW, CWE-20 and CWE-325) — RSA multi-prime private keys are read as two-prime keys, and signatures leak a factor of the modulus
- **fast-xml-parser** 5.11.2 → 5.12.1 — fixes 2 advisories:
  - **CVE-2026-141469** (MODERATE, CWE-400 and CWE-1333) — quadratic-time denial of service in the `XMLValidator` attribute scanner with default options
  - **CVE-2026-126066** (LOW, CWE-407) — quadratic CPU consumption scanning unterminated stop-node tags
- **minimatch** 10.2.5 → 11.0.9 — fixes **CVE-2026-118764** / GHSA-g3hv-75wg-m249 (MODERATE, CWE-405): denial of service via globparts amplification; pinned with an `overrides` entry because the only production consumer is `archiver` → `readdir-glob` (not listed by `scripts/cve-report.mjs`, added by hand from OSV.dev)
- **engine.io** 6.6.11 → 6.6.13 — fixes 2 advisories: **CVE-2026-137200** (HIGH, CWE-248): Socket.IO denial of service through an unhandled upgrade error in Engine.IO; **CVE-2026-144306** (HIGH, CWE-770): Engine.IO denial of service through memory exhaustion
- **ws** 8.21.0 → 8.23.1 (npm `overrides` pin, because `engine.io-client` and `socket.io-adapter` still allow the vulnerable 8.21 range) — fixes **CVE-2026-140009** (GHSA-37g9-w4hg-h9qr, HIGH, CWE-770): memory exhaustion denial of service through unbounded automatic pong responses (#1475)

#### Development dependencies (not shipped in the production image)

- **cross-spawn** 7.0.6 → 7.1.2 — fixes 3 advisories: **CVE-2026-137199** (CRITICAL, CWE-78): command injection on Windows when spawning batch files; **CVE-2026-137198** (HIGH, CWE-88): argument injection on Windows via backslashes before a double quote; **CVE-2026-137197** (HIGH, CWE-78): command injection on Windows when the command is not a plain program name or path

#### First-party fixes

- **Apprise destinations (CWE-918, server-side request forgery; no CVE assigned)**: the Apprise API URL and the notification URLs are validated before they are saved, the API endpoint is fetched through the SSRF-safe client, and in command-line mode the notification URLs are filtered before each send, so a crafted URL can no longer make Questarr call cloud metadata or other blocked addresses (#1314).

### Dependencies

- Dependency updates: #1297, #1298, #1299, #1313, #1319, #1321, #1328, #1329, #1330, #1327, #1332, #1333, #1334, #1465, #1467, #1468, #1472, #1475, #1514, #1522.

### Fixed

- **Auto search task reports when nothing was searched**: when every user's own **Search interval** (Settings) has not elapsed yet, a run of **System Tasks → Auto search** no longer shows a plain "Success". It shows a "Skipped" result with the reason and the time until the next search, and the task description now explains the difference between the task schedule and the per-user interval. A manual run still respects the interval (#1533).

## [1.6.0] - 2026-10-31

### Added

- **Collections**: group games into manual collections or smart collections whose games are computed from rules (status, platform, genre, rating, release year, title), from the new **Collections** page under Library (#1199).
- **Activity, History and Blocklist**: the Activity section gains **History**, a searchable log of what happened to each download (grabbed, completed, imported, failed, needs review, removed, blocklisted), and **Blocklist**, a list of every release you blocked (previously in settings) (#1195).
- **System Tasks**: Similar to what exists in Sonarr/Radarr, this new page under Activity lists the scheduled background jobs (game updates, download status, auto search, xREL, Steam and RomM sync, RSS feeds, history cleanup...) with their last and next run, and a **Run now** button for each (#1195).
- **Leftover archive warning**: after an import, Questarr raises a warning notification when a finished download still holds archives that are still unpacked, with a hint to turn on Auto-unpack or extract them by hand (#1195).
- **Naming templates**: the import rename pattern now accepts the tokens `{Title}`, `{TitleThe}`, `{Year}`, `{Platform}`, `{Version}`, `{Group}`, `{Source}`, `{IgdbId}`, `{SteamAppId}` and `{Region}` (#1197). See [Library import](LIBRARY_IMPORT.md).
- **RomM integration**: If enabled, it places imports in RomM's platform folders (`snes`, `ps2`, `win`...). You can ask RomM to rescan after an import, and mark wishlist games that RomM already has as owned, from **Settings → Import** (#1202). See [Library import](LIBRARY_IMPORT.md#romm-integration).
- **Game videos**: IGDB trailers and gameplay clips are shown in a carousel on the Media tab of the game details page. They play in a privacy-enhanced YouTube embed that loads only on click (#1194).
- **Release scoring**: every search result now gets a score built from a title match, indexer category, platform and quality rules, a per-user **release profile** (minimum score, preferred protocol, required and ignored terms, minimum seeders, maximum size) and your own **custom formats** (conditions on the title, group, uploader, category, protocol or indexer, each adding or removing points, or rejecting the release outright).
  - The manual search shows the score, its breakdown and why a release was rejected
  - The auto-search only considers accepted releases, keeps the best-scored copy of a duplicate and orders the rest by score, then preferred protocol, then your sort order.
  - Releases the xREL PreDB lists as nuked are rejected, and the search shows an xREL badge.
  - Configure it under **Settings → Release Scoring**,
  - Preferred Release Groups card: existing preferred groups become a "Preferred release group" format worth +50 (#1196).
  - In the manual download dialog, rejected releases are hidden by default with a badge showing how many: untick **Hide rejected releases** to see them, or set the default under **Auto-download rules** (#1231).
- **Release trust badge**: each search result also shows one verdict, **Trusted**, **Unverified** or **Risky**, with the reasons behind it. The verdict comes from the rejection reasons and facts, not from the score, so changing a rule weight cannot turn a nuked release into a trusted one (#1250). Trust levels:
  - Risky means a hard signal: nuked on xREL, an executable or script payload, a video, music or book, or a blacklisted release.
  - Trusted needs an accepted release with a clear title match and evidence that is hard to fake: listed on xREL with a size within 25 % of yours, or a preferred release group.
  - A name alone on xREL, or an xREL lookup that could not run, stays Unverified.
- **Recommended custom formats**: an **Install recommended formats** button adds a starting set that pushes down crack-only, demo and pre-installed releases, rejects trainers, keygens and activators outright, and favors releases that include updates and DLC and a few trusted repackers. Formats you already have are not duplicated (#1224).
- **Scoped API keys**: API keys now have an access level (all, library write, read, game requests or admin) and an optional expiry of 1 to 365 days, chosen in **Settings → Connections → API Keys**. The **admin** access lets deployment tooling configure Questarr (download clients, indexers, notifications, settings, import paths) from a script without an interactive login; treat such a key like an administrator login (#1289).
- **SeerrNG/Gameyfin Integration**: In API keys, the new **Game requests (SeerrNG)** access lets SeerrNG request PC games from Questarr through a provider API that follows the QuestarrNG contract. Integration routes are limited to 300 requests per minute per key (#1198). See [SeerrNG](SEERRNG.md), [Gameyfin](GAMEYFIN.md) and [API](API.md#api-keys-management).
- **Release classification**:
  - Smart release filtering through machine learning, built in and free. Questarr recognizes patches, DLC, full games and non-game files (software, movies, soundtracks) right on your server, before anything is downloaded. No account, no API key, nothing leaves your network.
  - Unsure cases can optionally be double-checked by a cloud model, and anything classified as a patch, DLC or non-game file is held for your review instead of being downloaded blindly (you can also hold releases the classifier cannot decide on).
  - In detail, Questarr works out whether a release is the full game, a patch, DLC, an expansion, or something to avoid such as a crack only, demo or soundtrack. A release classified as a patch, DLC, crack only, demo or soundtrack is held for your review instead of being downloaded unattended.
  - It applies to automatic downloads and to the manual search results alike, so a release gets one type everywhere.
  - Questarr tries fast built-in rules first, then a small local model that ships with Questarr, including the Docker image, and runs offline (trained on 964 labeled releases, #1291), and only asks the optional TypeSafe cloud provider when those cannot decide.
  - Pick the mode (`hybrid` by default, `local` to never leave your server, `cloud` for the previous cloud-only check), the confidence threshold and whether unclassified releases are held under **Settings → Release Scoring → Release classification**, with no restart needed (#1258, #1263, #1265, #1266, #1267).
- **Review the classification**: Releases the classifier was unsure about can be kept for you to label under **Settings → Release Scoring → Release classification review**, which flags a disagreement between the cloud and local models and notifies you each time 25 more releases wait for review (#1261, #1262, #1270). You can also share your verified labels with the maintainer to help improve the public model: tick **Share my verified labels automatically** (off by default), and only the release name, game title, label and model version are sent, never anything about your library, with **See what will be sent** showing the exact rows (#1271). See [Release classification](RELEASE_CLASSIFICATION.md) (#1264).
- **Update available badge and filter**: library games with newer update releases on your indexers show an **Update available** badge on their card and on the game page, and a new **Update Available** filter in the Library lists only those games. The plain search-results badge shows only when no update release is waiting (#1240).
- **Backlog roulette game length**: choose a short adventure (up to 5 hours), a weekend quest (up to 15 hours) or a longer journey (up to 40 hours) from the IGDB completion estimate; games without a known estimate stay out of length-filtered draws. See [Backlog roulette](BACKLOG_ROULETTE.md) (#1272).
- **Ignored folders in Library Import**: **Ignore** on a Needs Review folder removes it for good, so later scans skip it before listing its files, for example a Proton build next to your games. An **Ignored Folders** list under Needs Review restores a folder, which queues a rescan of its root folder, see [Library Import](LIBRARY_IMPORT.md) (#1239).
- **Notification links**: set `APP_URL` and Apprise alerts include a link to the page they are about, such as the game, the Downloads page or the right settings tab. See [Notifications](NOTIFICATIONS.md#context-links).

### Changed

- **Docker image**: development dependencies are pruned in their own build stage and the final layers are no longer recursively re-owned, so the image ships without them (#1260). As a result, the image is significantly smaller.
- **Game details page**: a game now opens on its own page instead of a pop-up. You can bookmark or share its address, open it in a new tab from the card title or with a middle-click on a card.
- **RSS feed errors**: the error detail on a failing feed is now an accessible tooltip instead of the browser's native one (#1230).
- **Weekly pre-releases**: a weekly workflow publishes a `vX.Y.Z-dev.YYYYMMDD` pre-release and the Docker tags `weekly` and `dev`, never `latest` (#1192). Their notes end with a list of contributors, bots excluded (#1222), counted by commit (#1269). See [Operations](OPERATIONS.md).

### Fixed

- **Release scoring changes now apply to open searches**: saving the release profile or a custom format left previously fetched search results in the browser cache, so a rule weight changed to 0 still showed its old penalty until the page was reloaded. Saving now drops those cached results (Doezer/Questarr#1376).
- **Download search while typing**: the manual download dialog waits a little longer after you stop typing before searching, and a search that a newer one replaces is cancelled instead of piling up requests on your indexers (#1293).
- **Library import**: platform names, folders and Game Gear are now handled correctly (#1212).
- **Auto-search paging**: for a wanted game with many update releases, auto-search keeps paging through indexer results until a main release would survive final selection, instead of stopping on a first page made only of updates (#1214).
- **Usenet downloads**: a download marked failed is restored and imported once NZBGet or SABnzbd no longer reports a failure, for example after you fix a wrong archive password and post-process the item again. Questarr checks failed downloads from the last 14 days every 10 minutes. NZBGet failures now say why (wrong password, unpack, par2 repair, missing articles, malformed NZB, disk space) instead of a bare error, including the `SCAN` and `SPACE` statuses (#1235).
- **Archive password over HTTP**: an NZBGet downloader with **Allow insecure LAN** turned on can send an archive password over plain HTTP again; without that option, the error now suggests it. A request carrying a password or credentials over plain HTTP is no longer sent to another host if the server redirects it, apart from a same-host upgrade to HTTPS (#1235).
- **Home Assistant add-on**: the add-on starts the server with `node` directly instead of through npm (#1208).
- **Recently Released sort**: the Library sort lists games already out first, newest first, then unreleased games soonest first, and games without a date last, instead of putting future releases at the top (#1243).
- **Nintendo Switch dumps**: the Library scan reads the title id in file and folder names (for example `Hades [0100535012974000][v0].nsp`), matches flat files as well as folders, attaches an update or DLC to its base game, strips tags such as `[UPD]`, `[NSZ]` and region codes from the title, and retries IGDB without its platform filter when the filtered search is weak (#1241).
- **Library rescans**: folders already linked to a game are skipped instead of reappearing in Needs Review, and new files in them are still attached (#1234).
- **Manual import Auto-Unpack**: the Unpack Archive switch in the manual import dialog follows your saved Auto-unpack default and picks up a changed default, instead of always starting off; a password-protected retry still turns it on (#1278).
- **IGDB platform and genre lists**: an empty list from IGDB (unconfigured or unreachable) is no longer cached, by the server or by the browser, so the filters recover once IGDB answers again, and platforms are filtered on the current `platform_type` field instead of the deprecated one (#1223).
- **Download-search platform filter**: selecting several consoles, for example Wii and PS3, no longer hides the releases of all but one of them; every platform a release name can express is now understood by the filter (#1281).
- **VirusTotal test button**: the test now uses the complete EICAR file hash, so a valid API key is confirmed instead of failing on a malformed hash (#1279).
- **Legacy session token migration**: a pre-1.5.0 token left in `localStorage` is now carried over as an in-memory bearer token for the current tab and removed from `localStorage`, in a post-commit effect instead of during React render. The app waits for it before calling `/api/auth/me`, which also makes it safe under StrictMode. It is not stored as a cookie, so the next reload asks you to sign in again (#1193).

### Dependencies

- Routine updates to production and dev dependencies, GitHub Actions, and `framer-motion` 14, and `follow-redirects` pinned to 1.16.2 and `body-parser` to 2.4.0, with `multer` 2.5.0, for high advisories (#1188, #1189, #1190, #1191, #1205, #1206, #1218, #1219, #1220, #1228, #1229, #1236, #1244, #1245, #1246, #1247, #1249, #1252, #1259, #1288, #1290).

### Contributors

Thanks to everyone who contributed to this release:

- @UnderwaterOverground
- @denial3x
- @JEFF7712

## [1.5.0] - 2026-10-12

### Before you upgrade

- **Sign in again once**: sessions moved to httpOnly cookies, so the first page load after upgrading asks for your password again.
- **Plain-HTTP indexers and download clients**: credentials require **Allow insecure LAN connection** over HTTP. SQLite migration `0044` opts existing HTTP connections in once, preserving 1.4.x behavior; new connections stay opted out. Review any SQLite release-candidate HTTP opt-outs after upgrading, since this backfill turns them on. PostgreSQL has no backfill and preserves existing choices (#1022, #1061, #1175).
- **Reverse proxy**: set `TRUST_PROXY` for your proxy hops or addresses after upgrading; see [proxy setup](REVERSE_PROXY.md).
- **Forgotten password in Docker**: the image has no `npm`, so run the reset script with `docker exec -it questarr su-exec questarr node dist/scripts/reset-password.js <username>` (replace `questarr` with your container name). Outside Docker, `npm run reset-password -- <username>` still works.

### Added

#### Library & Discovery

- **Root folder / Scan Disk**: discover games already present on disk, plus safe recursive file discovery within a game's own folder to reconcile files already there (#943, #892, #938).
- **Library Import**: [Discover games on disk](LIBRARY_IMPORT.md), follow scan progress, and review unmatched folders by searching IGDB.
- **Backlog roulette**: [Pick your next game](BACKLOG_ROULETTE.md) from Library or Playing, reroll, or mark an owned game as Playing. Toolbar actions remain reachable at narrower widths (#1165, #1184).
- **Platforms setting**: one Settings → Appearance → Platforms list to always only see your platform of choice by default across Library, Discover, Add Game, and download search (#1018, #1104).
- **Per-game target platforms** for automatic downloads (#1048).
- **Platform and release year filters** on game search (#897).
- **Library filters**: added filters to hide shelved games and games already owned from search/discover results (#1089).
- **"Playing" status** for games (#1043), with a dedicated **Playing** page — journal notes, a milestones checklist, screenshots, and Steam achievements per game (#1080).
- **Crack status** section on the game detail page (#1012, #1062).
- **Time to Beat** via IGDB's official endpoint (#1063).
- **Sort menu** on the Library page, plus an indexer-priority sort option for downloads (#980, #963).
- **DLC & expansions**: games now persist their IGDB expansions and show them in a new DLC tab on the game detail page, with cover art, release year, and a category badge (#1105).
- **Installed version**: each game records the version you have installed, editable in the game details modal with suggestions from your downloads' release names. It is filled in automatically when a full-game or update download finishes, and update releases that are not newer than it no longer raise "Game Updates Available" (#1142).
- **File categories**: change the category of a file in a game's Files tab; your choice survives later rescans (#1140).
- **xREL**: surfaces a release's nuke reason with a "Nuked" badge (#948).
- **Screenshot lightbox**: carousel navigation with arrow-key and swipe support, plus an image counter (#804).
- **Wishlist**: configurable grid column count (#871).
- **Content filtering**: filters to hide erotic and age-restricted (ESRB AO / PEGI 18) games from the library, search, and discovery pages (#808).
- **Windows 2000 style mode**: a retro cosmetic theme (#807).
- **Sidebar**: moved the xREL and RSS pages under Discover (#1086). Wishlist moved into Library group alongside Playing; on mobile, Playing replaced Wishlist in the pinned bottom-nav slots (Wishlist stays reachable via "More") (#1080). All Games and Playing now show their game counts like Wishlist, Playing in its cyan status color (#1161).

#### Downloads & Import

- **AI release analysis (TypeSafe/Jev)**: [EXPERIMENTAL/OPTIONAL/BYOK] auto-download can run an AI legitimacy check and hold a suspicious match for manual review (notified over Apprise) instead of downloading it (#1070, #1077, #1078). Uses Jev model from TypeSafe via OpenRouter, with your own API key. [Learn about Jev](https://share.gemini.google/lrbViMx1ndNB)
- **Packs/Addons** download category (#876).
- **Password-protected archives** are now routed to manual review with a password prompt, instead of failing (#1033).
- **SABnzbd**: archive password support for G4U-style releases (#962).
- **Pre-import security scanning**: [OPTIONAL] VirusTotal (hash lookup) and ClamAV (local deep scan) checks before a download is unpacked or moved into the library; a detection quarantines the download and raises a Security Alert notification instead of importing it (#1102).
- **Import review**: incomplete ClamAV scans stay in Pending Manual Imports instead of quarantine; ISO images remain intact during auto-unpack, and Sort Extras preserves internal game layouts while recognizing release-level extras (#1179).
- **Pending imports**: orphaned downloads (missing game record) get a dedicated "Link Game" action to reattach them instead of stalling silently (#932).
- **Download search**: results now link back to their indexer/source page (#872).
- **Global release name blacklist**: Settings → Search & Downloads lets you hide any release whose title contains a given term, case-insensitively, across manual search, both auto-search cycles, and AI enrichment/auto-download (#1112, closes #991).

#### Integrations

- **PostgreSQL backend**: [OPTIONAL] Questarr can now run on PostgreSQL instead of SQLite, selected with `DB_DIALECT=postgres` plus `DATABASE_URL` (setting `DATABASE_URL` alone keeps SQLite) (#1046). See `docs/DATABASE.md` if you're looking to migrate from SQLite.
- **Playnite integration**: API keys, an integration API, and a Playnite extension. See [the extension's README](https://github.com/Doezer/Questarr/blob/main/extensions/playnite-questarr/README.md) for setup (#986).
- **Steam wishlist**: optional auto-sync on a configurable interval, alongside the existing manual sync (#805).
- **RSS refresh schedule**: Enabled feeds refresh automatically at startup and hourly (#1164).
- **Prowlarr sync defaults**: Remember the connection and apply optional priority and category defaults to synced indexers (#1148).
- **Apprise API login**: Support authenticated Apprise API servers with an optional username and password (#1154).
- **Update notification controls**: Mute update and add-on alerts independently for Shelved and Completed games (#1159).

#### Deployment & Admin

- **Deployment**: Windows installer build (#933); a Helm chart, a Proxmox VE LXC script, and CasaOS/Umbrel/Cosmos Cloud app-store definitions (#983, #985, #982).
- **Reverse proxy subdirectory deployments**: `QUESTARR_BASE_PATH` is now a runtime server config (no rebuild needed) for serving Questarr behind a path prefix; see `docs/REVERSE_PROXY.md` (#844).
- **`/api/status`**: new dashboard endpoint (#984).
- **Debug logging**: optional logging of full downloader responses (#927).
- **Telemetry**: [OPTIONAL] automatic reporting of unhandled server errors (#924). This uses the same function as the "Send Logs" button in the logs page and allows maintainers to proactively analyze errors not necessarily raised by users.
- **Password reset**: `npm run reset-password -- <username>` CLI script for a forgotten admin password; in Docker, see _Before you upgrade_ (#860).

### Fixed

- **Discover downloads**: downloading, sending to a downloader, or blacklisting from a game’s details adds it to the library as Wanted first, or reuses its existing record (#1174).

#### Import & Archives

- **Archive updates**: extracting into an existing game folder preserves unrelated installed files and saves while adding or replacing the archive's files (#1180).
- **Download tracking**: client outages and temporary torrent errors keep tracking active; interrupted imports and jobs removed near completion go to manual review when post-processing is enabled. Auto-search skips releases that already failed for that game (#1183).
- **Wii U imports**: releases and IGDB platform matches now use the `Wii U` destination folder (#1178).
- **Hardlink import**: falls back to copy when hardlinks are unsupported, including for multi-file downloads (#873, #978).
- **Import**: `modeUsed` was only reporting the last per-file fallback (#931).
- **Import**: a download that disappeared from the client (e.g. pruned after a seed-ratio limit) was silently marked owned without importing anything; now routed to manual review (#837). A failed import used to dead-end with no retry path; failures now go to Pending Manual Imports so they can be adjusted and retried (#840).
- **Import**: a single-file torrent saved outside a subfolder produced a 500 instead of importing (#856).
- **Import**: auto-import failed when a torrent's name differed from its folder, as with FitGirl repacks; Questarr now uses the files' common root folder (#968, #1141).
- **Library Import**: linking a Needs Review folder to a game failed with "Selected IGDB game not found in top candidates" for many release names; each entry can now also be searched on IGDB by name (#1163).
- **SABnzbd**: fixed the manual Confirm Import path resolution and a history lookup that missed archived/failed downloads (#940, #1044); manual Confirm Import could also build a duplicated source path (`.../release/release`) (#937).
- **SABnzbd categories**: use the downloader's configured category when an add request does not specify one (#1169).
- **NZBGet**: the configured category was never applied to new downloads (#851); completed downloads with a non-`SUCCESS/ALL` history status were reported as aborted (#855); `downloadDir` was never populated on completion, so successful downloads never reached import (#932).
- **Usenet**: download ids (e.g. SABnzbd's `nzo_id`) were incorrectly lowercased on claim/scan routes, breaking case-sensitive status lookups (#1055).
- **Nintendo Switch**: fixed silent import failures for NSP/XCI releases (#1021).
- **Archive extraction**: RAR archives silently produced empty output instead of failing loudly; routed through a working extractor, ending on Alpine-native 7-Zip plus RARLAB's official `unrar` binary for reliable RAR/multi-volume support (#803). Archives now unpack at the destination instead of the downloader directory, with hardened multi-volume (`.partN.rar`, `.7z.NNN`) sibling detection (#1049). A large/slow extraction could also be re-triggered mid-unpack by the next status check, clobbering itself (#1014).

#### Downloaders & Indexers, Integrations

- **Apprise packaging**: fix Python dependency compatibility and include timezone data on Windows (#1171).
- **qBittorrent**: v5+ downloads not tracked when the API returns an async `pending_count`; v5.2+ torrent-upload success not recognized; a fallback for v2.0.2 (#1015, #926, #869).
- **Older qBittorrent and Prowlarr**: verify torrent tags when clients ignore tag filters, fall back to title matching when add tags are unsupported, and normalize Prowlarr download links reflected as HTTP behind a TLS proxy (#1182).
- **Prowlarr**: download links no longer double-wrapped when the proxy URL comes back on a container IP (#1007).
- **Prowlarr HTTP credentials**: Honor the insecure-LAN choice and explain when credentials are withheld over HTTP (#1148).
- **Newznab/Torznab categories**: Fix searches using multiple categories (#1149).
- **Release titles**: a download was rejected with "Validation failed" when an indexer returned a title spread over several lines (#1119).
- **Release matching**: Avoid matching sequels when searching for the original game, while accepting updates to the intended game (#1164).
- **Indexers**: search categories outside 40xx/10xx were being dropped; hardened Newznab/Torznab caps discovery (#1058, #951).
- **Downloaders**: credential policy now validates the resolved URL, not just `useSsl` (#1061).
- **IGDB**: validated the rate-limit setting's range; canonicalized/deduped game editions in search results (#1020, #950).
- **Unraid**: fixed the Community Applications template category and default `PUID`/`PGID`, and added an optional Library Path and `UMASK` setting (#850, #886).
- **safeFetch**: fixed the `Host` header being silently replaced by the resolved IP on plain-HTTP requests, which broke Prowlarr's proxy-link matching (#822).
- **HTTPS**: the `ssl.redirectHttp` option never redirected anything, because its middleware was registered after the web app's catch-all route. It now runs ahead of every route and keeps the base path and query string. With `QUESTARR_BASE_PATH` set, the HTTPS listener now also serves the app under that path, like the HTTP one.

#### Documentation

- **`docs/SECRETS.md`** §8 wrongly said the `pg-to-sqlite` credential-logging issue was still open; it was fixed in v1.4.0. Now states the affected range (v1.1.0–v1.3.1) and that operators who kept logs from that range should rotate their Postgres password.
- **v1.1 Migration guide**: added the Compose project name to `docs/MIGRATION.md`'s own example commands (#1084).

#### UI & Misc

- **Clipboard**: copy buttons now work on non-secure (HTTP) contexts (#961).
- **Direct links**: reloading or bookmarking a nested page such as `/activity/imports` showed a blank page (#1135).
- **Login**: the Login button could stay disabled after a session expired (#1122).
- **Calendar year view**: past months and releases are greyed out, comparing datetime releases by their local calendar day (#1160).
- **Release notifications**: no longer sent for games added with a release date already in the past (#874).
- **Scroll areas**: scrollbars stayed hidden except while actively scrolling (#875).
- **Game status**: a game marked Playing, Shelved or Completed kept being reset by the download pipeline: an update download flipped it to Downloading, then Owned on import (or Wanted if the download failed), and a root-folder scan flipped it to Owned. Those statuses are now left alone, update/pack searches keep running for Playing and Shelved games, and Discover treats them as owned.
- **Auto-search**: with a minimum seeders rule set, every Usenet result was dropped because NZBs have no seeders; the rule now only applies to torrents (as in the manual download dialog), and Usenet results rank by grabs.
- **Cover art**: games without a cover (manual or API adds) showed a broken image with its alt text on top, because the fallback pointed at a file that was never shipped. A bundled placeholder now takes its place.
- **API**: unknown `/api/*` paths returned the web app's HTML with a 200; they now answer with a JSON 404.

### Changed

- **Discover details**: Hide, Remove and personal ratings use the library record; rating an untracked game adds it as Wanted. Carousels refresh after library and visibility changes (#1181).

#### Auth & Settings

- **Auth**: migrated to httpOnly cookies plus CSRF, with a bearer-token fallback (#954).
- **IGDB credential validation** and a test-connection UI (#1064).
- **Settings**: reorganized tabs by domain; Platforms lives under Appearance, release terms and per-game blacklisted releases share one card, and Import sub-tabs wrap on phones. Discord webhook configuration lives on Stats (#1185, #949, #946).
- **Appearance**: unified theme selection into a single dropdown (#1042).

#### Performance

- **Calendar**: greyed out past days and games in the year view; optimized its date filtering for performance (#1051, #1076).
- **Downloads page**: optimized filtering with `useMemo` (#1041).
- Made the pending-imports alert collapsible across multiple reviews (#1038).

#### Mobile

- **Mobile**: personal notes collapse behind an Edit button; the Settings tab strip gets scroll-fade hints (#993, #969).
- **Game cards and navigation**: larger touch targets on mobile (the hide toggle stays 36px), plus responsive and accessibility fixes for cards, tags and the sidebar (#1130).

#### Other

- **API rate limit**: the general `/api` limit is raised to 600 requests per minute so busy libraries and the Downloads page no longer hit 429 errors (#1136).
- **AI release analysis**: Jev can classify a release as `unknown`; TypeSafe, the categorizer and auto-search treat it separately from `other` instead of dropping or mislabeling it (#1129).
- **License metadata**: align package, Helm, and deployment declarations on `GPL-3.0-only` without changing the project license (#1153).
- **Release packaging**: align the Helm app version and Home Assistant add-on version with 1.5.0; Helm chart version is 0.1.2.
- **Dependencies**: update bundled Apprise and its locked Python dependencies; refresh `http-cache-semantics` and `source-map-js` in the npm lockfile (#1150, #1152, #1173).
- **Logs page**: history limit raised from 200 to 1000 lines (#928).
- Dependency updates: `undici` 7.29.0 → 8.9.0 (direct dependency, used by the SSRF-safe fetch wrapper in `server/ssrf.ts`). No vulnerability fix — see `docs/CVE_FIXES_BY_RELEASE.md` for verification. Major version bump; undici 8.9.0 requires Node `>=22.19.0`, so Questarr's own `engines.node` floor is raised from `>=20` to `>=22.19.0` to match — this only formalizes existing practice, since CI (`node-version: 26.x`) and the production Docker image (`node:26-alpine`) were already on Node 26. Full test suite and `server/__tests__/ssrf.test.ts` verified green against the new version.

### Security

#### Access Control

- **API auth**: added a default-deny boundary and fixed an unauthenticated `GET /api/config` (#953).
- **Real-time channel**: the Socket.IO connection now requires the same session as the REST API. Before, anyone who could reach the port could open it and receive the live server log stream, notifications and download progress. A handshake that relies on the session cookie must also come from Questarr's own origin (reverse proxies that set `X-Forwarded-Host` work unchanged; otherwise list the public URL in `ALLOWED_ORIGINS` or `APP_URL`).
- **Per-user notifications**: notifications are sent only to the owning user’s Socket.IO room. Download, import, scan and log events remain app-wide for authenticated clients (#1081, #1149).
- **Apprise login transport**: authenticated HTTPS requests cannot be redirected to plaintext HTTP or another origin. HTTP URLs with a configured login show an unencrypted-credentials warning. The masked saved password survives CLI/API mode switches (#1154).
- **Proxy trust**: forwarded client-IP and HTTPS headers are ignored by default. Behind a reverse proxy, configure `TRUST_PROXY` for your proxy hops or addresses; see [reverse proxy setup](REVERSE_PROXY.md) (#1177).
- **Delete with files**: deleting a game whose library path is the library root (or an opted-in root folder) itself no longer removes that whole folder.
- **Auth**: failed login attempts are now logged for brute-force/credential-stuffing detection (#858); fixed an IDOR letting any user modify or delete another user's games, and strengthened the password policy to 8+ characters with a letter and a digit (#859).
- **Input validation**: hardened indexer search, qBittorrent, NexusMods, and game-status endpoints against unbounded/malformed input (#857).

#### Network & Downloads

- **Downloader SSRF**: closed a gap in outbound requests (#890).
- **Downloaders**: self-signed-certificate TLS bypass is now opt-in, not default (#947).
- **Archive import**: source reads are now restricted to configured downloader roots (#1052).
- **Indexers**: sanitized the comments URL before linking release titles (XSS) (#895); enforced the HTTP indexer API-key policy with a per-indexer insecure-LAN opt-in (#1022).
- **SSL settings**: the cert/key path containment check now runs on the same canonicalized path that's saved, closing a checked-vs-used mismatch flagged by CodeQL (#1113).
- **SPA catch-all route**: now rate limited, alongside the existing `/api` limiter (#1113).
- **Logs**: an indexer-controlled release title can no longer land in a `console.error` format-string position (#1113).

#### Scanning & Logging

- **Scan Disk endpoint**: limited recursive traversal with a max file count and time budget, and added rate limiting, reducing DoS exposure on large directory trees (#1069).
- **IPv6 scan limiter**: group requests by IPv6 subnet so rotating addresses within a subnet cannot bypass scan limits (#1149).
- **Archive extraction limits**: bound untrusted archive expansion by file count, unpacked bytes, timeout, and nesting depth; reject unsafe paths and links before extraction, and deduplicate split RAR volume continuations. Limits can be configured with the documented `ARCHIVE_*` environment variables in [SECRETS.md](SECRETS.md) (#1149, #1157).
- **Logging**: production no longer hardcodes the debug log level, and secrets are now redacted from logs; API keys/tokens are also redacted before logs are sent to support (#952, #960).
- **Search engines**: `/robots.txt` no longer bypasses security headers, and instances are kept out of search-engine indexes (#941, #939).

#### Dependency Vulnerabilities

- Fixed 17 known vulnerabilities in production dependencies since 1.4.2: `fast-uri` (6), `multer` (5), `ip-address` (2), `qs` (2), `undici` (1), plus a critical IP-spoofing vulnerability in `proxy-addr` (#879, #981, #997, #1000, #1028, #1066, #1118).
- Fixed 11 known vulnerabilities in build and test tooling that is not shipped in the production image: `js-yaml` 4.x (2), `nanoid` 3.x (2), `browserslist` (2), `baseline-browser-mapping`, `postcss`, `vitest`, `fast-copy` and `postcss-selector-parser`. The CI Semgrep install also moves to a PyJWT release that fixes 14 advisories, one of them critical.
- Patched the Docker base image's `openssl`/`expat` and removed its bundled npm CLI (dropping vendored `tar`/`ip-address`/`brace-expansion` copies) (#1113).

### Vulnerabilities Addressed

Inventory from `scripts/cve-report.mjs` / `scripts/cwe-report.mjs` against OSV.dev (`v1.4.2` → `main`). Fix versions checked per advisory; the fixes that already shipped in the 1.4.1/1.4.2 hotfixes are listed in that section, not repeated here.

#### Production dependencies

- **proxy-addr** (npm `overrides` pin) 2.0.7 → 2.0.8 — fixes **CVE-2026-90711** ([AIKIDO-2026-101201](https://security.aikido.dev/cve/AIKIDO-2026-101201), CRITICAL) — an undersized IPv4-mapped IPv6 trust-subnet prefix (e.g. `::ffff:10.0.0.0/8` instead of `::ffff:10.0.0.0/104`) was accepted without error but trusted every IPv4 address on the internet, letting unauthenticated clients spoof `X-Forwarded-For` and bypass IP-based access controls, rate limiting, and audit logging, vulnerable range `>=1.1.0 <=2.0.7`. Reaches production via `express`, which pins `proxy-addr: ~2.0.7` (a range that otherwise excludes the fix). Not yet indexed by OSV.dev, so absent from the script output.
- **fast-uri** (npm `overrides` pin) 3.1.4 → 3.1.7 — fixes 6 HIGH advisories (#879, #981). Reaches production through `ajv`, an optional peer of `@hookform/resolvers` (and dev-only through `secretlint`):
  - **CVE-2026-18446** (GHSA-7p8r-x3mc-p8w7) — host confusion via backslash authority introducer (fixed in 3.1.5)
  - **CVE-2026-75931** (GHSA-5jgf-p345-68v8) — host confusion via skipped IDN canonicalization on scheme-relative references
  - **CVE-2026-76172** (GHSA-jqff-g426-hqxp) — host confusion via percent-encoded scheme normalization
  - **CVE-2026-75975** (GHSA-f65p-4m7j-42xc) — SSRF via malformed IPv6 normalization
  - **CVE-2026-75899** (GHSA-fph4-wmhf-6fwf) — SSRF via repeated hostname percent-decoding
  - **CVE-2026-84292** (GHSA-qw65-cvwx-89v3) — authority injection via an unvalidated port in `serialize`
- **multer** 2.2.0 → 2.4.0 — fixes 5 CVEs (#1000, #1066):
  - **CVE-2026-82333** (GHSA-535w-7cp7-47q4, HIGH) — DoS via oversized array index in field names
  - **CVE-2026-77037** (GHSA-qfvm-cv95-jqjf, HIGH) — DoS via file descriptor leak on aborted uploads
  - **CVE-2026-77078** (GHSA-wc9g-mqfw-jrwm, HIGH) — DoS via crafted multipart field names
  - **CVE-2026-88932** (GHSA-3pph-fpjx-jg34, MODERATE) — DoS via orphaned disk writes on aborted uploads (fixed in 2.4.0)
  - **CVE-2026-77063** (GHSA-qvfw-j98x-7q72, LOW) — file size limit bypass via async `fileFilter` race condition
- **ip-address** (npm `overrides` pin, transitive via `express-rate-limit` and `socks`) 10.5.0 → 10.7.2 — fixes **CVE-2026-101913** (GHSA-rpw4-54j3-4h4q, MODERATE) — `Address6.isLinkLocal()` recognized `fe80::/64` rather than `fe80::/10` — and **CVE-2026-101910** (GHSA-2vr4-cq9g-pvrc, MODERATE) — the NAT64 local-use range `64:ff9b:1::/48` was not classified; both allowed SSRF and trust-boundary bypass (#1118).
- **qs** (npm `overrides` pin) 6.15.2 → 6.16.0 — fixes **CVE-2026-82417** (GHSA-4mjr-xmp4-gh2g, MODERATE) — DoS via attacker-controlled `isBuffer`, vulnerable range `>=2.2.5 <6.16.0` — and **CVE-2026-82562** (GHSA-x5fp-wj9c-mxmx, MODERATE) — array-limit bypass via bracket-key comma parsing, vulnerable range `>=6.14.2 <=6.15.3`. Reaches production via `express`/`body-parser`, both of which pin `qs: ~6.15.1` (a range that otherwise excludes the fix); the same override also closes the gap in `openid`, `steam-web`, and `superagent` (#997).
- **undici** (direct dependency) 8.10.0 → 8.10.2 — fixes **CVE-2026-85024** (GHSA-3wwx-pv8p-q78v, MODERATE) — DoS via an unhandled error in WebSocket permessage-deflate decompression (#1028). The earlier 7.29.0 → 8.9.0 major bump crossed no fix boundary (see Changed). Before it became a direct dependency, `undici` was only a dev-only transitive of `jsdom`, whose 7.28.0 → 7.29.0 refresh fixed CVE-2026-13697, CVE-2026-16728, CVE-2026-14643, CVE-2026-15157 and CVE-2026-16729 in test tooling.

#### Development dependencies (not shipped in the production image)

- **js-yaml** (npm `overrides` pin, scoped to `@eslint/eslintrc`, and the other nested 4.x copies) 4.3.0 → 4.3.2 — fixes GHSA-5p4m-2wfm-xmqj (no CVE assigned, HIGH) — quadratic CPU consumption in `!!omap` resolution — and **CVE-2026-84375** (GHSA-2883-xcg3-v3hh, HIGH) — `maxTotalMergeKeys` did not limit CPU use for empty merge sources (#894, #997, #998). The top-level `js-yaml` 5.x used in production was already unaffected.
- **nanoid** (nested under `postcss`) 3.3.12 → 3.3.18 — fixes **CVE-2026-67214** (GHSA-28wg-ghj8-5hjv, HIGH) and **CVE-2026-67213** (GHSA-2v37-7h3g-55p8, HIGH) — generators could loop indefinitely with a negative or zero size (#917). The production `nanoid` 6.x was never affected.
- **browserslist** 4.28.4 → 4.28.9 — fixes **CVE-2026-73088** (GHSA-73wf-gq98-2v4g, HIGH) — crash / prototype write via untrusted custom stats — and **CVE-2026-73089** (GHSA-c83g-rgw3-j3cx, HIGH) — unbounded memory growth via distinct query results.
- **baseline-browser-mapping** 2.10.40 → 2.11.21 — fixes **CVE-2026-45819** (GHSA-w5vr-8v7q-w6rv, MODERATE) — process termination on invalid input.
- **postcss** 8.5.18 → 8.5.28 — fixes **CVE-2026-69153** (GHSA-fxqj-rqcc-2cmp, MODERATE) — attacker-controlled `sourceMappingURL` could read arbitrary `.map` files when `from` is unset (#882).
- **vitest** / **@vitest/mocker** 4.1.10 → 5.0.1 — fixes **CVE-2026-84373** (GHSA-82fw-gwwq-j7x9, MODERATE) — path traversal / arbitrary file read via the redirect mock (#971).
- **undici** (scoped `overrides` pin under `node-gyp`, via `@lizenz/checker`) 6.28.0 → 6.29.0 — fixes **CVE-2026-85024** (GHSA-3wwx-pv8p-q78v), the same advisory as the production entry above (#1118).
- **fast-copy** (npm `overrides` pin, via `pino-pretty`) 4.0.3 → 4.1.0 — fixes GHSA-jggr-w7fw-pc2j (no CVE assigned, MODERATE) — stack exhaustion when copying deeply nested values.
- **postcss-selector-parser** (npm `overrides` pin, via `@npmcli/query`) 7.1.5 → 7.1.6 — fixes **CVE-2026-104844** (GHSA-rj75-hqrm-r3gf, MODERATE) — quadratic complexity in flat selector parsing. The unused `@tailwindcss/typography` dev dependency, which pinned the unpatched 6.0.10, is removed.
- **PyJWT** (CI Semgrep install, `.github/requirements/semgrep.txt`) 2.13.0 → 2.15.1 through Semgrep 1.178.0 → 1.180.0 — fixes 14 advisories, including **CVE-2026-102268** (GHSA-ffc3-869f-jxw9, CRITICAL) — asymmetric-PEM detection bypass with whitespace-mutated public keys — and HIGH key-confusion and redirect issues (CVE-2026-102266, CVE-2026-102267, CVE-2026-102271, CVE-2026-102272, CVE-2026-102273). Semgrep only scans the repository in CI and never handles tokens.

#### Container image

- Docker base image: `apk upgrade` for Alpine's patched `openssl`/`expat` (Trivy #417, #361, #351, #364, #363); removed the base image's bundled npm CLI after `npm prune`, dropping its vendored `tar`/`ip-address`/`brace-expansion` copies (Trivy #350, #287, #286, #272) (#1113).

### Removed

- **Legacy PostgreSQL migration tooling**: removed `scripts/pg-to-sqlite.ts` and
  `docker-compose.migrate.yml`. The tool dated from the v1.1 move off PostgreSQL
  and only knew about 8 of the project's 19 tables, so pointing it at a current
  database would have silently skipped the rest — and it continued past
  per-table failures while still reporting `Migration completed.` Operators
  still migrating a pre-v1.1 PostgreSQL installation should use the archived
  **v1.4.2** release — see [MIGRATION.md](https://github.com/Doezer/Questarr/blob/main/docs/MIGRATION.md), which now inlines the
  pinned compose file, links the sources by tag permalink, and spells out how to
  verify the result.

## [1.4.1 - 1.4.2] - 2026-08

Hotfix releases addressing dependency vulnerabilities

### Security

- **1.4.1 Dependency Vulnerabilities**: Fixed 6 known vulnerabilities in `brace-expansion` (3), `fast-xml-parser`, `js-yaml`, and `body-parser`, plus a devDependency-only fix in `fast-uri` and a second, devDependency-only resolution path for the `brace-expansion` advisories.
- **1.4.2 Dependency Vulnerabilities**: Fixed 4 known vulnerabilities in `ip-address` (3) and `socket.io-parser`.

### Vulnerabilities Addressed

#### 1.4.1

- **brace-expansion** (npm `overrides` pin `^5.0.8`, resolved 5.0.9) 5.0.7 → 5.0.9 — fixes 3 HIGH CVEs:
  - **CVE-2026-14257** (GHSA-mh99-v99m-4gvg) — DoS via unbounded expansion length causing an out-of-memory process crash
  - **CVE-2026-13149** (GHSA-3jxr-9vmj-r5cp) — DoS via exponential-time expansion of consecutive non-expanding `{}` groups
  - **CVE-2026-69152** (GHSA-rgw5-rvv9-x895) — DoS via unbounded intermediate arrays, bypassing the CVE-2026-14257 mitigation
- **fast-xml-parser** 5.10.0 → 5.10.1 — fixes **CVE-2026-73569** (GHSA-8r6m-32jq-jx6q, HIGH) — repeated DOCTYPE declarations reset entity expansion limits.
- **js-yaml** 5.2.1 → 5.2.2 — fixes **CVE-2026-73643** (GHSA-pm4m-ph32-ghv5, HIGH) — exponential parsing time in flow collections leading to denial of service.
- **body-parser** 1.20.5 → 1.20.6 — fixes **CVE-2026-12590** (GHSA-v422-hmwv-36x6, LOW) — an invalid `limit` value silently disabled size enforcement, allowing arbitrarily large request payloads.
- **fast-uri** (npm `overrides` pin, dev-only at the time) 3.1.3 → 3.1.4 — fixes **CVE-2026-16221** (GHSA-v2hh-gcrm-f6hx, HIGH) — host confusion via a literal backslash authority delimiter.
- **minimatch** override pinned to `^10.2.5` — closes a second resolution path for the `brace-expansion` advisories: `eslint-plugin-react`'s bundled `minimatch@3.1.5` still pulled the vulnerable `brace-expansion@1.1.x`. devDependency-only (not shipped in the production image), but flagged by `npm audit` without `--omit=dev`, so pinned for a fully clean audit.

#### 1.4.2

- **ip-address** (transitive, via `express-rate-limit`) 10.2.0 → 10.5.0 — fixes 3 CVEs; no `overrides` pin needed, `express-rate-limit`'s `^8.5.2` range already permitted 10.5.0:
  - **CVE-2026-69192** (GHSA-mwp4-54f8-5fhr, HIGH) — `Address4` decoded leading-zero octets as decimal while resolvers decode them as octal, allowing SSRF and trust-boundary bypass
  - **CVE-2026-54272** (GHSA-22jq-vg5j-6vgg, MODERATE) — misclassification of IPv4-mapped/NAT64 IPv6 addresses
  - **CVE-2026-69198** (GHSA-4xrf-jv44-h6hh, MODERATE) — a CIDR suffix on the parsed address suppressed special-use classification
- **socket.io-parser** (npm `overrides` pin) 4.2.6 → 4.2.7 — fixes **CVE-2026-69185** (GHSA-2m8v-j782-fhvr, HIGH, CVSS 7.5) — zero-attachment memory exhaustion, vulnerable range `4.0.0 - <4.2.7`. Reaches production via `socket.io`/`socket.io-client` (real-time download-progress and notification updates).

## [1.4.0] - 2026-07-16

Migration note:

- The `PORT` variable in `docker-compose.yml` has been split into two: `HOST_SIDE_PORT` (host-side binding, default `5000`) and `CONTAINER_INTERNAL_SIDE_PORT` (internal container port, default `5000`). If you had `PORT` set in your `.env` to customize the host port, rename it to `HOST_SIDE_PORT`.
- With Post-processing, don't forget to add your volume mapping to the docker compose file.

An easter egg has been added to the app; shouldn't be too hard to find if you think about the very famous easter eggs in gaming! Let me know what you think.

### Added

- **Post-Processing Pipeline**: Added an automated post-processing pipeline that handles unpacking and organizing files after a download completes (#583)
  - Files can be unpacked automatically by setting auto-unpack setting
  - An import modal is displayed via an alert in the library when the system cannot find the input or output path.
- **Import History**: New page listing import tasks (game claims, post-processing imports, Steam syncs) with a retention purge cron job to keep the history tidy (#714).
- **Deluge Support**: Added Deluge as a supported downloader (#697).
- **Synology Download Station**: Added support for Synology's built-in Download Station as a downloader (#567).
- **Apprise Notifications**: Added Apprise API and CLI notification modes. Use API mode with a remote Apprise server or CLI mode with the local `apprise` binary from Questarr settings. Bundled Python and Apprise in the default image so CLI mode works without a separate image split.
- **Personal Notes**: Added the ability to attach personal notes to a game.
- **Shelved Status**: Added a "shelved" status for games (#645).
- **Real-Time Logs**: Added a real-time log streaming page with configurable detail level and truncation for large payloads.
- **Send Logs**: Added the ability to send logs directly from the app for troubleshooting (#648).
- **Search Improvements**: Added a date filter and infinite scroll to search, plus the ability to delete a result from the library directly from search (#673).
- **Library Ratings**: Added a user rating filter and inline rating in the library's list view; the Stats page now shows average user rating.
- **Favorite groups**: Added favorite release groups for auto downloading releases, in the settings.
- **G4U as indexer**: Added g4u.to as an indexer type, using their VIP API (#689).
- **Vite Base Path**: Added support for deploying behind a custom base path (#630).
- **Code of Conduct**: Added Contributor Covenant Code of Conduct.
- **Downloaders Compatibility doc**: Added a document detailing compatibility for supported downloaders.

### Security

- **SSRF**: Hardened outbound fetches with DNS rebinding protection (#698).
- **Dependency Vulnerabilities**: Fixed 3 known vulnerabilities in `esbuild`, `form-data`, and `ws` (#734).
- **CI Hardening**: Applied StepSecurity best practices, added a blocking Semgrep SAST gate and secretlint scanning, and added automatic SBOM generation to the Docker release pipeline.
- **OpenSSF**: passed baseline 1, 2 and 3 security self-eval (ongoing for 'passing' check). Update to current checks and new ones for hardened security. New policies. See SECURITY.md on GitHub.

### Changed

- **Dashboard**: Consolidated the Dashboard into the Library component, removing the separate Library page.
- **Docker**:
  - Refactoring of the entrypoint script.
  - `SQLITE_DB_PATH` is now optional and exported with a default of `/app/data/sqlite.db`.
  - The `PORT` variable in `docker-compose.yml` has been split into two: `HOST_SIDE_PORT` (host-side binding, default `5000`) and `CONTAINER_INTERNAL_SIDE_PORT` (internal container port, default `5000`). If you had `PORT` set in your `.env` to customize the host port, rename it to `HOST_SIDE_PORT`.
- **Dependencies**: Node 22 to 26. Removed duplicate `@types/multer` entry from `package.json`; updated Radix UI, semver, and other minor dependencies; upgraded `codecov/codecov-action` from v5 to v7; updated numerous packages via Dependabot including `lucide-react`, `recharts`, `framer-motion`, `jsdom`, `express`, `express-rate-limit`, `@tanstack/react-query`, `react-hook-form`, and GitHub Actions.
- **Performance**: Optimized the Add Game modal's collection-status check with a Set lookup (#677); the downloads page now polls every 30 seconds.
- **Downloaders Module**: Refactored `downloaders.ts` into smaller modules for easier maintenance (#627).
- **Notifications Behaviour**: the notifications now trigger only once per event, instead of once per cron job.
- **Genres & Platforms Display**: Overflow-safe tag list for genres and platforms on game cards (#680).
- **Aborted Downloads**: Definitive downloader failures are now surfaced as "Aborted" instead of an unclear stuck state.
- **List View**: Removed the ultra-compact view in favor of an updated column-based row view.
- **Date display**: year-only release dates now display in full.
- **Release Date Sorting when adding a game**: IGDB results are not sorted by release date.
- **Mobile Experience**: Significant improvements to mobile layout and navigation (#644).
- **Downloader/Indexer Version Logging**: Periodic logging of downloader and indexer versions to aid troubleshooting (#649).

### Removed

- Removed the HLTB integration from Questarr (no API or stable service).

### Fixed

- Fixed status switcher UI and badge positioning in game details (#764).
- Fixed handling of the `stoppedDL` state in qBittorrent v5+.
- Fixed an error when adding a torrent via qBittorrent.
- Fixed a scrolling issue in the claim modal.
- Fixed Torznab/Prowlarr download URL rewriting so proxied URLs are no longer double-wrapped on host aliases (#647).
- Fixed the files view and missing seed/leech numbers in download details.
- Hardened download status checks and migrated the Steam logger.
- Addressed edge cases in auto-search download rules
- Fixed the "Has results" badge that would create an offset in the game card.
- Fixed the Home Assistant add-on: moved to the repo root and corrected /data permissions on fresh installs (#696). See [../questarr/README.md]

### Vulnerabilities Addressed

- **js-yaml** 4.1.1 → 5.2.1 — fixes **CVE-2026-53550** (GHSA-h67p-54hq-rp68, MODERATE) — quadratic-complexity DoS in merge-key handling via repeated aliases.
- **multer** 2.1.1 → 2.2.0 — fixes the 2 CVEs left open in the v1.3.0
  - **CVE-2026-5038** (GHSA-3p4h-7m6x-2hcm, MODERATE) — DoS via incomplete cleanup of aborted uploads
  - **CVE-2026-5079** (GHSA-72gw-mp4g-v24j, HIGH) — DoS via deeply nested field names
- **form-data** (transitive, resolved 4.0.5 → 4.0.6) — fixes **CVE-2026-12143** (GHSA-hmw2-7cc7-3qxx, HIGH) — CRLF injection via unescaped multipart field names/filenames.
- **ws** (transitive, resolved 8.18.3 → 8.21.0) — fixes 2 CVEs:
  - **CVE-2026-45736** (GHSA-58qx-3vcg-4xpx, MODERATE) — uninitialized memory disclosure
  - **CVE-2026-48779** (GHSA-96hv-2xvq-fx4p, HIGH) — memory exhaustion DoS from tiny fragments/data chunks
- **esbuild** (devDep) 0.28.0 → 0.28.1 — fixes GHSA-g7r4-m6w7-qqqr (no CVE assigned) — the Windows dev-server arbitrary-file-read issue flagged as still-open in the v1.2.1/v1.3.0 entries is now fixed.
- **esbuild, nested copy** — the new npm `overrides` entry (`@esbuild-kit/core-utils` → `esbuild ^0.25.0`) bumps that dependency's bundled esbuild from 0.18.20 to 0.25.12, fixing GHSA-67mh-4wv8-2f99 (no CVE, MODERATE — dev server accepts arbitrary cross-origin requests). Separately, `tsx`'s own duplicate nested esbuild copy (0.27.7, carrying the same GHSA-g7r4-m6w7-qqqr as above) was deduped away entirely by this bump round rather than upgraded.
- **vite** (devDep) 8.0.12 → 8.1.3 — fixes both issues left open in the v1.3.0:
  - **CVE-2026-53571** (GHSA-fx2h-pf6j-xcff) — `server.fs.deny` bypass
  - **CVE-2026-53632** (GHSA-v6wh-96g9-6wx3) — launch-editor NTLMv2 hash disclosure via UNC path on Windows

## [1.3.1] - 2026-05-13

### Fixed

- Fix NZB URL encoding for Prowlarr and other indexers where `+` characters in base64-encoded links caused "Invalid link" errors — applies to qBittorrent, Transmission, and rTorrent clients.
- Fix broken indexer URLs when fetching NZBs through clients that relay the request
- Fix auto-search download rules handling.
- Fix CRLF line endings in Docker entrypoint script to prevent container start failures on Linux hosts.

### Changed

- Improve rTorrent error message when Digest authentication fails.
- Added retry algo before marking a download as failed, reducing false-positive failures.
- Optimize dashboard statistics computation for faster page load.
- Optimize calendar year view by replacing `Date` parsing with string prefix matching, significantly reducing render time for large libraries.
- Add missing ARIA label to RSS feed delete button for screen reader accessibility.
- Updated Docker Compose and Dockerfile configuration.
- Dependency updates: React, express-rate-limit, fast-xml-parser, @types/express-session, and Docker CI actions.

### Addressed Vulnerabilities

- None

## [1.3.0] - 2026-04-11

### Added

- **Steam Wishlist Sync**: New button near Add game (displayed with Steam ID is provided in the settings) to sync up your backlog with your Steam wishlist, adding all games as wanted.
- **Add Game UX**: Pre-fill the add game search value with the current dashboard search query; display release date in the modal.
- **New game badges**: Three new games badges:
  - Results available, badge displayed when a game has downloads available (#517).
  - Update available, for owned games that have update type downloads available.
  - "Early Access" badge (#519).
- **Game Details Modal Redesign**:
  - Tabbed UI with IGDB metadata, full download history, game related links.
  - Game Data Integrations: IGDB and Steam metadata enrichment, gameplay-time estimates (#537), PCGamingWiki game URL lookup (#538), and NexusMods integration (#540).
  - User Ratings: Rate games directly from the game details (#530).
- **Notification on Download**: Notification updated when a download is sent to the download client, to display the downloader's name.
- **Download Linking**: Per-game and batch linking to games to claim existing downloads (#543).
- **New settings**
  - **Preferred Platform**: Select a preferred platform and filter results accordingly (#531).
  - **Preferred Release Groups**: Configure preferred release groups for auto-download, auto search and pre-filtering (#491).
  - **Auto-Search Control**: Disable auto-search for unreleased games with possibility to enable in settings (#394).
- **Stats Page**: New statistics page with Discord sharing support (#384, #493).
- **Blacklist Releases**: Blacklist unwanted releases directly from download search results (#490).
- **Updates Filter**: Filter library to show only games with available updates (#548).
- **Hide from Library**: Hide button in game details, accessible from all pages (#439).
- **Search Fields**: Added search/filter field to calendar, downloads, and wishlist pages.
- **Calendar — Year-Only Section**: Separate calendar section for games with a year-level release date but no exact date.
- **Download Enhancements**: Download indicators and shared view controls (#484); freeleech status, poster name, and leecher count per download item (#516); "Questarr-added" toggle (#523); platform filter in download dialog (#518).
- **Sidebar Page Counters**: Sidebar now shows active download count only; full counters added to the downloads page (#503).
- **Wishlist Improvements**: Toggle to show/hide unreleased games with reordered sections (released first) (#460).
- **Login Page**: GitHub link with current version info (#481).
- **Inline Priority**: Change indexer and downloader priority inline without opening settings.
- **PageToolbar**: Unified toolbar component replacing the standalone SearchBar and DisplaySettingsModal across pages (#521).
- **Migration Repair**: Automatic schema repair for the v1.2.2 → v1.3.0 migration path, to account for people using v1.3.0 before release. (#542).

### Security

- **SSRF**: Fixed SSRF vulnerabilities in RSS feed fetching (#404, #468) and magnet link redirects in qBittorrent (#508).
- **SSRF DNS Rebinding**: Fixed DNS rebinding bypass in SSRF protection layer (#385).
- **Rate Limiting**: Added brute-force rate limiting to the login endpoint (#455).
- **Credential Exposure**: Fixed credential logging, weak session secret enforcement, and missing brute-force protection (#415).
- **Information Leakage**: Fixed error messages exposing internal details (#421).
- **axios CVE**: Resolved critical axios vulnerability (#547).
- **CI Hardening**: Applied security best practices and pinned action SHAs in GitHub Actions workflows (#494, #504).
- **node-forge**: Upgraded from 1.3.3 to 1.4.0 to resolve a known vulnerability (#496).

### Changed

- **Lazy Loading**: Game details and download dialogs are now lazy-loaded for faster initial page load (#422).
- **Performance**: Server-side filtering for user games (#386); batch DB updates in game update cron job (#405); memoized sorted game lists in wishlist (#509); memoized search result sorting (#533).
- **Steam**: Removed Steam sign-in button and Steam API key requirement; fixed wishlist sync (#428).
- **IGDB**: Platform retrieval is now paginated to return complete results (#471).
- **RTorrent**: Refactored download path handling to prevent double-nesting of category directories.
- **Download Dialog**: Removed non-functional files field from the game download dialog UI; dialog no longer auto-closes after a successful download.
- **Game Card**: Displays primary genre only and shows N/A for unrated games.
- **Notifications**: Game update notifications now trigger only for owned games (#438).

### Fixed

- SABnzbd downloads lost on queue→history transition (#511).
- RTorrent download directory and NZB file parameter stripping (#472).
- Transmission download failures: RPC errors now surfaced correctly (#436).
- Torznab client not correctly handling Prowlarr redirect links (#487).
- Magnet link redirect handling for Transmission and rTorrent clients.
- Platform select dropdown overflowing the viewport (#512).
- Download search results, UI state, and download action visibility (#515, #557).
- IGDB request failures on the Discover page (#522).
- Sort option "Health" not sorting correctly (#390).
- Search bar position displaced by clear button; stats bar disappearing during search.
- Validation error when adding a game without a cover URL.
- Pino logging objects by reference instead of value.
- One-time IGDB retry on HTTP 429 to avoid hammering the API.
- Download results table header not sticky during scroll.

### Addressed Vulnerabilities

- **fast-xml-parser** 5.3.7 → 5.7.1 — fixes 4 CVEs:
  - **CVE-2026-33036** (GHSA-8gc5-j5rx-235r, HIGH) — numeric entity expansion bypassing all expansion limits (incomplete fix for CVE-2026-26278)
  - **CVE-2026-27942** (GHSA-fj3w-jwp8-x2g3, LOW) — stack overflow in XMLBuilder with `preserveOrder`
  - **CVE-2026-41650** (GHSA-gh4j-gqv2-49f6, MODERATE) — XML Comment/CDATA injection via unescaped delimiters
  - **CVE-2026-33349** (GHSA-jp2q-39xq-3w4g, MODERATE) — entity expansion limit bypassed when set to `0` (JS falsy-evaluation bug)
- **node-forge** 1.3.3 → 1.4.0 — fixes 4 CVEs:
  - **CVE-2026-33896** (GHSA-2328-f5f3-gj25, HIGH) — `basicConstraints`/RFC 5280 cert-chain validation bypass
  - **CVE-2026-33891** (GHSA-5m6q-g25r-mvwx, HIGH) — DoS via `BigInteger.modInverse(0)` infinite loop
  - **CVE-2026-33894** (GHSA-ppp5-5v6c-4jwp, HIGH) — RSA-PKCS1 v1.5 signature forgery (Bleichenbacher-style)
  - **CVE-2026-33895** (GHSA-q67f-28xg-22rw, HIGH) — Ed25519 signature malleability (missing canonical-scalar check)
- **socket.io-parser** (npm `overrides` pin) 4.2.5 → 4.2.6 — fixes **CVE-2026-33151** (GHSA-677m-j7p3-52f9, HIGH) — unbounded binary attachments DoS
- **drizzle-orm** 0.45.1 → 0.45.2 — fixes **CVE-2026-39356** (GHSA-gpj5-g38j-94v9, HIGH) — SQL injection via improperly escaped SQL identifiers
- **express-rate-limit** 8.2.1 → 8.3.2 — fixes **CVE-2026-30827** (GHSA-46wh-pxpv-q5gq, HIGH) — IPv4-mapped IPv6 addresses bypass per-client rate limiting on dual-stack servers
- **multer** 2.0.2 → 2.1.1 — fixes 3 of 5 CVEs present since multer's introduction in v1.2.1:
  - **CVE-2026-3520** (GHSA-5528-5vmv-3xc2, HIGH) — DoS via uncontrolled recursion
  - **CVE-2026-2359** (GHSA-v52c-386h-88mc, HIGH) — DoS via resource exhaustion
  - **CVE-2026-3304** (GHSA-xf7r-hgr6-v32p, HIGH) — DoS via incomplete cleanup

---

## [1.2.2] - 2026-02-26

### Security

- **Docker**: Fixed container running as root user; adjusted user permissions for safer defaults (#424, #417).
- **SSRF Protection**: Fixed HTTP request SSRF vulnerability (#418).
- **fast-xml-parser**: Upgraded from 5.3.5 to 5.3.7 to address CVE (#416).
- **CI**: Pinned 3rd-party GitHub Actions to commit SHAs (#419).

### Changed

- Added `repository` and `engines` fields to `package.json`.
- Updated CI dependencies: `docker/build-push-action` 6.18.0 → 6.19.2 (#408), `docker/setup-qemu-action` 3.2.0 → 3.7.0 (#409).
- Updated runtime dependencies: `react-hook-form` (#410), `pino` 10.3.0 → 10.3.1 (#412), `@tanstack/react-query` 5.90.20 → 5.90.21 (#413), `dotenv` 17.2.4 → 17.3.1 (#414).
- Updated dev dependencies group (#411).

### Addressed Vulnerabilities

- **fast-xml-parser** 5.3.5 → 5.3.7 — fixes **CVE-2026-26278** (GHSA-jmr7-xgp7-cmfj, HIGH) — DoS via entity expansion in DOCTYPE (no expansion limit).

## [1.2.1] - 2026-02-21

### Added

- **SSL Support**: Added SSL support with optional HTTP to HTTPS redirection (#395).
- **ARM64 Support**: Added ARM64 architecture to CI builds (#388).

### Changed

- HSTS is disabled if SSL is disabled.
- Updated dependencies including `fast-xml-parser`, `semver`, `dotenv` (#378, #379, #380, #381).

### Fixed

- Fixed issue with tracked `sqlite.db` and updated `.gitignore`.

### Addressed Vulnerabilities

- **fast-xml-parser** 5.3.4 → 5.3.5 — fixes **CVE-2026-25896** (GHSA-m7jm-9gc2-mpf2, CRITICAL) — entity-encoding bypass via regex injection in DOCTYPE entity names.

## [1.2.0] - 2026-02-08

- **RSS Feed Support**: Added a dedicated page for RSS feeds with capabilities to manage feeds and view items.
- **xREL Integration**: Implemented integration with xREL.to for game release notifications and metadata.
- **Download Modal Redesign**: Complete redesign of the download dialogs (simple and advanced) for improved usability.
- **Compact View**: Added a density setting to toggle between comfortable and compact list views in Dashboard, Library, and Wishlist.
- **Enhanced Notifications**: Added links to notifications, allowing direct navigation to relevant games or pages.
- **Security hardening**: Introduced protections for SSRF, missing security headers, and improved IPv6 validation.

### Changed

- **Privacy**: Removed Google Fonts dependency for better privacy and offline support.
- **Performance**: Optimized metadata refresh with chunked fetching and improved Prowlarr indexer synchronization.
- **Settings**: Updated settings page with tabbed navigation for better organization.
- **UX**: Enhanced password visibility toggles and accessibility throughout the app.
- **Logging**: Improved log truncation for better performance and privacy.

### Fixed

- Fixed Content Security Policy (CSP) preventing version checks.
- Resolved UI issue where the close button overlaid the cover image in GameCard.
- Fixed timestamp calculation issues affecting notification times.
- Reduced log verbosity for SSL verification errors.

### Addressed Vulnerabilities

- **fast-xml-parser** 5.3.3 → 5.3.4 — fixes **CVE-2026-25128** (GHSA-37qj-frw5-hhjh, HIGH) — RangeError DoS via numeric entities.

## [1.1.0] - 2026-01-19

### Added

- **SQLite Support**: Migrated database engine from PostgreSQL to SQLite for a simpler, "single-file" deployment.
- **Migration Tooling**: Added `docker-compose.migrate.yml` and `pg-to-sqlite.ts` to automatically convert data from old PostgreSQL installations.
- **Improved Docker Experience**: Default environment variables and automatic directory creation for a true "Pull & Run" experience.
- **Migration UI Warning**: Added a prominent banner on the Setup page to prevent users from accidentally skipping the migration process.

### Changed

- Refactored `storage.ts` and `schema.ts` for SQLite compatibility.
- Simplified `docker-compose.yml` (removed PostgreSQL service).
- Updated `README.md` and added `docs/MIGRATION.md` with detailed upgrade instructions.

### Fixed

- Improved reliability of database initialization on fresh installs.

## [1.0.5] - 2026-01-18

### Changed

- Update to docker-compose.yml file to make port a variable throughout.

### Fixed

- Initial setup not working

## [1.0.4] - 2026-01-13

- Initial release of the changelog

### Added

- feat: added links to torrent on indexer if available
- feat: add indexer filtering to download items in GameDownloadDialog
- feat: add indexerName to DownloadItem interface
- feat: add auto sorting functionality for downloaders and indexers based on priority and enabled status
- Add contributors list and shorten readme

### Changed

- refactor: added new max width for download title, aligned tooltip with changes, added underlines on hover to links
- Dep updates
- Update downloader and indexer pages to sort by enabled status, then priority and update disabled style
- feat: update downloader input placeholder to reflect selected type
- Allow IGDB configuration during initial setup, removing the need to edit the .env or docker-compose file.
- Updated deployment workflow
- Improved URL parsing to fix some issues when using external indexers/downloaders
- Refactoring of migration runner for more reliability

### Fixed

- fix: added missing seperator to download modal #312

---

> This changelog follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
