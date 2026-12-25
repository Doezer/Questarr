# Indexers and Prowlarr

Open **Indexers** to add a Torznab, Newznab, G4U, or Hydra catalog indexer, or choose
**Sync from Prowlarr** to import indexers from your existing Prowlarr instance.

## FitGirl search

FitGirl is a built-in search source next to your indexers. PC or unfiltered searches on the first page also query FitGirl's own site and return its repacks with their magnet link, tagged `[FitGirl Repack]` so release scoring trusts them. It works with no indexer configured, results are cached for an hour, and an unreachable site shows up in the search errors without failing the search. Set `FITGIRL_SEARCH=false` to turn it off.

## Hydra catalogs

A Hydra catalog is a public JSON file that lists releases with their magnet links, in the source format of the Hydra launcher. Choose the **Hydra catalog** protocol and enter the HTTPS address of the file; no API key is needed. Questarr ships no catalog and suggests none: you choose the sources you trust, and what a catalog lists is the responsibility of whoever publishes it and whoever adds it.

- The file is downloaded through the SSRF-protected fetch, must be served over HTTPS, and is limited to 50 MB and to the indexer's timeout (30 s unless you set one).
- It is kept in memory for an hour and searched locally, so a search costs no request while the copy is fresh. If a refresh fails, the last good copy keeps being used.
- A search matches releases whose title holds every word of the query (case, accents and punctuation are ignored). Results are PC releases and go through release scoring like any other result.
- Only entries with a magnet link are used. Direct links, `.torrent` files and file-hoster links are ignored, so Questarr never submits a direct download URL taken from the catalog. A magnet link can still list trackers, which the downloader contacts as for any magnet.
- **Test** downloads the file and reports how many releases it lists, also for a disabled catalog, so you can check a source before turning it on. A disabled catalog is never searched. The Diagnostics page runs the same check on enabled catalogs.

Expected format: `{ "name": "...", "downloads": [{ "title": "...", "uris": ["magnet:?xt=..."], "uploadDate": "2026-01-02T00:00:00.000Z", "fileSize": "6.1 GB" }] }`.

## Sync from Prowlarr

1. Enter the Prowlarr URL and API key.
2. Optionally choose a priority and categories to apply to the synced indexers.
3. Choose **Sync** and review the result.

Questarr remembers the last successful connection and defaults. The stored API
key is encrypted and shown as a mask; leave it unchanged to reuse it. Enter a
new key when changing the connection. Equivalent URL spellings, such as a
trailing slash or scheme-less HTTP URL, keep the saved key. Sync does not follow redirects; enter the server's
final base URL.

When Prowlarr sits behind a TLS proxy, search results can reflect an HTTP
download link on the configured hostname or its internal port. Questarr
normalizes recognized Prowlarr proxy links to the configured origin without
wrapping them twice; external tracker links still use Prowlarr's proxy.

Use HTTPS whenever possible. For a trusted LAN server using HTTP, explicitly
select **Allow insecure LAN connection** before syncing. Clearing this choice
revokes the saved permission and matching synced indexers' HTTP permission even
if the sync cannot proceed. When replacing a saved HTTP connection with HTTPS and clearing this choice,
Questarr also revokes matching indexers from the previous connection before
saving the replacement. Enter the new connection's API key when changing its
identity. If a request reports that its
API key was withheld, check the URL and this setting before trying again.

See [SECRETS.md](SECRETS.md) for credential handling and [API.md](API.md) for the
indexer API.

## Download and blacklist from Discover

Open a Discover game's details, choose **Download**, and select a release.
Downloading or choosing **Send to downloader** adds the game to your library as
**Wanted** before sending it; a game already in your library uses its existing
record. Configure a compatible [downloader](DOWNLOADERS_COMPATIBILITY.md) first.

**Blacklist release** also adds the game if needed, then hides that release from
its download search. Future searches use the library game's blacklist. This
applies to search results as well as Discover games.

## Manage release blacklists

Open **Settings → Search & Downloads → Release Blacklist**. Add terms to
hide matching release names across manual, automatic and AI-assisted searches;
matching is case-insensitive. Choose **Save Blacklist** to save term edits.

The same card lists specific **Blacklisted Releases**, grouped by game. Removing
one takes effect immediately, without saving the term list. If loading fails,
choose **Retry**; the error does not mean the blacklist is empty.

## Manage a Discover game

In game details, **Hide** removes the game from Discover. **Remove** is available
when the game is in your library and removes that record; from Discover it does
not delete game files or remove downloads from the client. A personal rating
uses the existing library record, or adds an untracked game as **Wanted** first.
Discover refreshes after these actions, including the **Hide owned** and
**Hide wanted** filters.

## Protect shared indexers

Indexers shared with Sonarr, Radarr or Prowlarr can be pushed into backoff (HTTP 429
"Indexer is disabled till ...") by a burst of searches. Questarr limits its own load:

- A search the browser no longer waits for (you typed another letter or closed the dialog)
  stops its indexer requests, and a search still waiting in line is never sent.
- Identical searches in flight at the same time share one request to each indexer.
- Each indexer serves 2 searches at once per line; the others wait. Interactive searches and auto-search have separate lines, so one cannot starve the other, and an indexer can receive up to 2 requests from each line at the same time.
- `SEARCH_MAX_CONCURRENT_PER_INDEXER` (1 to 10, default 2) changes the limit of each line.
- `SEARCH_INDEXER_TIMEOUT_MS` (1000 to 300000, default 30000) sets how long Questarr waits for an indexer before it gives up on that request.
- An indexer's own **Request timeout** field (1 to 300 seconds, empty = the default) overrides the timeout for that indexer only.
- An indexer that answers 429 Too Many Requests is not queried again until its `Retry-After` delay has passed (up to 1 hour). Without that header the wait grows with each consecutive 429 (30 s, 1 min, 2 min... capped at 15 min). A successful answer ends the wait, unless another search received a 429 after that request started: its wait then runs its course.

## Search cache and fallback

- **Cache**: a manual search is kept for 3 minutes. Each query is cached on its own: opening the search dialog of the same game again, paging back, or two people looking for the same title usually does not query your indexers again, but the simpler titles tried by the fallback below expire on their own clock, so a repeat search can still send one of them again. Only error-free answers are cached, and editing an indexer makes earlier answers stop applying.
- **Fallback**: when the full title finds nothing on the first page and no indexer returned an error (a FitGirl indexer that cannot be reached is the exception, and a failed FitGirl lookup is remembered for 5 minutes, so a retry can still report it as unreachable after it came back), the search retries with simpler titles and tells you which one it used. A numbered sequel is never accepted as a match for the original.
- **Download clients**: a release that none of your download clients can take, such as a Usenet release when you only have torrent clients (or the opposite), is flagged in the results, as long as at least one download client is configured.
