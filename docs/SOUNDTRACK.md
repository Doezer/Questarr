# Soundtracks

A game's page has a **Soundtrack** section with a mini-player that keeps playing while you browse.

## Files in the game folder

Audio files (mp3, flac, ogg, opus, m4a, wav) inside the game's library folder are listed
automatically. Folders named Soundtrack, OST, Music, BGM or Audio are preferred. The folder must be
inside your library root.

## From a music server

When the game folder has no soundtrack, Questarr can play it from your own server: Navidrome or
another Subsonic-compatible server, or Jellyfin. Set it up in **Settings → Connections → Music
server**.

| Server type         | What you need                                        |
| ------------------- | ---------------------------------------------------- |
| Navidrome, Subsonic | URL, username and password                           |
| Jellyfin            | URL and an API key (Dashboard → Advanced → API Keys) |

An album is picked automatically only when its name is the game's title, apart from wording such as
"Original Soundtrack". Otherwise use **Choose album** on the game page; the choice is remembered for
that game and that server.

Audio is relayed by Questarr, so your browser never receives the server's address or credentials.
The password or API key is stored encrypted. Files are played as they are, without transcoding, so
your browser must support the format.
