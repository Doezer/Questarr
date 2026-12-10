# Direct downloads (file-hoster links)

Questarr ships no source of links. It hands links **you** supply (pasted, from a DLC container
file, or from an RSS/Atom feed you add) to a debrid service and imports the result. Supported
services: [Real-Debrid](REAL-DEBRID.md), [TorBox](TORBOX.md) (with "Fetch files to this server" on)
and [AllDebrid](ALLDEBRID.md).

## Mapping a feed's fields

Feeds do not all put the same data in the same place. In **RSS → Manage Feeds**, the sliders
button on a feed opens **Map fields**:

1. Questarr reads the feed once (nothing is stored) and lists every field its items expose,
   including custom elements such as `<downloads>`.
2. Pick the field that holds the **title**, the **link** of the post, and, for direct-download
   feeds, the field to scan for **hoster links** ("Any text field" scans content, description and
   summary).
3. The preview shows what the first items would become: their title, link and how many hoster
   links were found. Items missing a title or link are flagged because they would be skipped.
4. Save. The mapping applies from the next refresh; items already stored are kept as they are.
   **Reset to default** goes back to `title` / `link` / any text field.

## Daily traffic caps per hoster

Some debrid plans limit how much you can fetch from one hoster per day. In a debrid downloader's
edit dialog, **Daily traffic caps per hoster** lets you give each hoster domain a limit in
gigabytes per day (for example `rapidgator.net`, 20 GB).

- Questarr counts the bytes it fetches from each capped hoster per downloader and per day (UTC).
  A subdomain counts toward its domain. Parts already on disk from an earlier attempt are not
  counted twice.
- Before a part is fetched, its size is checked against what is left. If it does not fit, the job
  **pauses** (it is not failed and does not use up a retry) and continues after 00:00 UTC. The
  first part of a day is always let through, even one larger than the whole cap.
- With several debrid services, a link whose hoster is out of traffic on one service goes to the
  next one that supports it. The check dialog shows the reason when no service can take it.
- The caps are your own limits: Questarr does not read the plan's real quota. AllDebrid's own
  hoster-limit error pauses the job separately (see [AllDebrid](ALLDEBRID.md)).
