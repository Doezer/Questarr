---
title: "Discover and recommendations"
description: "Find games with Recommended for You, game modes and a search that ignores case and accents."
---

# Discover and recommendations

## Recommended for You

A row on **Discover** suggests games based on your taste. Questarr builds it from the genres, themes, developers and game modes of your library, weighted by your ratings and what you play. Each suggestion says why it is there.

- Games already in your library, your wishlist or your hidden list are left out. This relies on the game's stored IGDB ID, so a game saved without one can still be suggested.
- The row needs taste signals: the genres, themes and developers of the games you own, want, rate or play. Hidden games do not count, so a library of only hidden games gives no row. Games with an IGDB ID are the anchors Questarr builds candidate searches from, and a wanted game with an IGDB ID can seed the row on its own, even when its genres, themes and developers are empty. Even one wanted game can be enough, and the row appears when IGDB returns a matching candidate that also passes ranking (a game that matches a genre you rated badly can score zero and be dropped) and the filters above.

Questarr asks IGDB for candidates that match your taste, so the row needs your IGDB credentials.

## Game modes

IGDB game modes (single player, co-op, multiplayer...) are shown on each game. You can use a mode as a rule in a smart collection, for example "co-op games I own". Games added before this release have no game modes until you run **Settings → System → Refresh Metadata → Refresh All** once, and smart collections that use modes skip them until then. Refresh All only updates games that have an IGDB ID, and modes stay empty for games where IGDB has no mode data.

## Search

**Add Game** searches IGDB without caring about case or accents, so `pokemon` finds Pokémon.

Manual indexer searches are cached for a few minutes. Repeating a search that finished without errors is instant and does not query your indexers again. See [Indexers](INDEXERS.md#search-cache-and-fallback).
