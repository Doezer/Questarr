---
title: "Discover and recommendations"
description: "Find games with Recommended for You, a Linux filter, game modes, same-franchise games and a search that ignores case and accents."
---

# Discover and recommendations

## Recommended for You

A row on **Discover** suggests games based on your taste. Questarr builds it from the genres, themes, developers and game modes of your library, weighted by your ratings and what you play. Each suggestion says why it is there.

- Games already in your library, your wishlist or your hidden list are left out. This relies on the game's stored IGDB ID, so a game saved without one can still be suggested.
- The row needs taste signals: the genres, themes and developers of the games you own, want, rate or play. Hidden games do not count, so a library of only hidden games gives no row. Games with an IGDB ID are the anchors Questarr builds candidate searches from, and a wanted game with an IGDB ID can seed the row on its own, even when its genres, themes and developers are empty. Even one wanted game can be enough, and the row appears when IGDB returns a matching candidate that also passes ranking (a game that matches a genre you rated badly can score zero and be dropped) and the filters above.

Questarr asks IGDB for candidates that match your taste, so the row needs your IGDB credentials.

## Game modes

IGDB game modes (single player, co-op, multiplayer...) are shown on each game. You can use a mode as a rule in a smart collection, for example "co-op games I own". Games added before this release have no game modes until you run **Settings → System → Refresh Metadata → Refresh All** once, and smart collections that use modes skip them until then. Refresh All only updates games that have an IGDB ID, and modes stay empty for games where IGDB has no mode data.

## Linux support filter

The **Library** filter panel has a **Linux** select, and **Wishlist** and **Discover** have a compact one. Questarr reads the platforms IGDB lists for each game:

- **Native Linux only** keeps games IGDB lists for Linux or SteamOS.
- **Native Linux or unknown** also keeps games with no platform data, and hides only the games IGDB lists for other platforms.
- **Any platform support** (the default) turns the filter off.

A game with no platform data is never treated as incompatible. Wishlist and Discover remember your choice in the browser. This shows native support only: it does not know about Proton or Steam Deck status.

## Same franchise

A game's page has a **Same franchise** section when IGDB lists other games in its franchises or collections. It shows the main games, standalone expansions, remakes, remasters and expanded editions (not DLC, bundles or mods), with the cover, year, platforms and whether you already have each one (**In library**, **Wishlist** or **Hidden**). Use a game's **Add** menu to put it on your wishlist or in your library, or **Add all missing** to add every game you do not have to the wishlist (games already in your library, wishlist or hidden are skipped). Several franchises show under their own headings, and a long list collapses after 6 games. Your content filters apply.

## Search

**Add Game** searches IGDB without caring about case or accents, so `pokemon` finds Pokémon.

Manual indexer searches are cached for a few minutes. Repeating a search that finished without errors is instant and does not query your indexers again. See [Indexers](INDEXERS.md#search-cache-and-fallback).
