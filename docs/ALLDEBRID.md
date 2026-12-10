# AllDebrid

Questarr can use [AllDebrid](https://alldebrid.com/) to fetch **file-hoster (direct-download)
links**: the 1fichier, Rapidgator, Mediafire... links you paste on a game or that a
[direct-download feed](DIRECT-DOWNLOADS.md) carries. AllDebrid unlocks each link, Questarr copies
the result into a local **staging folder** and runs the normal import pipeline on it. It shares its
staging code with [Real-Debrid](REAL-DEBRID.md) and [TorBox](TORBOX.md).

AllDebrid in Questarr handles hoster links only. Torrents and magnets are not sent to it: use
Real-Debrid, TorBox or a torrent client for those.

> **Not tested against a real account.** The calls follow AllDebrid's public API documentation
> (`link/infos`, `link/unlock`, `link/delayed`, `user`) and are covered by mocked tests only.
> Please report anything odd.

## Setup

1. Create an API key in your AllDebrid account (**My account → API keys**).
2. **Downloaders → Add Downloader**, type **AllDebrid (file-hoster links)**.
3. Paste the key in **API key**. It is stored encrypted on the server and never sent back to the
   browser.
4. Set the **Staging Path**: a local folder (inside the container if you use Docker) with room for
   the files. Each job is copied into `<staging>/<job id>/`.
5. Press **Test connection**: the account must be premium. Then save.

## How it behaves

- **Check** asks `link/infos` for the whole list at once: supported or not, alive or dead, file
  name and size. Nothing is unlocked or downloaded by a check.
- Each link is then unlocked one at a time (about 8 requests a second, inside AllDebrid's limit of
  12 per second and 600 per minute). Files AllDebrid has to prepare first are waited for.
- With several debrid services, each link goes to the first service whose host list supports it
  (priority order), and the check dialog shows which one.
- A part that cannot be fetched stops the job with a message naming the part; the job is retried
  a few times with a growing delay.
- When AllDebrid reports that its own traffic limit for a hoster is reached
  (`LINK_HOST_LIMIT_REACHED`), the job pauses and tries again in an hour. This does not use up a
  retry.
- Link containers (DLC, CCF, RSDF) and hoster folders are not unpacked by AllDebrid in Questarr:
  they need a Real-Debrid downloader.

See [Direct downloads](DIRECT-DOWNLOADS.md) for daily traffic caps per hoster.
