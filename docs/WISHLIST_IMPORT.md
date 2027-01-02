---
title: "Import a store wishlist"
description: "Add the games on your GOG wishlist, a list of titles or a Watcharr export to Questarr."
---

# Import a store wishlist

Questarr can fill your wishlist from a store wishlist or from a plain list of titles. It only adds games and never removes one. Store and title-list imports add games as Wanted, so with auto-search and auto-download on, Questarr can later download releases for them. Watcharr imports keep the status from the export (see the table below).

Open **Wishlist** and choose **Import**. The dialog has three tabs: **GOG profile**, **Paste or file** and **Watcharr**.

## GOG profile

1. In GOG, make your wishlist public: Questarr reads `gog.com/u/<name>/wishlist` without logging in.
2. In the **GOG profile** tab, type your GOG username and choose **Import GOG wishlist**.

Questarr remembers the username in your browser (not on the server), so the next import is one click.
GOG documents no wishlist API, so this reads the public page, at most 20 pages of it. Titles beyond that are not retrieved, even by importing again: paste them in the **Paste or file** tab. Each import also adds at most 200 games that are not in your library yet; when the result reports remaining titles, run the import again. Titles IGDB does not match still use batch slots, so if repeated imports stop making progress (for example because the first 200 titles are unmatched), paste the later titles in the **Paste or file** tab. If GOG changes the page, the import fails (for example with "GOG wishlist page has no data") and the paste tab still works. A profile that does not exist, or whose wishlist is
empty or private, gives a "not found" message.

## Paste or file

Epic Games and most other stores have no public wishlist. Copy the titles from your wishlist page instead:

1. Open the **Paste or file** tab and pick the **Store** (GOG, Epic Games or Other). GOG and Epic are recorded as the
   source of each new game; **Other** is recorded as `api`.
2. Paste one title per line, or choose **Or load a .txt / .csv file**. In a CSV file, Questarr reads the first column of each
   row and skips a header row only when its first cell is `Title`, `Name`, `Game`, `Games` or `Product`. Remove any other header (for example `Game Title`) before importing. A file with no header whose first title is one of those words (a game called `Game`, for example) loses that title, so add a header row such as `Title`. Remove line breaks from title cells too: a title that spans two lines is read as two titles.
3. Choose the import button. Up to 200 titles at a time.

## Watcharr export

If you track games in [Watcharr](https://github.com/sbondCo/Watcharr), you can bring them over with its export.

1. In Watcharr, export your data to get `watcharr-export.json`.
2. Open the **Watcharr** tab, choose the file and then **Import**. The file is read in your browser: only the
   game entries are sent to Questarr, in batches of 100. Movies, shows and books are skipped.

Each game keeps its progress:

| Watcharr status | Questarr status |
| --------------- | --------------- |
| Planned         | Wanted          |
| Watching        | Playing         |
| Finished        | Completed       |
| On hold         | Shelved         |
| Dropped         | Shelved         |

Your Watcharr rating is kept too (rounded to steps of 0.5, from 0.5 to 10; unrated games stay unrated). A game is
matched by the IGDB id in the export when there is one, otherwise by title, with the same title check as the other
imports. As with the other imports, a game already in your library is left exactly as it is and nothing is removed.
The result counts the games added, the ones already in your library and the ones not found. Games that fail while
IGDB or the database is unreachable are not added, and the dialog counts them among the games left to import. The import stops after three failures in a row, and games already in your library do not reset that count, so failures separated by existing games can still stop it. If the third failure is the last title in a batch, the next batch still runs. Run the import again later: the games already added are skipped.

## What happens to each title

- Each title is matched on IGDB the same way as the library import. A title IGDB does not know is counted as
  **not found**.
- A new game from a store wishlist or a title list is added as **Wanted**. Watcharr imports keep the status from the export, so a finished game is added as **Completed**.
- A game that is already in your library is left untouched, whatever its status, even if you removed it from the
  store wishlist. A title on two stores becomes one game.
- Nothing is removed when a game leaves the store wishlist.

The result says how many games were added, how many were already in your library and how many were not found.

## From a script

The same import is available to scripts and other tools at `POST /api/integration/wishlist/import`, with an API
key that has the `library:write` access (up to 25 titles per call). See the integration API section of the [API reference](API.md) (`games` payload, not the browser `titles` endpoint).
