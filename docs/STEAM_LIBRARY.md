---
title: "Import your Steam library"
description: "Add the games you own on Steam to Questarr as Owned."
---

# Import your Steam library

Questarr can read the games you own on Steam and add them to your library as **Owned**. It does not download anything and does not move files.

## Before you start

- A **Steam Web API key**, saved in **Settings → Connections** (or set as `STEAM_API_KEY`). The API never sends the saved key back to your browser.
- IGDB credentials, because games are matched through IGDB.
- Your **SteamID64**, saved in **Settings → Connections**.
- Your Steam profile with **Privacy Settings → Game details → Public**. A private library gives an error, not an empty import.

## Import

1. In **Settings → Connections**, choose **Preview owned games**.
2. Every game that is not yet in your library is selected. Use the search box to narrow the list, **Select all matching** to select every match on every page, or **Clear selection**. The preview shows 50 games per page, and games Questarr already recognizes by Steam App ID cannot be selected. A game saved without a Steam App ID stays selectable, and the import attaches the ID to it.
3. Choose **Import selected**.

The import runs on the server. The progress card shows how many games were processed, added, already in your library, skipped and failed. You can close the tab and come back later: the job continues, and it resumes by itself after a server restart. Only one import per account runs at a time, and one job takes up to 20,000 games.

## Retry

**Retry unfinished games** continues the same job with the games that failed or were not reached, without selecting them again. Totals keep the earlier results that completed without failing: the failed games leave the totals until the retry gives a new result. The card describes the latest job and its ten most recent results.

## How games are matched

- A game is added when its Steam App ID maps exactly to an IGDB game. Games that do not map, or that your content filters hide, are skipped. Questarr never guesses by title, and played free-to-play games are included.
- New games are added as **Owned** with the source `steam`.
- A game that is already in your library keeps its status (Wanted, Playing, Completed, hidden), rating, journal and files. If it matches by IGDB and has no Steam App ID yet, it gains one so later previews recognize it.
- Several Steam editions of the same IGDB game become one entry. Repeating an import skips duplicates.
- Steam licenses that the Steam API does not return, such as family sharing, are not added.

This is a manual import. It does not re-sync your library on a schedule, does not notice removed licenses and does not claim that a game is installed. Steam play time and achievements are separate: see [Play time](PLAY_TIME.md).
