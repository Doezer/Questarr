# RSS feeds

Open **Discover → RSS** to find releases from RSS feeds and match them to IGDB
games. Fresh installs include the FitGirl and DODI Repacks feeds (an existing install keeps its feeds;
add DODI with **Manage Feeds**). Use **Manage Feeds** to add your own feeds or to enable and
disable them.

Enabled feeds refresh shortly after Questarr starts and every hour. Choose
**Refresh Feeds** to fetch new releases immediately. Refreshing keeps your feed
configuration, and overlapping refresh requests share a run.

Choose a release to review its game match, or follow its article link to the
original source. Disabled feeds do not participate in refreshes.

## Magnet links

Each item keeps the first magnet link found in its content (FitGirl posts carry one or two). An item with a magnet link shows a **Magnet** button that sends it to your torrent downloader, linked to the matched library game when there is one. The button is disabled until a torrent downloader is set up. Only magnet links that start with the info-hash (`magnet:?xt=urn:btih:…`) are picked up.

## Direct-download feeds

Some feeds publish file-hoster links instead of torrents. In **Manage Feeds**, turn on **Items carry file-hoster download links** for such a feed (or **Extract download links** in the **Links** column of an existing one).

- Each item keeps the hoster links found in its content. Blog pages and hosts your debrid service cannot handle are dropped.
- An item that has links and is matched to a library game gets a button that opens **Add download links** with the links filled in. Your debrid downloader then fetches them and Questarr imports the files. See [Real-Debrid](REAL-DEBRID.md#direct-download-links).
- You need a Real-Debrid or AllDebrid downloader, or a TorBox downloader that fetches files to this server.
- If a feed keeps its title, link or hoster links in an unusual field, use the sliders button on the feed (**Map fields**). See [Direct downloads](DIRECT-DOWNLOADS.md#mapping-a-feeds-fields).
