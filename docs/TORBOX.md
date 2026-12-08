# TorBox

Questarr can use [TorBox](https://torbox.app/) as a torrent downloader. TorBox fetches the torrent
on its servers. By default the finished files stay on TorBox and Questarr only hands you a link
(see [Link-only or local copy](#link-only-or-local-copy)). With **Fetch files to this server** on,
Questarr instead copies the finished files to a local **staging folder** and runs the normal import
pipeline on them. It works the same way as [Real-Debrid](REAL-DEBRID.md) and shares its staging
code.

> **Not tested against a real account yet.** The calls follow TorBox's published OpenAPI
> document, but it does not describe the answers in detail (torrent fields, status values), so
> those parts were written defensively. Please report anything odd.

## Setup

1. Create an API key in your TorBox account settings.
2. **Downloaders → Add Downloader**, type **TorBox**.
3. Paste the key in **API key**. It is stored encrypted on the server and never sent back to the
   browser.
4. Choose how finished files are delivered with **Fetch files to this server** (see below).
   If it is on, set the **Staging Path**: a local folder (inside the container if you use Docker)
   with enough room for the files. Each torrent is copied into `<staging>/<torrent id>/`.
5. Press **Test connection**, then save.

## Link-only or local copy

TorBox downloaders use **link-only** mode by default (**Fetch files to this server** off):
finished downloads stay on TorBox, nothing is copied or imported, and no staging folder is needed.
On the **Downloads** page a finished TorBox download shows **Copy link** and **Download**
buttons. The link is requested when you press the button because TorBox links are short-lived:
one file's direct link, or a zip when the torrent holds several files.

Turn **Fetch files to this server** on to copy the files to the staging folder and import them like
any other download, as described below. A downloader without an explicit choice is link-only.

## Options

Set these in the downloader's edit dialog (stored in the downloader's settings):

- **Cached torrents only**: sends `add_only_if_cached`, so TorBox refuses a torrent it would have
  to fetch from peers. The refusal is shown as a clear message in Questarr.
- **Allow private tracker torrents** (off by default): Questarr reads the `private` flag of the
  `.torrent` file it fetched and refuses to send a private torrent (or a file it cannot read) to TorBox, because that can get
  your tracker account banned. Magnet links carry no such flag and cannot be checked.
- **Seeding**: account default, auto, always seed or never seed (TorBox's `seed` 1, 2 or 3).

Questarr downloads the `.torrent` file itself and uploads it, so TorBox never sees your indexer or
Prowlarr URL. Common TorBox errors (not cached, active download limit, torrent too large for the
plan) are shown in plain words.

## Direct-download links

TorBox can also fetch file-hoster links. With **Fetch files to this server** on, the **Add download
links** dialog and the RSS **links** button work with a TorBox downloader, in the same way as with
[Real-Debrid](REAL-DEBRID.md#direct-download-links): TorBox fetches the links, then Questarr copies
the files to the staging folder and imports them. A link-only TorBox downloader cannot take
hoster links.

With more than one debrid downloader enabled, each link goes to the first one (by downloader
priority) that supports its host (Real-Debrid via its link check, TorBox via its hoster list), and
the check result shows which provider will take each link. A link no service supports goes to the
first provider, which reports its own error. If a link fails at download time, Questarr does not
retry it with another provider. Folder links and DLC, CCF and RSDF containers still need Real-Debrid.

## How it behaves

- A torrent shows as downloading while TorBox fetches it. It is reported as completed once TorBox
  has the files; in link-only mode that is the end of it, and nothing is copied or imported.
  With **Fetch files to this server** on, the second half of the progress bar is the local copy,
  and the download completes only once every file is on disk, so nothing is imported half-copied.
- Magnet links and `.torrent` URLs are both supported. If TorBox would only queue the torrent
  (active download limit), the add is reported as failed instead of waiting silently.
- Only torrents Questarr added are tracked. Other torrents in your TorBox account are left alone.
- Pause and resume are not available.
- With **Fetch files to this server** on: after a successful import with "auto delete" enabled, the
  torrent is removed from TorBox and the staged copy is deleted. This only applies to the Copy and
  Move transfer modes, not Hardlink. Otherwise the staged folder stays until you choose
  **Remove & Delete Files** on the download (**Remove Download** keeps it).
- With **Fetch files to this server** on: a failed copy is retried with a growing delay; after five
  attempts the download shows an error.
- With **Fetch files to this server** on: download links are requested file by file when the copy
  starts, so they never expire unused.

## Not included

- Usenet downloads through TorBox.
