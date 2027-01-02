---
title: "Updates for owned games"
description: "Let Questarr notify you about newer versions of games you own, or download them automatically."
---

# Updates for owned games

When a newer version of a game you own shows up, Questarr can tell you, download it for you, or stay out of it. You choose per account and per game.

## Choose a policy

Turn on **Enable Auto-Search** first: when it is off, the default policy control is hidden and update searches are skipped, per-game overrides included. Then go to **Settings → Search & Downloads → Updates for Owned Games** for the default, or use the **Updates** field on a game to override it.

| Policy                     | What Questarr does                                                          |
| -------------------------- | --------------------------------------------------------------------------- |
| **Notify me** (default)    | Tells you when a release that may be newer appears. It downloads nothing.   |
| **Off**                    | Ignores newer releases of that game.                                        |
| **Download automatically** | Downloads a release only when it can prove the release is newer. See below. |

**Notify me** covers update patches, unless their name shows a version you already have, and full releases whose name shows a version newer than the installed one. Set the game's **Installed version** to hear about full releases.

Automatic mode needs a [release scoring](RELEASE_CLASSIFICATION.md) profile, because it ranks the candidates before it picks one.

## What counts as an upgrade

A download that replaces a working install needs proof. For a version upgrade, Questarr takes a release only when its name shows a version that is newer than the installed one (the [same-version replacement](#replace-owned-releases-with-better-scored-ones) below is the one exception):

- a full release with a higher version, or
- an update patch that starts from the installed version.

Anything it cannot prove, such as a release with no readable version, is left alone. When update searches find it, it can show as a possible update so you can decide, but an unversioned main release may simply be skipped. The installed version is read from your files when it can be: `version.txt`, a GOG `goggame-*.info`, a Steam `appmanifest_*.acf` or an `.nfo` file. A version you typed yourself is kept until a strictly newer download replaces it.

A hotfix, beta or other qualified release of an older version is left out only when Questarr can prove it is behind your installed version; an older base version alone is not enough, and a release with an update marker such as `Update` can still show as a possible update. A release named `v7.10 hotfix 2` is built on 7.10, so if you have `v9.00` installed it is not flagged. If you have `v7.10.5` or `v7.11` installed, it still might be newer, so the badge stays.

Each automatic upgrade appears in **Activity → History** and sends an "Upgrade Started" [notification](NOTIFICATIONS.md) when your notification settings allow it.

## Release markers in the download dialog

In the manual search of the download dialog, a result can carry a marker. **Downloaded**, **Downloading**, **Grabbed** or **Aborted** means a release with the same torrent or NZB id (including v2 torrent hashes) was already grabbed for this game. **Newer** means the release version is ahead of the installed version, and **Maybe newer** that it might be, for example when the version cannot be compared with certainty. The markers are hints: the dialog still lets you grab any result.

## Auto-download rules

The rules below live in **Settings → Search & Downloads → Auto-download rules**. The four switches are off by default. **Suggest extras up to** is a size limit, not a switch: it defaults to 25% of the game's size.

| Rule                                               | Effect                                                                                                            |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Include updates automatically**                  | Takes the newest matching update patch together with an auto-downloaded release.                                  |
| **Prefer update-only releases**                    | A patch that starts from the installed version beats a full release of the same version.                          |
| **Replace owned releases with better-scored ones** | Swaps the release you downloaded for a better-scored release of the same version. See the next section.           |
| **Auto-download the best-scored release**          | Picks the top release when several remain, instead of stopping to ask you.                                        |
| **Suggest extras up to**                           | Sets the size limit for small extras (soundtrack, artbook) that the download dialog offers to tick with the game. |

### Replace owned releases with better-scored ones

For games set to **Download automatically**, this takes a release of the installed version that scores better than the one you downloaded. Two numbers control it:

- **Minimum score gain** (10 by default): how much better the new release must score.
- **Stop at score** (150 when you turn the rule on): once the installed release scores this much, Questarr keeps it.

Questarr needs the score of the release you have: if that release is no longer in the current search results, it cannot score it and skips the swap, even when a better candidate exists.

These numbers do not apply to newer versions: a release proven newer is eligible whatever its gain or cutoff, but your scoring profile's minimum score still applies (a newer release that scores below it is filtered out). It is not always downloaded at once, for example while another download of the same game is still in progress.

## What happens to the old version

After an upgrade is imported, **Settings → Import → Previous version after an upgrade** decides what happens to the old files. It applies to full releases only: importing an update patch does not archive or delete the existing game. A game stored directly in the library root, with no platform folder above it (for example `/games/Foo` when the root is `/games`), is never replaced: the old files stay, and you handle them yourself.

- **Keep it** (default).
- Move it to a `.questarr-replaced` folder.
- Delete it once the new version is imported.

To keep updates and DLC apart from the game itself, turn on **Updates and DLC in subfolders** in the same card. Questarr then files them in `update/` and `dlc/` inside the game's folder. See [Library import](LIBRARY_IMPORT.md#configure-download-imports) for the other import options.
