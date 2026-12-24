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

Audio is relayed by Questarr, so your browser never connects to the music server directly.
The password or API key is stored encrypted. Files are played as they are, without transcoding, so
your browser must support the format.

## Spotify

Spotify is asked last, when neither the game folder nor the music server has the soundtrack. Set it up
under **Settings → Connections → Spotify**. Each Questarr user connects their own account.

You need:

- **Spotify Premium.** Playback in the browser does not work without it.
- **Your own app** on the [Spotify developer dashboard](https://developer.spotify.com/dashboard), with
  the Web API and Web Playback SDK ticked. Spotify limits such an app to **five users**, whom you list
  in the dashboard. No client secret is used.
- Questarr opened over **HTTPS**, or on `127.0.0.1`. Spotify refuses other redirect addresses, and
  browsers only play protected audio on a secure page. `localhost` is refused.

The refresh token is stored encrypted on the server. The browser receives short-lived access tokens,
which Spotify's player needs, and loads that player from `sdk.scdn.co` only when a game page shows Spotify tracks.
Album art and links come from Spotify. **Disconnect** deletes the stored account. Spotify's developer
terms apply to your app; among other things they forbid commercial use.

## YouTube

When neither the game folder nor the music server has a game's soundtrack, the game page lets you paste
a YouTube video or playlist link. Questarr keeps only the video and playlist ids, never requests the
link itself, and plays it in the visible `youtube-nocookie.com` player once you click. "Mixes" (links
whose list starts with `RD`) cannot be embedded, so only their video is kept, and a Mix link without a video
is refused. YouTube links are not part
of the radio or the mini-player.

## Tags

When a file in the game folder carries embedded tags, Questarr shows its title, artist and album, and
plays a folder in disc and track order if every file in it has a track number. What it reads is kept
in the database, so a file is only read again when its size or modification time changes. Cover art
embedded in files is not used.

## Switching it off, and hover preview

**Settings → Connections → Soundtracks** has two switches. **Enable soundtrack features** is on by default. Turning
it off hides the soundtrack section, the radio and the players, and stops Questarr asking for any
music. **Preview a
game's music when the mouse rests on its cover** (off by default) plays the game folder's soundtrack
quietly after a moment; it needs a mouse, so phones and tablets never preview, and browsers only
allow it once you have clicked somewhere on the page.

## Radio

The **Radio** button on the Library page shuffles soundtracks across your games. You can narrow it to
one status (Playing, Completed, Shelved, Owned) and one genre. It plays up to three tracks per game
in each batch and fetches the next batch before the queue runs out.

It uses the game folder first and the music server, when one is set up, for games without local
music. It only takes files from soundtrack folders. A game folder with no soundtrack folder is used
only when it holds 60 audio files or fewer in all, so that voice lines and sound effects stay off the
air. The radio does not use Spotify.
