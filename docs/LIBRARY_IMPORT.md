# Library Import

Questarr can import completed downloads into your library and discover games
already on disk. Configure download imports in **Settings → Import**; its four
sub-tabs form a two-by-two grid on phones. Manage existing directories in
**Library → Library Import**.

## Configure download imports

Enable **Post-Processing**, choose a **Library Root**, and save your changes.
Questarr must be able to read the download source and write to the library root.
In Docker, mount both locations and use their paths inside the container.

| Setting                           | Behavior                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transfer Mode                     | Move removes the source as files transfer; Copy leaves it intact. Hardlink preserves the source for seeding and falls back to copying when unsupported. Switch on **Hardlink only** to fail the import instead of copying (links made by the attempt are removed, the source stays).                                                                                             |
| Auto-Unpack Archives              | Extract ZIP, RAR, and 7z downloads for import. Password-protected archives require manual input.                                                                                                                                                                                                                                                                                 |
| Overwrite Existing Files          | Allow replacement of existing destination files. Keep disabled to protect existing files.                                                                                                                                                                                                                                                                                        |
| Previous version after an upgrade | What happens to a game's files already in the library when a new full release of it is imported: kept (default), moved to `.questarr-replaced` in the library root, or deleted. The old version is only touched after a successful import.                                                                                                                                       |
| Folder for single-file releases   | Put a release that is a single file in its own folder named like the game, next to where the pattern places it, so every game has a folder. On by default; switch it off to keep the file directly in the folder the pattern names.                                                                                                                                              |
| Updates and DLC in subfolders     | Put a release recognized as an update or DLC in `update/` or `dlc/` inside the game's folder, the layout RomM reads. A pack that also contains the base game stays in the game folder, and games already imported are not moved. A second update joins the existing folder without replacing a file, except with auto-unpack on, where it waits for your review. Off by default. |
| Auto-delete source after import   | After a successful copy or move import, remove the download from the client and delete source files.                                                                                                                                                                                                                                                                             |
| Sort add-on files into subfolders | Organize detected DLC, updates, and extras in `dlc/`, `update/`, and `extra/` for directory imports.                                                                                                                                                                                                                                                                             |
| Naming Pattern                    | Sets the path of the game folder, or the file of a single-file release, under the library root (include `{Platform}/` for a platform folder). See [Naming pattern](#naming-pattern).                                                                                                                                                                                             |
| Platform Filter                   | Use **Settings → General → Platforms** to limit eligible platforms; an empty list allows all platforms.                                                                                                                                                                                                                                                                          |

### Naming pattern

The **Naming Pattern** is the path of each imported game under the Library
Root: `<Library Root>/<pattern>`. Folders are separated with `/`, and the last
part names the game. Directory releases get a folder with that name.
Single-file releases get a file with that name plus the original extension.
Nothing is added implicitly: a platform folder only exists when the pattern
contains `{Platform}/`, as the default does (`{Platform}/{Title} ({Region})`
gives `<Library Root>/PC/Example Game`).

See [Platform Naming and Rename Patterns](PLATFORM_NAMING.md) for the complete
platform key and folder list, all rename-pattern tokens, and examples.

| Token          | Value                                                        |
| -------------- | ------------------------------------------------------------ |
| `{Title}`      | Game title                                                   |
| `{TitleThe}`   | Title with a leading "The" moved to the end (`Witcher, The`) |
| `{Year}`       | Release year                                                 |
| `{Platform}`   | Platform name, as used for the platform folder               |
| `{Version}`    | Version parsed from the release name                         |
| `{Group}`      | Release group parsed from the release name                   |
| `{Source}`     | Store or DRM parsed from the release name (GOG, Steam, ...)  |
| `{IgdbId}`     | IGDB ID of the game                                          |
| `{SteamAppId}` | Steam App ID of the game                                     |
| `{Region}`     | Reserved. Always empty for now.                              |

Token names are case-insensitive. For example, `{Title} ({Year}) [{Group}]`
renders `The Example Quest (2021) [GROUP]`.

Questarr cleans up the rendered name before using it:

- Empty tokens are dropped together with brackets that only held empty tokens
  and orphan separators. `{Title} ({Year})` renders `Doom` when the year is
  unknown.
- Characters that file systems refuse (`< > : " / \ | ? *` and control
  characters) become `_`.
- Names matching Windows reserved device names, such as `CON` or `LPT1`, get a
  `_` prefix.
- Names are capped at 200 bytes (UTF-8) and trailing dots and spaces are removed.
- If nothing usable remains, Questarr falls back to the sanitized game title.

The default pattern is `{Platform}/{Title} ({Region})`. Because `{Region}` is
always empty, the last part renders as the plain title. Installs that used the
old implicit platform folder were migrated by prefixing `{Platform}/` to their
pattern, so their imports land in the same folders as before. A pattern can
have up to 4 parts in total, the game name included, and up to 256 characters.

In **Settings → Import**, the pattern editor offers:

- **Token chips** that insert a token at the cursor.
- **Presets**: `{Platform}/{Title} ({Region})`, `{Platform}/{Title}`,
  `{Platform}/{Title} ({Year})`, `{Platform}/{Title} ({Year}) [{Group}]`,
  `{Platform}/{TitleThe}`, and the flat `{Title} ({Year})` without a platform
  folder.
- **Inline validation**. Unknown tokens, backslashes, `..`, empty, leading,
  trailing or doubled slashes, control characters, more than 4 parts, empty
  patterns, and unbalanced braces show an error and disable **Save**.
- **Live preview** of a sample game, followed by the full destination paths for
  up to five games from your library and a sample release.

The pattern applies to new imports only. Questarr does not rename folders or
files that were already imported.

### Path mappings and security

If your downloader reports paths Questarr cannot access, open the **Path Mappings**
subtab. Map the downloader's remote path to the corresponding local path visible
to Questarr. For example, map `/downloads` to `/data/downloads` when those paths
refer to the same mounted files.

The **Security** subtab optionally enables VirusTotal hash checks and/or ClamAV
scanning before unpacking or transferring files. Configure each provider and use
its connection test. A detection quarantines the download and produces a Security
Alert instead of importing it. The extracted folder is scanned too, because ClamAV cannot look inside RAR volumes split across files. A detection moves the extracted folder to quarantine (if the target folder already held the detected file and the new files are clean, they are put back and the import goes to manual review). An incomplete scan completes the import with a warning notification. See [SECRETS.md](SECRETS.md) for archive limits and
credential handling.

## Retrom integration

[Retrom](https://github.com/JMBeresford/retrom) watches a library root with one folder
per platform. Questarr's default naming pattern (`{Platform}/{Title} ({Region})`) imports into
that layout; a pattern without `{Platform}/` puts games straight in the library root, which Retrom
does not read as platforms. Changing the pattern does not move games that are already imported.
Questarr's library stays where it is. Add that folder (the library root, or the platform folders
inside it) to Retrom as a content directory, mounting it into Retrom's container if Retrom runs in
Docker, then use the **Retrom** card in **Settings → Import**. If you already have a Retrom folder
you would rather keep, you can instead point Questarr's library root at it.

| Setting                             | What it does                                                                                                                                                                                                                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connect to Retrom                   | Enter the URL of Retrom's service port (5101 by default, not the web client). Retrom has no login, so only use this on a network you trust.                                                                                                                                                                  |
| Update Retrom after an import       | Starts Retrom's library update once an import finishes. A Retrom outage never fails or delays an import. **Update library now** starts the same update by hand.                                                                                                                                              |
| Mark games found in Retrom as owned | Every 6 hours, wishlist games that Retrom already has become owned, matched on IGDB id (games Retrom could not match to IGDB are skipped). Nothing is created, and owned, downloading, playing, shelved or completed games are left alone. **Mark Retrom games as owned** runs it on demand. Off by default. |

## GameVault integration

[GameVault](https://gamevau.lt) does not read a folder per game. It indexes a `/files` folder of
archives (or single-file installers) named `Title (v1.2) (2011).zip`. The **GameVault** card in
**Settings → Import** makes Questarr add each import to that folder:

1. After an import, Questarr takes the one archive or installer in the game's folder and
   hardlinks it (or copies it) into GameVault's files folder as `Title (vVersion) (Year).ext`.
   The version comes from the imported release name (it is left out when the release has none),
   the year is the game's release year, and a missing part is left out. Add-on imports
   (updates and DLC) are not added to GameVault.
2. It then calls `PUT /api/games/reindex` (administrators only, Basic authentication) so the game
   appears without waiting for GameVault's file watcher.

Questarr never overwrites a file that is already in GameVault. A game that cannot be added is
logged with the reason and the import is not affected: a game imported as loose files (keep
**Auto-unpack** off for the games you want in GameVault), a multi-part archive, or a folder with
several archives. Questarr has to be able to reach GameVault's files folder (a shared volume), and
the account must be an administrator without a password policy that blocks Basic authentication.

| Setting                          | What it does                                                                                                                                                                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add imports to GameVault         | Enter the GameVault URL, the administrator login and the files folder as Questarr sees it.                                                                                                                                                |
| Hardlink instead of copying      | Links the archive when both folders share a volume, otherwise copies. Off always copies. A link shares one file: if GameVault or another tool writes to it, Questarr's copy changes too. Choose copy when GameVault may modify its files. |
| Add to GameVault after an import | Runs the steps above after every import. **Reindex now** starts a reindex by hand.                                                                                                                                                        |

## Gaseous integration

[Gaseous](https://github.com/gaseous-project/gaseous-server) scans a library folder on
disk. Questarr's library stays where it is: add that folder to Gaseous as a library path (mounting
it into Gaseous's container if needed), then use the **Gaseous** card in **Settings → Import**. Gaseous has no API tokens and its library API
needs an administrator session, so Questarr stores the account's password (encrypted) and signs in
when it needs to. Use a dedicated administrator account without two-factor authentication.
Gaseous's upload endpoints only attach images and manuals to a game, so imports cannot be
uploaded to a Gaseous on another host: share the folder instead.

| Setting                              | What it does                                                                                                                                                                                                                                              |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect to Gaseous                   | Enter the Gaseous URL, the administrator login and, optionally, the id of the library to scan (empty scans every library).                                                                                                                                |
| Scan Gaseous after an import         | Starts a Gaseous library scan once an import finishes. A Gaseous outage never fails or delays an import. **Scan now** does the same by hand.                                                                                                              |
| Mark games found in Gaseous as owned | Every 6 hours, wishlist games that Gaseous already has ROMs for become owned, matched on IGDB id (games Gaseous matched to another metadata source are skipped). Same rules as Retrom. **Mark Gaseous games as owned** runs it on demand. Off by default. |

## LANCommander integration

[LANCommander](https://lancommander.app) hosts one zip archive per game version. After an import,
Questarr logs in with an administrator account, finds the LANCommander game with the same title,
uploads the game's `.zip` in 8 MiB chunks (`/api/Upload/Init`, `/api/Upload/Chunk`) and attaches it
to that game (`/api/Games/UploadArchive`) with the imported version (or `1.0`).

LANCommander's API has no call that creates a game, so the game must already exist there. The
upload is skipped and logged when the title matches no game or more than one, or when the import
folder does not hold exactly one `.zip` (turn auto-unpack off to keep the archive). Other archives
or installers next to the zip are ignored, but multi-part archives (`.part1.rar`, `.z01`) still
prevent the upload. Add-on imports (updates, DLC and extras) are not uploaded. The saved
password is only sent to the saved URL, and a LANCommander outage never fails an import. This
integration uploads over HTTP, so it works across machines and does not need a shared folder.

Use the **LANCommander** card in **Settings → Import**; **Test connection** logs in and counts the
games.

## RomM integration

[RomM](https://romm.app) scans `<library>/roms/<platform>/...` and recognizes a
platform from the folder name. The **RomM** card in **Settings → Import** lets
Questarr import into that layout and talk to RomM. Questarr does not ship RomM:
you host your own instance.

| Setting                           | Behavior                                                                                                                                                                                                                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RomM platform folders             | Imports go to `<library root>/<platform>/` using RomM folder names such as `snes`, `ps2` or `win`. Point the library root at RomM's `roms` folder. A platform without a known RomM name keeps its usual folder. Works without the API.                                                 |
| Connect to the RomM API           | Needed to rescan RomM and to read its library. Enter the RomM URL and an API token created in RomM under **Profile → Client API Tokens** (read access to platforms and ROMs, plus permission to run tasks for the rescan).                                                             |
| Rescan RomM after an import       | Queues a RomM library scan once an import finishes. A RomM outage never fails or delays an import.                                                                                                                                                                                     |
| Mark games found in RomM as owned | Every 6 hours, wishlist games that RomM already has become owned. A ROM matches a game by IGDB ID, or by normalized title only when the ROM has no IGDB ID. A title shared by several games is never used. Nothing is created, and playing, shelved or completed games are left alone. |

Use **Test connection** to check the URL and token without saving them, and
**Sync now** to run the ownership sync on demand. The saved token is only ever
sent to the saved URL, so changing the URL means entering the token again.
Questarr warns when the URL uses `http://`, because the token then travels
unencrypted. The token is encrypted at rest and never returned by the API.

### Fix games in the wrong platform folder

If a game sits in a RomM platform folder that none of its platforms belongs to (for example a Switch 2 game in `win/`), choose **Check library folders** in **Settings → Import → RomM**. The list shows each game with its current and expected folder. Confirm the move and Questarr moves each game and updates its path and file records. It never overwrites an existing destination folder and refuses links that lead outside your library. If the database update fails, Questarr tries to roll the move back: after a failure, check your files and the server log. A RomM rescan is requested only when the RomM API and **Rescan RomM after an import** are on. This needs **RomM platform folders** to be on.

## Change the platform of an imported game

Changing a game's platform can move its files with it. On the game's page, choose another platform in **Automatic download target**. If a move is possible (the game sits in a platform folder under your library root and the new platform maps to a different folder), Questarr asks. If the check fails or finds nothing to move, the platform is saved without a prompt and the files stay where they are. The prompt offers:

- **Move files** (not offered when the destination folder already holds the game: you can then only change the platform or cancel) moves the game to the new platform's folder under your library root (it works with both RomM slugs such as `snes` and readable folder names) and updates the stored path. The rest of the path is kept.
- **Change platform only** changes the platform and leaves the files where they are.
- **Cancel** changes nothing.

A game whose path is outside your library root gets no prompt: the platform is saved and the files stay where they are. Questarr refuses the move, and changes neither the files nor the platform, if the destination already holds the game, if the path follows a symbolic link out of the library root, or if it is a protected system path. If the database update fails after the move, Questarr tries to roll the files and the stored path back together. The rollback can fail too, and a move between filesystems that fails while removing the source is not rolled back at all. Either way the stored path and the files can end up in different places, so after an error check both locations and the server log. See the [API reference](API.md) for `PATCH /api/games/:id/target-platform` and `GET /api/games/:id/platform-relocation`.

## How completed downloads are imported

Questarr checks completed downloads, translates their paths, determines the
platform and destination, and imports the files using the configured transfer
mode. Enabled archive extraction runs as part of this process. Successful imports
link files to the game and mark it Owned; Playing, Shelved, and Completed statuses
are preserved. Wii U releases and games identified by IGDB as Wii U use the
`Wii U` platform folder when Questarr selects the import destination.

Archive extraction stages the contents before merging them into the destination.
When importing an update into an existing game folder, files supplied by the
archive replace same-named files; unrelated installed files and saves remain.
File/directory conflicts and symlinked destination directories require correction
before retrying. If an error reports an incomplete rollback or a retained
`.questarr-extract-*.bak` directory, inspect its original files and the reported
paths before retrying or deleting it.

If a path is missing, a platform cannot be resolved, extraction needs a password,
or an import fails, the download is held for review instead of being silently
marked imported.

## Manual review in the Library

The **Pending Manual Imports** panel in the Library lists downloads requiring
attention. Expand it when several items are collapsed, then use the action shown:

- **Review** opens the import dialog. Check the source, destination, contents,
  transfer mode, and unpack option, then choose **Confirm Import**. The dialog
  also offers Symlink as a manual transfer mode.
- **Enter Password** supplies the archive password before retrying extraction.
- **Link Game** attaches a download whose original game record is missing.
- **Skip** removes an item from the pending queue. Quarantined items offer
  **Dismiss** and cannot be imported from this panel.

Correct inaccessible paths or mounts before retrying a failed import. Reviewing
a downloaded file is separate from confirming an IGDB match for an existing
folder below.

## Import history

Open **Activity → Import History** to inspect Steam wishlist,
file-import, and Scan Unlinked tasks. The list shows the trigger, status, start
time, duration, and added/skipped/failed counts. Select a task to see individual
game results, fuzzy matches, and error messages. Running tasks update as they
progress.

Root-folder scan progress and unmatched candidates are shown on **Library Import**;
they are temporary scan state rather than a persistent Import History record.

## Discover games already on disk

Open **Library → Library Import** to discover games already on disk outside the
Library Root used for download imports. Add an existing readable directory with
**Add Folder**, optionally give it a label, and Questarr scans it automatically.
Use paths visible to the Questarr process; in Docker, mount the directory and
enter its container path, not the host path.

Games with a confident IGDB match are added as **Owned** and linked to their
existing files. Discovery does not move or rename those files. **Allow Delete**
is off by default: removing a game with its files skips files discovered under
that root unless you explicitly enable this permission. Removing a root-folder
configuration does not delete the directory itself.

### Scans and review

- Adding or enabling a root folder, or changing an enabled folder's path, starts
  a scan. Enabling post-processing in Settings → Import also scans enabled roots.
- **Scan** runs one enabled folder; **Scan All** runs all enabled folders.
  Changes to folder settings during an active scan queue a follow-up rescan.
- Progress shows queued/running/completed/failed status and matched, review, and
  error counts. Library and Discover refresh when matches are saved, including
  matches saved before a scan fails.
- A folder already linked to a game, by an earlier scan or a manual match, is not
  looked up on IGDB again and never returns to **Needs Review**. A rescan still
  attaches any new files found in it.
- Nintendo Switch dumps are recognised by the title id in the file or folder name
  (for example `Hades [0100535012974000][v0].nsp`). Flat files match like folders do, and an
  update or DLC joins its base game.
- Folder names can help the match. A release year in brackets, such as
  `Celeste (2018)` or `Portal [2007]`, is left out of the IGDB query and used to pick
  between games of the same name. An id tag is an exact match: `{igdb-1234}` names the
  IGDB game, `{steam-620}` a Steam app that Questarr resolves to its IGDB game
  (round or square brackets work too). An id IGDB does not know falls back to the
  title search.
- The scan asks IGDB for ten candidates per folder, since a short name such as "Portal" is
  crowded with sequels and mods. **Needs Review** lists up to ten, likeliest first, each
  with its cover and release year.
- A folder that stays in Needs Review is explained in the server log (search `Library scan: folder left in Needs Review`): the query sent to IGDB, how many candidates came back, and the best one with its score against the 0.85 threshold.
- Under **Needs Review**, choose a suggested IGDB game or enter a different
  name in **Not listed? Search IGDB by name**. Search results are ordered by how well the
  title matches what you typed. Search alone does not import the
  game; clicking a candidate confirms it and adds it to your library.
- **Ignore** removes a folder from Needs Review for good, for example a Proton build
  next to your games. Later scans skip it before listing its files, unless it is
  already linked to a game. Ignored folders are listed under **Ignored Folders**, where
  **Restore** brings one back and queues a rescan of its root folder. Ignore and
  candidate matching are disabled while the other is in progress.

### Import a game into the library

Games found in an external root folder stay where they are. To bring one into your Library Root, choose **Import into library** on **Library Import**, pick **Copy**, **Move** or **Hardlink**, and confirm. Questarr names the folder with your [naming pattern](#naming-pattern), transfers the files, then points the game at the new location.

- **Copy** is the safest and keeps the originals.
- **Move** renames the files on the same disk. Across disks it copies, checks the copy, then removes the originals (a leftover original is logged as a warning and does not fail the import).
- **Hardlink** copies instead when the source is on another disk or the filesystem refuses links. The preview does not warn about free space in this mode, so make sure there is room.

### Automatic rescan

**Auto rescan** on **Library Import** rescans all enabled root folders every hour, 6 hours, 12 hours, day or week. It is off by default, and a rescan only looks up new or unresolved folders on IGDB. The task is listed as **Library rescan** under **Activity → System Tasks**. That task checks every 15 minutes and only scans once your chosen interval has passed, so a successful check does not mean a scan ran.

If a folder is inaccessible, check the mount and the service user's permissions,
then use its health-recheck button. If IGDB search fails, the folder stays in
review so you can retry. Scan progress and unmatched candidates are in-memory
state; run another scan after a server restart to recreate them.

See [API.md](API.md#root-folders--library-scan) for scan and review endpoints and
[SECRETS.md](SECRETS.md) for filesystem and extraction limits.

## Download tracking and recovery

An unreachable download client leaves tracked downloads active. Torrent errors
remain tracked for a 30-minute grace period so they can recover; Usenet failures
are treated as final. Auto-search skips a release that previously failed for
the same game; you can choose another release manually.

After a restart, an interrupted import appears in **Pending Manual Imports**.
A download removed by its client near completion also goes there when
post-processing is enabled: review the downloaded files and confirm their
source path. With post-processing off, a job last seen near completion is
considered completed. These decisions use the last state observed during the
current server run; they do not prove that a vanished job finished successfully.

## Incomplete scans, disc images and extras

If ClamAV is unavailable, refuses a file, cannot enumerate the full download,
or reaches its file/time budget, the download waits in **Pending Manual Imports**
without being moved to quarantine. Review the stated reason before confirming
an import anyway. If confirmation first discovers an incomplete scan, it stops
and asks you to confirm again after reading the reason. Actual detections still
block and quarantine the download.

For large game files, review clamd.conf limits **StreamMaxLength**, **MaxFileSize**
and **MaxScanSize**. Scans allow up to 10,000 files and a 30-minute total budget.
VirusTotal lookup outages retain their existing behavior.

Auto-Unpack keeps `.iso` and split `.iso.NNN` disc images intact. An explicit
manual unpack request can extract them. Sort Extras categorizes release-level
items and may skip one outer release wrapper; it preserves internal game
directories instead of treating names such as `Data/Patch` as separate updates.
Explicit update/extra names take precedence over edition words, and category
folders inside a release wrapper are sorted into their matching categories.
