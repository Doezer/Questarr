# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [1.7.0] - Unreleased

### Added

- **FitGirl magnets and search**: RSS items now keep the first magnet link of their post and show a **Magnet** button that sends it to your torrent downloader, linked to the matched game. FitGirl is also a built-in search source next to the indexers: manual and automatic searches return its repacks with their magnet link, even with no indexer configured. Set `FITGIRL_SEARCH=false` to turn the search off (Questarr-mgmt#136, #1515). See [RSS feeds](RSS.md#magnet-links) and [Indexers](INDEXERS.md#fitgirl-search).
- **DODI Repacks feed**: fresh installs get the DODI Repacks RSS feed next to FitGirl, and repack titles like `880- Game (v1.2) [DODI Repack]` now lose the post number and the tag before the game search (Questarr-mgmt#133, #1509).
- **TorBox hoster links and per-link provider choice**: **Add download links** and the RSS **links** button now work with a TorBox downloader that fetches files to this server. With several debrid downloaders enabled, each link goes to the first one (by priority) that supports its host, and the dialog shows which provider will take each link (Questarr-mgmt#109, #1512). See [TorBox](TORBOX.md#direct-download-links).
- **TorBox options**: the TorBox downloader can send **Cached torrents only**, choose a **Seeding** mode (account default, auto, always or never) and refuses private tracker torrents unless **Allow private tracker torrents** is on, since that can get a tracker account banned. Common TorBox errors (not cached, active download limit, torrent too large) are shown in plain words (Questarr-mgmt#134, #1511). See [TorBox](TORBOX.md#options).
- **macOS tarball**: tagged releases now attach `questarr-<version>-macos-arm64.tar.gz` and `questarr-<version>-macos-x64.tar.gz` (with SHA-256 files). They bundle Node.js; `install.sh` installs Questarr for the current user (no sudo) in `~/Library/Application Support/Questarr` as a launchd agent that starts at login and listens on `localhost:5000`, and `uninstall.sh` removes it while keeping your data. The archives are not signed or notarized (Homebrew tap to follow), and the new release job has not run on a real tag yet.
- **Linux tarball**: tagged releases now attach `questarr-<version>-linux-x64.tar.gz` and `questarr-<version>-linux-arm64.tar.gz` (with SHA-256 files). They bundle Node.js and a `questarr` systemd service installed by the included `install.sh`, for hosts that run Linux without Docker. See the README (Questarr-mgmt#108).
- **PlayStation and Xbox achievements** (Questarr-mgmt#78): **Settings → Connections** has two new cards next to RetroAchievements. **PlayStation** reads the trophies of your account from a saved NPSSO token (an unofficial sign-in that Sony can change), **Xbox** reads your achievements through an OpenXBL key. Both match a game by title and platform, sync every 12 hours or on demand, show progress on the cards and in Stats, and notify on new unlocks. The secrets are stored encrypted and never returned.
- **RetroAchievements** (Questarr-mgmt#78): the achievement sync has a second provider. Save a RetroAchievements username and Web API key in **Settings → Connections**; retro games are matched by title and console.
- **Setup wizard**: a step-by-step wizard (`/setup-wizard`) asks which platforms you manage games for, whether Questarr should search and download, and whether you want notifications, then shows only the settings that apply: IGDB, platforms, indexers, download clients, automatic search, import, Steam, RetroAchievements, NexusMods, Apprise, quests and error reports. A new install opens it right after the account is created. Installs that predate it see a dismissible prompt once, and the wizard then skips what is already configured (a switch turns that off). It can be run again from **Settings → General → Setup wizard**. State is kept by `GET`/`PUT /api/system/setup-wizard` (Questarr-mgmt#124).
- **Setup wizard, Xbox and PlayStation steps and a prompt for new steps**: the wizard now has an Xbox (OpenXBL key) and a PlayStation (NPSSO token) step. It remembers the wizard revision you last finished or dismissed, so when a later release adds steps, the prompt comes back once, naming them ("New in Questarr: …"). Finishing or dismissing it again clears it. `GET /api/system/setup-wizard` also returns `seenRevision` and `currentRevision` (Questarr-mgmt#124).
- **Weekly and monthly backlog quests**: each week and month Questarr picks a few quests from your owned and playing games (Weekend Sprint, Backlog Cleanup, Backlog Slayer, Retro Explorer, Monthly Finisher). Progress follows status changes and play sessions, finished and missed quests are kept as history, medals are earned along the way, and the month's backlog progress is shown on **Stats** and **Playing**. Turn them off in **Settings → General → Backlog quests**. See [Backlog roulette](BACKLOG_ROULETTE.md#backlog-quests) (#1416).
- **ZimaOS store**: Questarr can be installed on ZimaOS from its own third-party store, and the home-server guide and the release checklist now cover it. The CasaOS AppFile is kept as the legacy option. See [Home server apps](HOME_SERVER_APPS.md#zimaos) (#1408).
- **Steam achievements sync**: turn it on in **Settings → Connections** to keep the achievement progress of your owned and playing Steam games up to date (every 12 hours, or with **Sync now**). Library cards show the unlocked percentage, the **Stats** page gets an achievements summary (rate, games tracked, rarest unlock), and a notification tells you when new achievements were unlocked. The first sync only records your current progress, so nothing floods you at the start. The Steam profile's Game details must be public (#1419). A game's details now list its achievements, filterable by All, Unlocked and Locked, and say what is missing (Steam key, Steam ID, linked Steam app, or a private profile) instead of hiding the section (#1427).
- **Link-only mode for TorBox**: TorBox downloaders no longer copy files to your server by default. Finished downloads stay on TorBox and the **Downloads** page shows **Copy link** and **Download** buttons that request a fresh link on demand (a zip when the torrent holds several files); nothing is imported. Link-only is the default for every TorBox downloader that has no explicit choice; switch **Fetch files to this server** on to copy files to a staging folder and import them. See [TorBox](TORBOX.md) (#1418, #1426).
- **Backlog roulette, weighted draws**: choose what to **Favour** (Pure chance, Oldest first, Quick wins, Highest rated), a **Mood** (Relaxing, Short and sweet, Co-op), a genre, a platform and **Only installed games**; **Not now** snoozes a game for a while and **Bring them back** clears the snoozes. See [Backlog roulette](BACKLOG_ROULETTE.md) (#1417).
- **TorBox downloader**: **Downloaders → Add Downloader** has a new **TorBox** type. Like Real-Debrid, TorBox fetches the torrent on its servers. By default it works in link-only mode (the finished files stay on TorBox); turn on **Fetch files to this server** and Questarr copies them to a local staging folder and imports them. Paste an API key (stored encrypted on the server); the **Staging Path** is needed only when fetching files. Torrents other than the ones Questarr added are left alone, and a failed copy is retried with a growing delay. Not tested against a real account yet (Questarr-mgmt#44, #1414). See [TorBox](TORBOX.md).
- **Recommended for You**: **Discover** has a new **Recommended for You** row built from your own library: your genres, themes, developers and game modes, weighted by your ratings and by what you play and finish. Each game says why it is suggested ("Because you rated Hades 9/10", "More from…"), games already in your library, wishlist or hidden are never suggested, and the row only appears once your library says something about your taste. It is computed per user and cached (Questarr-mgmt#74, #1413).
- **Direct-download RSS feeds**: a feed can be marked **Items carry file-hoster download links (send them to Real-Debrid)**. Each item then keeps the hoster links found in its content (blog pages and hosts Real-Debrid cannot unrestrict are dropped), and an item matched to a library game gets a button that opens **Add download links** with those links filled in. See [RSS feeds](RSS.md#direct-download-feeds) (Questarr-mgmt#109, #1412).
- **Direct-download links through Real-Debrid**: with a Real-Debrid downloader set up, the **Download** menu of a game has **Add download links**. Paste the file-hoster links (one per line, or a whole forum post or BBCode: Questarr picks out the links) or attach a DLC, CCF or RSDF container, and Real-Debrid fetches them. Questarr then imports the files like any other download. Up to 500 links per job. See [Real-Debrid](REAL-DEBRID.md#direct-download-links) (#1411).
- **Setup diagnostics**: a new **Diagnostics** page (under System) checks the library root, root folders and path mappings, every indexer and download client, and the tools (7-Zip, unrar, ClamAV, Apprise), and explains how to fix each problem. It changes nothing. **Copy report** gives a report with domain names, keys and personal paths redacted (only the user part of home paths); review it before pasting it into an issue, because a bare hostname such as `seedbox` inside a URL and configured paths such as a library root are not masked (#1405).
- **Persistent progress for manual imports**: a manual import now shows its progress (starting, security scan, extraction, transfer) in the review dialog and keeps it if you close the dialog or reload. Reopening the review shows the operation in progress or its result instead of starting a second one (#1404).
- **Real-Debrid downloader**: **Downloaders → Add Downloader** has a new **Real-Debrid** type for premium accounts. Real-Debrid fetches the torrent on its servers, then Questarr copies the finished files to a local staging folder and runs the normal import on them. Connect with the device-code flow (**Connect Real-Debrid**, tokens stored encrypted on the server) or paste a private API token; expired tokens refresh by themselves. Pause and resume are not available (#1395). See [Real-Debrid](REAL-DEBRID.md).
- **Backlog burn-down**: the **Statistics** page has a **Backlog burn-down** section for the games you own but have not finished (**Owned** or **Playing**). It shows the games left, the time left from the IGDB Time to Beat minus what you played, your pace over the last 28 days and the date the backlog would be cleared, with a chart per week or month of the backlog size and the games completed. Questarr now records each status change of a game to draw it, with a starting point for the games you already had (#1397). See [Play time](PLAY_TIME.md#backlog-burn-down).
- **Play time statistics range and export**: the play time statistics gain a **Range** selector (all time, last 7, 30 or 90 days, last 12 months or custom days), a heatmap of play per day, the split by weekday and time of day, session length statistics (average, median and length bands) and **Export CSV / JSON** of the sessions of the selected range (#1396). See [Play time](PLAY_TIME.md#range-and-export).
- **Import Steam play time from before tracking**: **Settings → Connections → Steam play time → Preview import** lists, per game, what Steam holds minus what Questarr already recorded, and **Import** records the games you leave ticked as one estimated session each (shown as "Steam · before tracking"). It never runs by itself and imports a game only once (#1398).
- **Helm chart on GHCR**: the Helm chart is now published as an OCI chart, so you can install it with `helm install questarr oci://ghcr.io/doezer/charts/questarr --namespace questarr --create-namespace` instead of from a clone (chart version 0.1.4). The chart is also listed on [Artifact Hub](https://artifacthub.io/packages/search?repo=questarr), and the README has its badge. A version that is already published is never overwritten (#1389).
- **Start the container as a non-root user**: the Docker image now starts when the platform runs it as a fixed non-root user, such as TrueNAS Apps, Kubernetes `runAsUser` or `docker run --user`. `PUID` and `PGID` are ignored in that case, and the entrypoint only checks that `/app/data` (and an existing database file) is writable by that user, with a clear error if it is not (Questarr-mgmt#104).
- **Support diagnostics**: **Send Logs** and the automatic error reports now attach a short, secret-free description of your instance (runtime, database engine, the shape of your indexer and download client settings, a few behaviour switches and a digest of recent errors). It never contains a host name, address, credential, URL path or query string, and logs that embed secrets are redacted more thoroughly (#1354). Shared logs also hide user names and keep only the kind of each IP address (local, private or public), error entries keep their message and stack, and reports are triaged and de-duplicated before they reach the issue tracker (#1442, #1447).
- **Updates and DLC in subfolders**: **Settings → Import** has a new **Updates and DLC in subfolders** switch. When on, a release recognized as an update or DLC is imported into `update/` or `dlc/` inside the game's folder (`<platform>/<Title>/update/`, the layout RomM reads) instead of next to the base game; a single file keeps its name, a second update joins the existing folder without overwriting a file, and the game's own entry in the library does not move. A pack that also contains the base game ("Base Game + Update") stays where it is, and extras and packs are unchanged. Off by default, so imports behave as before; games already imported are not moved (Questarr-mgmt#120).
- **Background library sync in the Playnite extension**: **Sync library to Questarr** now runs the whole pass in a background runspace instead of on the menu thread, so Playnite never freezes and Windows no longer flags it "not responding" mid-sync. One command does everything: flush queued play sessions, reconcile which games Questarr knows, import the missing ones as owned, send play statuses, and send GOG/Epic play-time totals. Start and completion are posted as Playnite notifications, a lock file keeps the menu command and the automatic library-update sync from overlapping (a second request while one runs is skipped and logged; the guard holds for runs up to 15 minutes, after which an abandoned lock is treated as debris), and titles IGDB cannot match are cached in `import-skip.json` so later syncs skip the IGDB lookup for the same title (a changed title is looked up again) and expire after a week. Also fixed along the way, all on Windows PowerShell 5.1: atomic file writes (a `$null` backup path to `File.Replace` is silently converted to an empty string and throws; `[NullString]::Value` is used), notification construction that survives line continuation, UTF-8 JSON bodies written as raw bytes instead of ISO-8859-1, API-key-safe redirect handling (same-host only, never an https-to-http downgrade), and error reporting that unwraps the real `WebException` and shows the status code and response body instead of a generic "could not reach the server" (#1450).
- **Fix misplaced RomM folders**: **Settings → Import → RomM → Fix misplaced platform folders** lists games stored in a RomM platform folder that none of their platforms belongs to (for example a Switch 2 game left in `win`) and moves them to the right folder after confirmation, updating the game and its files and asking RomM to rescan. An existing destination is never overwritten (Doezer/Questarr#1393).
- **Folder for single-file releases**: **Settings → Import** has a new **Folder for single-file releases** switch. When on, a release that is one file is imported into its own folder named like the game, inside the platform folder, as multi-file releases already are. On by default, including for existing installs; switch it off to keep a single file directly in the platform folder (Doezer/Questarr#1375).
- **Replace the previous version after an upgrade**: **Settings → Import** has a new **Previous version after an upgrade** choice. With **Move it to .questarr-replaced** or **Delete it**, a new full release of a game that already has files in your library takes their place: the old version is kept until the new one is imported, then archived under `.questarr-replaced` in the library root or deleted, and it is put back if the import fails. When both versions use the same folder the import no longer waits for a manual review. The replacement is recorded in **Activity → History** and notified. Off by default (**Keep it**), which leaves imports exactly as before; DLC, updates and extras never replace anything.
- **Update patch with an auto-downloaded release**: **Settings → Search & Downloads → Auto-download rules** has a new **Include updates automatically** switch. When auto-download takes a release for a wanted game, it also takes the newest update patch that names that release's version as its starting point. The game is not marked as downloaded by the patch alone: its status stays as it was while the main release is still downloading, and the patch is only imported once the main release is. Off by default (Questarr-mgmt#40, #1406).
- **Extras and update-only patches**: the download dialog (**Download with Updates & Extras?**) lists the smaller extras found for the game (soundtrack, artbook and similar, up to a size set in **Auto-download rules → Suggest extras up to (% of the game's size)**, 25% by default) so you can tick the ones you want with the main game. A new **Prefer update-only releases** switch makes the automatic upgrade take a patch that starts from the installed version over a full release of the same new version, which is a much smaller download. Off by default (Questarr-mgmt#40, #1403).
- **Automatic upgrades of owned games**: the **Updates for Owned Games** setting (and the per-game **Updates** field) has a new **Download automatically** choice. With it, the scheduled search downloads a release whose name proves a newer version than the installed one: a full release with a higher version, or an update patch that says it starts from the installed version. Anything it cannot prove (no readable version, a different numbering scheme, a patch from another base, an unknown installed version) is left alone and flagged as before. The game stays owned while the new version downloads, each automatic upgrade is listed in **Activity → History** as **Upgrade** with the reason, and an "Upgrade Started" notification is sent. Opt-in: the default stays **Notify me**. It needs a scoring profile (Questarr-mgmt#97).
- **Replace owned releases with better-scored ones**: for owned games set to **Download automatically**, **Settings → Search & Downloads → Download Rules → Replace owned releases with better-scored ones** also swaps the release you downloaded for a better-scored release of the same version, until the installed release reaches the **Stop at score** cutoff. A release must score at least **Minimum score gain** points more (10 by default) to be taken. The installed release is the last full release Questarr downloaded for the game, scored in the same search as the others: when it is no longer listed by your indexers, or carries another version than the installed one, nothing is swapped. Off by default (Questarr-mgmt#97).
- **Auto-download the best-scored release**: with **Settings → Search & Downloads → Download Rules → Auto-download the best-scored release** switched on, auto-download no longer stops when several releases remain for a wanted game: it takes the one your scoring profile ranks first, skipping a release that already failed for that game. Off by default, so the "Multiple Results Found" notification is unchanged until you opt in; it needs an active scoring profile and auto-download.
- **Finish-by goal**: pick a target day for a game in its **Playtime** section and Questarr compares it with the IGDB Time to Beat and your pace of the last 14 days (**On track**, **Behind**, **Overdue** or **Done**, with the time left and the time needed per day). The **Statistics** page lists every unfinished game with a goal, soonest first. See [Play time](PLAY_TIME.md#finish-by-goals) (#1351).
- **Installed version detection**: a scan and an import now read the installed version of a game from `version.txt`, a GOG `goggame-*.info`, a Steam `appmanifest_*.acf` or an `.nfo` file, and the game page shows where the version comes from. A version you typed yourself is kept until a strictly newer download replaces it (#1342).
- **Admin API keys on more integration routes**: an `admin`-scope API key can now call the integration ping and library read routes (#1357).
- **Edit, merge and split play sessions**: manual and timer sessions can now be corrected from a game's Playtime section (new start and end, two or more sessions merged into one, one session cut in two), with `PATCH /api/games/:id/play-sessions/:sessionId`, `POST …/play-sessions/merge` and `POST …/:sessionId/split`. Imported and estimated sessions stay delete-only (Questarr-mgmt#94). See [Play time](PLAY_TIME.md#edit-merge-and-split).
- **Outbound webhooks**: **Settings → Notifications → Outbound Webhooks** (and `/api/webhooks`, also reachable with an `admin`-scope API key) sends signed JSON events to your own automation when a download completes or fails, an import fails, or a game is released or delayed. Requests carry an HMAC-SHA256 signature of the timestamp and body, failed deliveries are retried up to three times, a **Send test** button sends a sample event, and the last 50 attempts of each webhook are listed under **Recent deliveries**. See [Webhooks](WEBHOOKS.md) (Questarr-mgmt#81).
- **Game tags**: put your own labels on games. Manage them in **Settings → General → Tags**, add or remove them from a game's page (typing a new name creates the tag) and filter the library by tag from the **Filters** panel. Tags are private to your account (Questarr-mgmt#75, #1323). The Backlog roulette can also draw from a single tag.
- **Play status sync**: the new `POST /api/integration/play-status` route lets Playnite push the completion status of games from any library it reads (Steam, GOG, Epic). Statuses are mapped to Questarr's, a playing, shelved or completed status you set yourself is never overwritten (a status written by an earlier sync can be replaced), wanted games are only promoted on request, and the platform is recorded on the game. The Playnite extension (1.2.0) sends it with **Sync play status to Questarr**, or after each library update when switched on (off by default; Questarr-mgmt#86).
- **GOG library and play time**: the Playnite extension (1.3.0) can add the games of your GOG library to Questarr as owned (**Import GOG library into Questarr**; a title IGDB cannot match to the same game is skipped, never added wrongly) and send the play time Playnite already holds for them (**Import GOG play time into Questarr**). The play time becomes one estimated session per game, minus what Questarr already recorded, so running it again adds nothing. New routes `POST /api/integration/library/import` and `POST /api/integration/play-time-totals` (Questarr-mgmt#87).
- **Owned Steam library import**: from **Settings → Connections**, preview your public Steam library and import the games you select (all untracked games are selected by default, thousands at a time) as **Owned**. The import runs on the server with saved progress, survives restarts and can be retried for the games that failed. Existing games keep their status, ratings and files. See [Steam library import](STEAM_LIBRARY.md) (#1273).
- **Personal screenshots**: upload your own JPEG, PNG or WebP images (up to 8 MB) to a saved game from **Media → Your screenshots**, next to the trailers and IGDB artwork. Existing journal images appear there too. See [Personal screenshots](PERSONAL_SCREENSHOTS.md) (#1296, requested in #1287).
- **Game modes**: IGDB game modes (single player, multiplayer, co-op...) are stored, shown on the game details and available as a **Game mode** rule for smart collections (#1295).
- **Import into library**: a game found in an external root folder can be copied, moved or hardlinked into your library root with the configured naming pattern from **Library → Library Import**. Questarr then points the game at its new files (#1310, Questarr-mgmt#49). See [Library import](LIBRARY_IMPORT.md#discover-games-already-on-disk).
- **Automatic root folder rescan**: a new **Auto rescan** setting in **Library Import** rescans your root folders every hour, 6 hours, 12 hours, day or week (off by default). A rescan only looks up new or unresolved folders on IGDB. It is listed as **Library rescan** under **System Tasks** (#1308).
- **Search fallback**: when the full game title finds nothing, the search retries with simpler titles (without a possessive publisher prefix, edition words, punctuation or subtitle) and tells you which one it used. Sequels are still refused. Releases whose protocol none of your download clients supports (Usenet with only torrent clients, or the opposite) are flagged and cannot be downloaded (#1312).
- **Persistent classification cache**: release verdicts are now kept in the database as well as in memory (7 days, 20,000 rows, pruned hourly), for every classification mode and for the historical Jev check, so a restart or a Docker update no longer repeats paid cloud calls. A new model, provider endpoint or model, mode, confidence bar or pipeline version never reuses an older verdict, a failing layer's answer is never stored, and **Settings → Release Scoring → Release classification → Clear classification cache** empties it (Questarr-mgmt#59, #1311).
- **Indexer protection**: searches no longer hammer indexers shared with Sonarr, Radarr or Prowlarr. A search the browser abandoned stops its indexer requests, identical simultaneous searches share one request, and each indexer serves 2 searches at once per line (`SEARCH_MAX_CONCURRENT_PER_INDEXER`); interactive searches and auto-search have separate lines, so an indexer can receive up to 2 of each at the same time. `SEARCH_INDEXER_TIMEOUT_MS` sets the timeout of one indexer request, and each indexer can carry its own **Request timeout** (1 to 300 seconds) in its settings. An indexer that answers 429 is left alone for its `Retry-After`, or for a growing delay (30 s, 1 min, 2 min... up to 15 min) when it gives none, and its search errors say so instead of querying it again. See [Indexers](INDEXERS.md#protect-shared-indexers) (#1315, #1337, Questarr-mgmt#61).
- **Update policy for owned games**: **Settings → Search & Downloads** gets an **Updates for Owned Games** default (**Notify me**, **Off** or **Download automatically**) and each game's details an **Updates** field that can follow it or override it. With **Off**, auto-search no longer looks for newer versions or repacks of that game and clears the update badge it showed (Questarr-mgmt#53, #1339).
- **Needs Review log**: a folder that stays in Needs Review is explained in the server log (query sent to IGDB, candidates returned, best score against the 0.85 threshold) (#1340).
- **Epic library and play time**: the Playnite extension (1.4.0) gets **Import Epic library into Questarr** and **Import Epic play time into Questarr**, the same two commands as for GOG, reading the library through Playnite's own Epic plugin (no Epic API, no scraping). Games are recorded with source `epic`. No server change (Questarr-mgmt#88).
- **Play status source and Playnite sync state**: a game whose status was written by a Playnite sync says so on its page ("Synced from Steam/GOG/Epic") with a **Keep mine** button that hands the status back to you (a playing, shelved or completed status you own is never overwritten by a sync), and the settings page lists when Playnite last sent statuses, a library import and play time, what each request did and the last failure. New route `GET /api/playnite/sync` (Questarr-mgmt#89).
- **Backup and restore**: the new **Backups** page (under Activity) saves the database, `config.yaml` and optionally the journal screenshots to a checksummed `.zip` in `data/backups`, on SQLite and on Postgres. A scheduled backup runs every 7 days (kept 28 days; both settable), a manual one on demand; backups can be downloaded and restored from a saved backup or an uploaded file. A restore checks the archive, refuses a backup from a newer Questarr or the other database engine, saves a "Before restore" copy and applies at the next start. See [Backups](BACKUPS.md) (Questarr-mgmt#5).
- **Play time**: start and stop a timer on a playing game or add a session by hand; sessions appear in the game's Playtime section and journal, and the Statistics page shows hours per week and month, most played games, genres, platforms and streaks. Days follow your time zone with daylight saving time applied per session (#1318, #1320, Questarr-mgmt#71, Questarr-mgmt#84). See [Play time](PLAY_TIME.md).
- **Playnite play time**: the Playnite extension (1.1.0) can send each finished session to the new `POST /api/integration/play-sessions` route. The end is the moment the game closed and the start is derived from the duration Playnite reports, so a session near midnight can land on the neighbouring day. Off by default; sessions that fail for a retryable reason (server unreachable, rate limit, server error) wait in a bounded local queue of 200 entries, and rejected ones are dropped (Questarr-mgmt#83).
- **Steam play time**: **Settings → Connections → Steam play time** records the time you play on Steam. Each sync (every 6 hours or **Sync now**) adds the growth of a game's Steam total as one estimated session, labelled "Steam · estimated". The first sync only notes your current totals, minutes already recorded by hand, with the timer or from Playnite are subtracted, and estimated sessions stay out of the longest session and the streaks. Off by default (#1325, Questarr-mgmt#82). See [Play time](PLAY_TIME.md#steam-play-time).
- **Steam Web API key in Settings**: the key for the library import, the play-time sync and the achievements can now be saved in **Settings → Connections** instead of only through `STEAM_API_KEY`. It is stored encrypted, never shown again, and overrides the environment variable until you remove it.
- **Needs Review covers and folder tags**: each Needs Review candidate shows its IGDB cover and release year, and the scan asks IGDB for ten candidates per folder. A year in the folder name (`Celeste (2018)`) now only breaks ties, and `{igdb-1234}` or `{steam-620}` in a folder name selects the game exactly. See [Library import](LIBRARY_IMPORT.md) (#1317).

### Changed

- **Explicit platform folder in naming patterns**: the **Naming Pattern** is now the full path under the library root and nothing is added for you. The default is `{Platform}/{Title} ({Region})`, `/` is allowed (up to 4 levels, each part sanitized), and a pattern without `{Platform}/` puts games directly under the root. Existing installs keep their paths: saved patterns get `{Platform}/` in front automatically (#1502, #1517). See [Library import](LIBRARY_IMPORT.md#naming-pattern).
- **Extracted files are scanned**: after an archive import, ClamAV also scans the extracted folder, since it cannot look inside split RAR volumes. A detection quarantines the folder and raises a Security Alert; an incomplete scan completes the import with a warning notification (#1473, #1510).
- **Help for fresh installs**: the login page links to the password reset steps, the message shown after too many sign-in attempts points to them too, and searching without IGDB credentials logs one warning a minute instead of one per request (Questarr-mgmt#126).
- **Collapsible backlog quests panel**: the Backlog quests card on **Stats** and **Playing** can be collapsed to a single line (done count and backlog progress) and is more compact; the choice is remembered per page (#1498).
- **Bigger touch targets on phones**: the Downloads page controls, the header notification bell and the setup prompt now have 40 px touch targets on phones (#1463).
- **Settings reorganized**: each section now has its own page under `/settings` (for example `/settings/connections`), listed in a sidebar: **General**, **Search & Downloads**, **Release Scoring**, **Notifications**, **Connections**, **Import**, **Security** and **System**. Release scoring and the release classification cards moved to their own **Release Scoring** page, and the IGDB card comes first under **Connections** (previously **Integrations**). Links to the classification review from older notifications still open the right card. Each Settings card now shows unsaved changes and saves on its own, muted text and primary buttons meet WCAG AA contrast, and the page width is capped. The Steam, Playnite and achievement cards share one layout, and the achievement syncs sit in tabs under **Connections** (#1378, #1380, #1381, #1382, #1390, #1501).

### Fixed

- **Send Logs**: sending the same support report again, when it contains no errors, is now detected as a duplicate instead of creating a second issue (#1513).
- **Newznab results no longer share one limit across indexers**: with several Newznab indexers the 50-result limit and the offset were applied again to the merged list, so a busy indexer could push older releases from the others out of the results and the Search page's infinite scroll could skip results. Each indexer now keeps its own results and the page advances by the page size (#1504, closes #1461).
- **SABnzbd jobs no longer count as complete while still in the queue**: a job at 100% that was still unpacking or post-processing went to Pending Manual Imports with "no remote path". Queue progress now stays below 100% until SABnzbd moves the job to history, and the `Verifying`, `Checking` and `QuickCheck` statuses show as repairing, `Moving` and `Running` as unpacking (#1503, closes #1458).
- **SABnzbd auto-delete after import**: deleting a finished job that already left the queue removes its history entry when you keep the files, and a completed job whose files stay on disk is no longer reported as removed, so the auto-delete warning is shown (#1462, closes #1460, @pacwestnobody).
- **Prowlarr and xREL outages no longer show as server errors**: a wrong Prowlarr API key now answers with a clear 400 message, an unreachable Prowlarr or a reply that is not a list of indexers with a 502, and the Prowlarr URL check says why a URL was refused. When xREL is down the crack status endpoint returns an empty status and flags the outage, so the game page does not show it as "no crack" and checks again sooner (Questarr-mgmt#125, #1506).
- **qBittorrent 5.x pause and resume**: qBittorrent 5.0 renamed its pause and resume endpoints to stop and start, so pausing or resuming a download failed with a 404. Questarr now tries the 5.x endpoint first, falls back to the older one, and remembers which one your server uses (#1485, thanks to @tvstreamberry).
- **SABnzbd pause and resume per download**: pausing one download in SABnzbd paused the whole queue. Pause and resume now apply to the selected download only (#1489, closes #1484, thanks to @radouane-tamouss).
- **Steam sync button after login or setup**: the **Sync Steam** button was hidden after logging in or finishing setup until the page was refreshed, because the login and setup responses left out the linked Steam account (#1500).
- **Scrolling on Diagnostics and System pages**: Diagnostics, System tasks, Backups, History and Blocklist pages scroll again when their content is taller than the screen (#1499).
- **PCGamingWiki link on the game page**: the game page no longer calls the PCGamingWiki Cargo API (it could return errors that were cached as results), and the `GET /api/external/pcgamingwiki` endpoint is removed; the PCGamingWiki link now always points to the PCGamingWiki redirect (by Steam App ID) or a title search (#1482, refs #1481).
- **Docker entrypoint on Alpine/BusyBox**: the recursive ownership check on the data volume used `find` options BusyBox does not support, so it always failed; it now works with numeric ids. Found by the new Docker image smoke test in CI (#1480).
- **Release dates across time zones**: release dates from IGDB are now formatted in UTC, so a game no longer shows (or lands on the calendar at) the day before its release date for users west of UTC (#1470, thanks to @mrbolton93).
- **Import into an existing game folder**: a confirmed import now merges into the game's existing folder instead of deleting it first, so files already there are kept (#1455, closes #1453).
- **IGDB platform discovery with punctuation**: platform names containing punctuation no longer break platform discovery, and the input is sanitized before it reaches IGDB (#1454, thanks to @mrbolton93).
- **Import into the right platform folder**: an import no longer ignores the game's target platform when choosing the platform folder, so a game goes into the folder of the platform it was added for (#1457).
- **SABnzbd single-file jobs**: a SABnzbd job that is a single file is now imported from the correct source path instead of a wrong one (#1456).
- **Release matching on titles with accents and short words**: the fallback that matches a release to a game now compares whole words, ignores accents and apostrophe forms, and matches glued release names on whole release words with a guard against sequels, so a short title no longer matches a longer one by accident (#1449, supersedes #1349, thanks to @egamer24).
- **Wrong update ticked in the bundle dialog**: updates ticked in the download dialog are now tracked by release instead of list position, so fresh search results arriving while the dialog is open can no longer shift a tick onto a different (even blacklisted) update (Questarr-mgmt#70, #1433).
- **Version detection in release names**: the version extraction used by automatic upgrades recognises more repackers and no longer trusts names that cannot be read reliably, so such releases are left alone instead of being taken as an upgrade (Questarr-mgmt#97, #1409).
- **Torznab results with an NZB link**: a Torznab result whose link is an `.nzb` file is treated as a usenet download and sent to your usenet client, instead of failing as a torrent (#1233, #1401).
- **Remakes scored as spinoffs**: a remake release is no longer scored as a spinoff of another game when IGDB knows no separate remake of that title (#1365, #1407).
- **RomM folder for Switch 2**: a Switch 2 game imported into RomM goes to the `switch-2` folder, and a platform outside RomM's list no longer gets a wrong folder (#1393, #1402).
- **Ambiguous releases and auto-download**: an accepted release whose title match is ambiguous (an unconfirmed group suffix) now counts for the **has results** badge and the **Game Available** notification, and no longer blocks the auto-download of a lone clear match; auto-download stays limited to clear matches and keeps paging when only ambiguous releases are found. Standalone region words (EUR, USA, JPN, PAL, NTSC) are treated as release metadata (#1391, #1394).
- **Release scores after a profile change**: search results no longer keep the scores computed with the previous release profile after you save the release profile or a custom format (#1376).
- **Manual import retries**: confirming a manual import again no longer transfers the files twice or sends a finished download back to manual review, and a second confirmation while the first is still running is refused with a clear message (#1275, #1359).
- **Switch 2, Nintendo 64 and remake releases**: Switch 2 is now a platform of its own, `Nintendo 64`/`N64` markers are read as a platform, and a remake is kept distinct from the original game, so these releases are no longer scored as title spinoffs of another game (#1345, #1356).
- **xREL checks**: a malformed xREL response is treated as unavailable, never as an empty result (#1305). A release missing from a full, truncated xREL list is reported as unknown instead of not found (#1309). xREL results are kept across long auto-search intervals and large wanted lists (#1307). The trust badge says that p2p releases cannot be checked for nukes (#1306).
- **Large archive imports**: archive listings are streamed, so valid archives with a long file list no longer fail on a size limit (#1300, thanks @JEFF7712).
- **Path checks**: the sensitive-path guard also rejects Windows system paths, the `ADMIN$` share and the macOS `/private/etc` alias, and SeerrNG assets are validated against your real library roots (#1304).
- **Needs Review manual search**: the results of **Not listed? Search IGDB by name** are ordered by how well the title matches what you typed. A bracketed year or an id tag is ignored when scoring, and a trailing word such as "-Men" is no longer taken for a release group (#1335).
- **Play time refresh**: open pages update after a scheduled Steam sync or a Playnite push, without a reload. The Statistics, the Steam sync status and the game's sessions refresh, including after the browser reconnects (#1336).
- **Linked finished downloads**: linking an already finished download (**Downloads → Scan unlinked**, or a single claim) now starts the import when post-processing is on, instead of leaving it completed with nothing in the library folder (#1324).
- **Screen reader labels on game cards**: the rating and release date controls on game cards now name the game they belong to, for example "My rating for Hades: 6.5/10" (#1331).
- **Apprise destinations**: the Apprise API URL and each notification URL are checked before they are saved and again before each send. Local network addresses still work; cloud metadata and other blocked addresses are refused with an "Invalid or unsafe" error, and an unsafe notification URL already saved is skipped with a warning (#1314).

### Vulnerabilities Addressed

Inventory from `scripts/cve-report.mjs` / `scripts/cwe-report.mjs` against OSV.dev (`v1.6.0` → `main`). The other 154 bumped packages matched no patched advisory.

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

- **Apprise destinations (CWE-918, server-side request forgery; no CVE assigned)**: the Apprise API URL and the notification URLs are validated before they are saved and before each send, so a crafted URL can no longer make Questarr call cloud metadata or other blocked addresses (#1314).

### Dependencies

- Dependency updates: #1297, #1298, #1299, #1313, #1319, #1321, #1328, #1329, #1330, #1327, #1332, #1333, #1334, #1465, #1467, #1468, #1472, #1475, #1514, #1522.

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
