# Questarr for Playnite

A Playnite extension that connects your couch PC to a self-hosted Questarr
server. It pushes your Playnite library up to Questarr and lets you request a
game from the couch without opening a browser.

## What it does

- **Sync library to Questarr** — one command that runs the whole pass: it
  flushes queued play sessions, reconciles which games Questarr knows, adds
  everything Questarr is missing as owned games (the first run backfills the
  whole library; later runs only pick up new games), sends completion
  statuses, and sends the GOG/Epic play time totals Playnite already holds.
  The sync runs in the background: the menu command returns immediately and
  Playnite stays responsive, a notification marks the start and another
  carries the summary when the run finishes. A lock keeps two syncs from
  overlapping — if one is already running, the new request is skipped and
  logged.
- **Request on Questarr** — right-click one or more games and add them to your
  Questarr library. Requested games land as _wanted_, which is what hands them
  to Questarr's existing auto-search: it searches your indexers on schedule and
  sends the best release to your download client.
- **Finished play sessions** — optionally sends every finished session (its
  end is when the game closed, its start is derived from the duration Playnite
  reports) to Questarr, where it shows up in the
  game's Playtime section, its journal and the Statistics page. Off by
  default: switch it on with **Extensions → Questarr → Toggle sending
  finished play sessions to Questarr**. This setting controls only the
  per-session tracking; GOG/Epic play-time **totals** are sent by every
  library sync regardless of it.
- **Automatic sync** — optionally re-syncs whenever Playnite finishes updating
  its library, so installing a game on the couch PC shows up in Questarr on its
  own. It is the same background push as the menu command, with the same
  overlap guard: a lock file keeps two syncs from running at once (a request
  arriving while one runs is skipped and logged). The guard holds for runs up
  to 15 minutes; a lock older than that is treated as debris from a crashed
  run, so a new sync may start alongside a run that somehow takes longer.
- **Titles IGDB cannot match** — a sync only adds games Questarr can match on
  IGDB; anything else comes back unmatched. Those titles are cached in
  `import-skip.json` next to `config.json`, so later syncs skip the IGDB lookup
  for the same title (a changed title is looked up again). The cache expires a
  week after it was last written, and nothing is cached when no title of a
  sizeable batch matched at all (IGDB is probably not configured yet). Delete
  the file to force a retry.

Playnite offers script extensions no live progress bar (its progress dialog
route does not invoke script delegates on current builds), so the extension's
feedback is the two notifications plus the detail in `extensions.log`.

## Requirements

- Playnite 10 or newer (script extensions run on Windows PowerShell 5.1).
- A Questarr server reachable from the Playnite machine, new enough to expose
  the `/api/integration` endpoints. The unified sync needs `POST
/api/integration/library/sync`, `POST /api/integration/library/import`, `POST
/api/integration/play-status` and `POST /api/integration/play-time-totals`;
  finished play sessions need `POST /api/integration/play-sessions`, available
  from Questarr 1.7.

## Install

**From a release (recommended):**

1. Download `Questarr_Integration_<version>.pext` from the
   [latest Questarr release](https://github.com/Doezer/Questarr/releases/latest)
   (under _Assets_).
2. Open the file (double-click it) while Playnite is running, or drag it onto the
   Playnite window, and accept the install. Restart Playnite when it asks.

**By hand:**

1. Copy the `playnite-questarr` folder into your Playnite extensions directory:
   `%APPDATA%\Playnite\Extensions\` (or `Extensions\` next to `Playnite.exe`
   for a portable install).
2. Restart Playnite.

A folder copied by hand loads without any confirmation prompt: once Playnite has
restarted, the **Extensions → Questarr** menu should be there. If it is not, see
[Troubleshooting](#troubleshooting).

Questarr is not in Playnite's add-on browser yet: its add-on database is closed to
new submissions for now. Each release also carries an installer manifest, and the repository holds
[`addon-manifest.yaml`](addon-manifest.yaml) (not a release asset), so the extension
can be submitted when submissions reopen.

## Connect

1. In Questarr, open **Settings → Integrations → API Keys** and create a key
   (name it after the machine, e.g. "Playnite on the living room PC", and choose
   the **Playnite extension** access). Copy it
   immediately — Questarr stores only a hash and cannot show it again.
2. In Playnite, open **Extensions → Questarr → Connect to Questarr…**
   (not while a sync is running: wait for its notification first)
3. Enter the server address (`https://questarr.example.com`, or whatever your
   reverse proxy serves) and paste the key. A plain `http://` address is also
   accepted — for a local address (a loopback, `192.168.x.x`/`10.x.x.x` IP, or
   a `.local` hostname) or any other address — but always shows a warning
   first and asks for confirmation, since the key travels in cleartext over
   `http://` either way. Use `https://` whenever you can; the warning is
   stronger for an address outside your own network, where that cleartext
   traffic can cross the open internet.

The extension pings the server before saving, so a bad address or key fails
right there instead of silently at the next sync. A same-host redirect (a
reverse proxy enforcing `https://`, or normalizing a trailing slash) is
followed automatically with the key intact; a redirect to any other host, or
a same-host redirect from `https://` down to `http://`, is refused instead,
since either would otherwise move the key somewhere it never had consent to
go.

## Where settings are stored

Configuration lives in Playnite's extension data directory as `config.json`.
The API key is encrypted with Windows DPAPI against the user account that
entered it, so the file is useless if copied to another machine or account. It
is _not_ protection against code already running as that same user — treat the
key as a credential and revoke it in Questarr if the machine is compromised.

## What the key can do

An integration API key is accepted **only** on Questarr's `/api/integration`
routes. It cannot read your settings, manage indexers or download clients, or
create or revoke other API keys — those stay behind an interactive login. Revoke
a key at any time from **Settings → Integrations → API Keys**; it stops working
immediately.

Keys have an **access** level (the extension needs **Playnite extension**; a
**Read only** key can ping and read the library but not sync or request games) and
an optional **expiry**. Once a key expires Questarr answers 401 with
`code: "API_KEY_EXPIRED"`: create a new key and reconnect. Choose **Never** when
creating the key if you prefer not to rotate it. `/api/integration/ping` returns the
key's `scope` and `expiresAt`.

## How matching works

Questarr matches an incoming Playnite entry by Steam App ID first (for games
from Playnite's Steam library), then by a normalized title comparison —
lowercased, punctuation flattened, Latin letters and digits only. A title
with no Latin letter or digit at all (some Japanese-titled games, for
example) cannot be matched by title on the server, so the extension only
sends it when it has a Steam App ID to match by; without one, such a title is
not sent at all and can be added by hand or requested from the game's
context menu instead. A sync first asks Questarr which games it
knows; only the ones it does not are sent for import, where IGDB does the
matching. A title IGDB matches to a different game (a sequel, another
subtitle) is skipped rather than added wrongly; "Game of the Year
Edition"-style suffixes are accepted. Use **Request on Questarr** for the rest.

## Play time

With finished-play-session tracking enabled, closing a game sends one session
to Questarr: the game, when it started and when it ended. Playnite measures
the duration itself, so no timer has to be started by hand. The GOG/Epic
play-time totals are a separate thing: every library sync sends whatever
total Playnite holds for those stores, whether or not session tracking is on.

- The game is matched like in a library sync: Steam App ID first, then the
  normalized title. A game Questarr does not know is skipped (a line in
  `extensions.log`), never created.
- Launches shorter than a minute are ignored, and so is anything longer than 24
  hours (a game left open overnight), as Questarr does not accept such a
  session.
- If a session cannot be sent for a retryable reason (Questarr unreachable, rate
  limited, a server error or a key problem), it waits in `play-sessions-queue.json`
  next to `config.json` (at most 200 entries, the oldest is dropped beyond that)
  and is retried when the next game closes, when Playnite starts, and at the
  front of every sync. A session
  Questarr rejects (invalid times, a clock more than five minutes
  ahead) is dropped; a session for a game Questarr does not know yet is kept
  until a later import has had the chance to add it (it is dropped after a
  week; an unmatched import is not taken as proof, since IGDB may simply have
  been unavailable or not configured). A retry is never counted twice: Questarr
  ignores a session that starts at the same instant as a stored Playnite session of that game.
  Manual and timer sessions are not compared, so do not also record the same play by hand.
- It needs the **Playnite extension** access, like the library sync.

## Play status

Each game's Playnite completion status is mapped onto Questarr's: _Not Played_,
_Plan to Play_ and _Played_ become **owned**, _Playing_ becomes **playing**,
_On Hold_ and _Abandoned_ become **shelved**, _Beaten_ and _Completed_ become
**completed**. A custom status Questarr does not know is skipped. The game's
store (Steam, GOG or Epic) is sent along and recorded as where the status came from.

- Statuses ride along with every sync; with the automatic option on they are
  sent after each library update, entirely in the background.
- A game is matched like in a library sync (Steam App ID, then normalized
  title) and is never created.
- A status you set yourself in Questarr (playing, shelved or completed) is never
  overwritten; only a status that an earlier sync wrote can be replaced. Games
  Questarr is still downloading are left alone too.
- Games with no completion status in Playnite are not sent.
- It needs the **Playnite extension** access, like the library sync.

## GOG and Epic library and play time

Steam games need no extension command: Questarr reads their total itself (Settings → Steam → Steam play time → Preview import).

Playnite's own GOG and Epic plugins read the libraries; the extension never talks to GOG or Epic. Epic has no public library API and the extension does not scrape the store, so Playnite's Epic plugin is the only source.

- Every sync adds the GOG and Epic games Questarr does not have as **owned**
  games, matched on IGDB, and sends the total play time Playnite has for each
  of them with at least ten minutes of it. Questarr subtracts the time it
  already recorded and adds the rest as one estimated session ending at the
  game's last activity, so running a sync again changes nothing. A game with a
  timer running is skipped. A game played within the last 15 minutes is held
  back for the next sync: Playnite updates its total before the finished
  session is even queued, and sending the estimate in that window would count
  the same play time twice once the session lands. A game is also held from the
  moment it launches until its stop time is recorded. A game whose session is
  still queued has its total held back (another game's total is not), and
  every total is deferred while the queue cannot be read (restore access to
  the queue file, then run the sync again). A readable queue holding another
  game's session does not stop the totals that are eligible.
- The play time sent is whatever total Playnite holds for each game; a game with none recorded there is left out. The games are recorded with source `epic` (GOG ones with `gog`).
- It needs Questarr 1.7 and the **Playnite extension** access.

## GOG and Epic achievements

Playnite has no achievements of its own, and neither GOG nor Epic offers a public API for them. If you use the **SuccessStory** extension for Playnite, it reads them and keeps one file per game; every library sync sends the totals from those files (unlocked, total, the rarest unlocked achievement and the last unlock) to Questarr, where they show like Steam's. The extension reads only SuccessStory's files and never talks to GOG or Epic.

- Only GOG and Epic games SuccessStory has achievements for are sent; install SuccessStory and let it scan your library first.
- The first total of a game is a baseline: only later unlocks raise a notification.
- A game missing from a sync keeps its last stored progress. Matching is the same as for play time (Playnite id, then normalized title).
- It needs Questarr 1.8 and the **Playnite extension** access (`POST /api/integration/achievements`).

## Troubleshooting

Extension logs go to Playnite's `extensions.log`, next to `playnite.log`.

After each sync the log lists the games Questarr left alone, one `Questarr: left alone - ...` line per game with the reason: the status was set by hand in Questarr, the game is still wanted or downloading, Playnite's completion status is one Questarr does not know, the game is not in Questarr, or it has no IGDB match. At most 200 games are listed per sync. The Questarr server log carries the same list for each request (up to 100 games).

**Privacy:** the server log is shared by the whole instance. Every signed-in Questarr user can read it on the **Logs** page, so on a shared instance they can see which games a sync left alone. Questarr removes the list from logs it sends to support (**Send Logs** and automatic error reports).

| Message                                                 | Cause                                                                                                                                                                        |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Questarr rejected the API key (401)`                   | Key revoked, mistyped, or from another Questarr instance.                                                                                                                    |
| `Questarr has no integration API at this address (404)` | Wrong address, or the server predates the integration API.                                                                                                                   |
| `stored API key could not be decrypted`                 | `config.json` was copied from another Windows account or machine. Reconnect.                                                                                                 |
| `Questarr is rate limiting this client (429)`           | Too many requests in a short window; retry shortly.                                                                                                                          |
| `a background sync is already running` (log only)       | A sync is in flight, so the new request was skipped. If the skipped request covered library changes made after the active sync started, run the sync again once it finishes. |

## Checks for contributors

`tests/RecentStops.Checks.ps1` runs scenario checks for the play-time hold-back markers (queue lock held by another process, fallback files, folding, startup cleanup, concurrent writers) against a temporary directory, outside Playnite:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\RecentStops.Checks.ps1
```

It exits with 1 when a check fails.
