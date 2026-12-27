# TorBox

Questarr can use [TorBox](https://torbox.app/) as a downloader. TorBox fetches the torrent on its servers, so nothing is downloaded from peers on your machine.

> **Not tested against a real account yet.** The integration follows TorBox's published API, which does not describe every answer in detail, so please report anything odd.

## Setup

1. Create an API key in your TorBox account settings.
2. Go to **Downloaders → Add Downloader** and choose **TorBox**.
3. Paste the key in **API key**. It is stored encrypted on the server and never sent back to the browser.
4. Choose how finished files are delivered (see below).
5. Press **Test connection**, then save.

## Link-only or local copy

**Link-only** (default): finished downloads stay on TorBox and nothing is copied or imported. On the **Downloads** page, a finished download shows **Copy link** and **Download** buttons. The link is requested when you press the button, because TorBox links are short-lived. It points to the file, or to a zip when the torrent holds several files.

**Local copy**: turn on **Fetch files to this server** and set a **Staging Path**, a local folder (inside the container if you use Docker) with enough room for the files. Questarr copies each torrent into `<staging>/<torrent id>/` and imports it like any other download. A download counts as complete only once every file is on disk.

## Options

Set these in the downloader's edit dialog:

- **Cached torrents only**: TorBox refuses a torrent it would have to fetch from peers.
- **Allow private tracker torrents** (off by default): Questarr refuses to send a private torrent to TorBox, because that can get your tracker account banned. It can only check `.torrent` files; magnet links carry no such flag.
- **Seeding**: account default, auto, always or never.

For a `.torrent` link, Questarr fetches the file itself and uploads it, so TorBox does not see your indexer or Prowlarr URL. If that link redirects to a magnet, the magnet is sent to TorBox as it is, and it can contain tracker URLs. Common TorBox errors (not cached, active download limit, torrent too large for your plan) are shown in plain words.

## Direct-download links

With **Fetch files to this server** on, TorBox can also fetch file-hoster links. Use **Add download links** on a game, or the **links** button on an RSS item, exactly as described for [Real-Debrid](REAL-DEBRID.md#direct-download-links). A link-only TorBox downloader cannot take hoster links.

With several debrid downloaders enabled, each link goes to the first one (by downloader priority) that supports its host, and the dialog shows which provider will take each link. A link no provider supports goes to the first one, which reports its own error. A link that fails during the download is not retried with another provider. Folder links and DLC, CCF and RSDF containers need Real-Debrid.

## Usenet (NZB)

A TorBox downloader also takes NZBs, so a usenet release picked from search or a game's download dialog can go to TorBox as well as to SABnzbd or NZBGet. Questarr downloads the NZB itself (it must be a valid NZB, at most 25 MB) and uploads it, so TorBox never sees your indexer URL or API key. The "Cached torrents only" option also applies to NZBs: an uncached NZB is refused while it is on.

Usenet downloads are tracked as `nzb<id>`. With **Fetch files to this server** on, the finished files are copied to the staging path and imported like a torrent. In link-only mode they stay on TorBox and are exposed as a download link, with no import. On the Downloads page a finished link-only download says so: the files are ready at TorBox and Questarr does not save them for you; you fetch them with **Download** or **Copy link**. "Completed" here means available, not fetched, so the installed version does not change. An archive password is only passed along when the request carries one: the search dialog lets you enter one, the game download dialog does not send one.

This needs a TorBox plan with usenet access. Without it, torrents keep working and usenet adds fail with TorBox's own message.

## Good to know

- Magnet links and `.torrent` URLs both work. If TorBox would only queue a torrent (active download limit), Questarr reports the add as failed instead of waiting.
- Only torrents Questarr added are tracked. Other torrents in your TorBox account are left alone.
- Pause and resume are not available.
- With a local copy, a failed copy is retried with a growing delay and shows an error after five attempts.
- With a local copy and "auto delete" on, a successful import removes the torrent from TorBox and deletes the staged copy (Copy and Move transfer modes only, not Hardlink). Otherwise the staged folder stays until you choose **Remove & Delete Files** on the download.
