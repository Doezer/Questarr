---
title: "Import your itch.io library"
description: "Add the games you own on itch.io to Questarr as Owned."
---

# Import your itch.io library

Questarr can read the games you own on itch.io (purchases, claimed bundles and free keys) and add them to your library as **Owned**. It does not download anything and does not move files.

## Before you start

- An **itch.io API key**: create one in itch.io under **Settings → API keys**, then save it in **Settings → Connections**. It is stored encrypted, sent to itch.io only in a request header and never returned to your browser.
- IGDB credentials, because games are matched through IGDB.

## Import

1. In **Settings → Connections**, open **Library import**, choose the **itch.io** tab and then choose **Preview owned games**.
2. Select the games to add. Games that are already in your library cannot be selected.
3. Choose **Import selected**.

The import runs on the server, like the [Steam import](STEAM_LIBRARY.md). The progress card shows how many games were processed, added, already in your library, skipped and failed. You can close the tab and come back later. Only one import per account runs at a time, and one job takes up to 20,000 games. **Retry unfinished games** continues the same job with the games that failed or were not reached.

## How games are matched

- itch.io has no IGDB ids, so Questarr matches by title. A game is added only when its title (ignoring case, accents and punctuation) is exactly the title of one IGDB game, and a published year more than one year apart rules a candidate out. A bundle title such as `A | B` does not match `A` alone.
- When several IGDB games fit equally well, Questarr picks none. A single candidate is accepted, so two different games with the same title and year can match the wrong one. Check the preview before you import. Games that do not match, or that your content filters hide, are skipped.
- New games are added as **Owned**. A game already in your library keeps its status, rating, journal and files.

This is a manual import: it does not re-sync on a schedule and does not claim that a game is installed.
