# Library integrity checker

Questarr can verify the files of every game in your library and warn you about silent corruption
(bit rot) and incomplete archives. It reads the files itself and never changes them.

Turn it on in **Settings > System > Maintenance > Check File Integrity**. The automatic check is off by
default; **Check Now** runs one on demand.

## What is verified

For each file Questarr uses the first reference it finds:

1. **A checksum file next to the file.** Any `.sfv`, `.md5`, `.sha1`, `.sha256` (or `.sha256sum`,
   `.md5sum`) file in the same folder that lists the file by name. SFV uses CRC32. A mismatch
   marks the file **Corrupted**.
2. **The archive itself.** A split archive with a missing volume (`.part02.rar`, `.r01`,
   `.7z.002`, `.z02`), a `.zip` without its end record or a `.7z` shorter than its header says
   marks the file **Incomplete**.
3. **A recorded baseline.** When no checksum file exists, the SHA-256 is recorded the first time
   the file is seen. Later checks compare against it only while the size and modification date are
   unchanged, which is what silent corruption looks like. A file whose size or date changed was
   modified on purpose, so a new baseline is recorded.

A file that left the disk is **Missing**; one that cannot be read (permissions, not a regular
file) is **Not verifiable**. A game shows its worst file status.

## Load on a NAS

Files are read one at a time, least recently checked first. **Read speed limit** caps the read
rate (default 50 MB/s, or no limit). Pick a weekly or monthly interval for large libraries.

## Alerts and repair

When a game newly turns corrupted, incomplete or missing, one notification is sent (in-app and
Apprise, controlled by the _Library Integrity Problem_ event in Settings > Notifications). It links
to the game, where the Files section lists the problems and offers **Search for a new copy**, which
puts the game back to _Wanted_ so the normal search flow looks for a clean release.

## API

| Endpoint                                   | Purpose                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------- |
| `GET /api/integrity`                       | Settings, progress, per-status game counts and problem games                          |
| `PUT /api/integrity/settings`              | `{ intervalMinutes: 0\|1440\|10080\|43200, throttleMbPerSecond: 0\|10\|25\|50\|100 }` |
| `POST /api/integrity/run`                  | Starts a check (202); 409 if one is running                                           |
| `POST /api/integrity/cancel`               | Stops the running check                                                               |
| `GET /api/integrity/games/:gameId`         | Per-file results of one game                                                          |
| `POST /api/integrity/games/:gameId/repair` | Sets the game to _Wanted_; 409 when there is nothing to repair                        |
