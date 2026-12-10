---
title: "Updates for owned games"
description: "Let Questarr notify you about newer versions of games you own, or download them automatically."
---

# Updates for owned games

When a newer version of a game you own shows up, Questarr can tell you, download it for you, or stay out of it. You choose per account and per game.

## Choose a policy

Go to **Settings → Search & Downloads → Updates for Owned Games** for the default, or use the **Updates** field on a game to override it.

| Policy                     | What Questarr does                                                          |
| -------------------------- | --------------------------------------------------------------------------- |
| **Notify me** (default)    | Tells you when a release that may be newer appears. It downloads nothing.   |
| **Off**                    | Ignores newer releases of that game.                                        |
| **Download automatically** | Downloads a release only when it can prove the release is newer. See below. |

Automatic mode needs a [release scoring](RELEASE_CLASSIFICATION.md) profile, because it ranks the candidates before it picks one.

## What counts as an upgrade

A download that replaces a working install needs proof. Questarr takes a release only when its name shows a version that is newer than the installed one:

- a full release with a higher version, or
- an update patch that starts from the installed version.

Anything it cannot prove, such as a release with no readable version, is left alone and flagged so you can decide. The installed version is read from your files when it can be: `version.txt`, a GOG `goggame-*.info`, a Steam `appmanifest_*.acf` or an `.nfo` file. A version you typed yourself is kept until a strictly newer download replaces it.

Each automatic upgrade appears in **Activity → History** and sends an "Upgrade Started" [notification](NOTIFICATIONS.md).

## Auto-download rules

The switches below live in **Settings → Search & Downloads → Auto-download rules**. All of them are off by default.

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

Newer versions are not affected by these numbers. They are always taken when the rules above prove them newer.

## What happens to the old version

After an upgrade is imported, **Settings → Import → Previous version after an upgrade** decides what happens to the old files:

- **Keep it** (default).
- Move it to a `.questarr-replaced` folder.
- Delete it once the new version is imported.

To keep updates and DLC apart from the game itself, turn on **Updates and DLC in subfolders** in the same card. Questarr then files them in `update/` and `dlc/` inside the game's folder. See [Library import](LIBRARY_IMPORT.md#configure-download-imports) for the other import options.
