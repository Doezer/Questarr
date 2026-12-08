# Questarr

![Questarr Logo](images/Questarr_Logo-nobg.png)

A video game management application inspired by the -Arr apps (Sonarr, Radarr, Prowlarr...) and GamezServer. Track and organize your video game collection with automated discovery and download management.

[![Library screenshot](images/Screenshots/library.png)](images/Screenshots/library.png)

[![Docker Pulls](https://img.shields.io/docker/pulls/doezer/questarr?logo=docker&logoColor=white)](https://hub.docker.com/r/doezer/questarr)
[![GHCR](https://img.shields.io/badge/ghcr.io-questarr-blue?logo=github&logoColor=white)](https://github.com/Doezer/Questarr/pkgs/container/questarr)
[![Artifact Hub](https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/questarr)](https://artifacthub.io/packages/search?repo=questarr)
[![License](https://img.shields.io/github/license/Doezer/Questarr)](https://github.com/Doezer/Questarr/blob/main/COPYING)
[![GitHub release](https://img.shields.io/github/v/release/Doezer/Questarr)](https://github.com/Doezer/Questarr/releases)
[![GitHub release date](https://img.shields.io/github/release-date/Doezer/Questarr)](https://github.com/Doezer/Questarr/releases)
[![GitHub last commit](https://img.shields.io/github/last-commit/Doezer/Questarr)](https://github.com/Doezer/Questarr/commits/main)

[![security rating](https://sonarcloud.io/api/project_badges/measure?project=Doezer_Questarr&metric=security_rating)](https://sonarcloud.io/summary/overall?id=Doezer_Questarr)
[![reliability rating](https://sonarcloud.io/api/project_badges/measure?project=Doezer_Questarr&metric=reliability_rating)](https://sonarcloud.io/summary/overall?id=Doezer_Questarr)
[![maintainability rating](https://sonarcloud.io/api/project_badges/measure?project=Doezer_Questarr&metric=sqale_rating)](https://sonarcloud.io/summary/overall?id=Doezer_Questarr)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/13450/baseline)](https://www.bestpractices.dev/projects/13450)
[![OpenSSF Best Practices Badge](https://www.bestpractices.dev/projects/13450/badge)](https://www.bestpractices.dev/projects/13450)
[![Secured by Snyk](https://img.shields.io/badge/secured%20by-Snyk-4C4A73?logo=snyk&logoColor=white)](https://snyk.io)

[![CI](https://github.com/Doezer/Questarr/actions/workflows/ci.yml/badge.svg)](https://github.com/Doezer/Questarr/actions/workflows/ci.yml)
[![Codecov](https://codecov.io/gh/Doezer/Questarr/branch/main/graph/badge.svg)](https://codecov.io/gh/Doezer/Questarr)
[![Code Scanning](https://github.com/Doezer/Questarr/actions/workflows/sast.yml/badge.svg)](https://github.com/Doezer/Questarr/security/code-scanning)
[![tests](https://img.shields.io/badge/tests-3200%2B%20passing-brightgreen)](https://github.com/Doezer/Questarr/actions/workflows/ci.yml)
[![Maintenance](https://img.shields.io/badge/Maintained%3F-yes-green.svg)](https://github.com/Doezer/Questarr/graphs/commit-activity)
[![CodeRabbit Pull Request Reviews](https://img.shields.io/coderabbit/prs/github/Doezer/Questarr?utm_source=oss&utm_medium=github&utm_campaign=Doezer%2FQuestarr&labelColor=171717&color=FF570A&link=https%3A%2F%2Fcoderabbit.ai&label=CodeRabbit+Reviews)](https://coderabbit.ai)

⭐ Star us on GitHub — your support motivates us a lot! 🙏😊

[![Discord](https://img.shields.io/badge/Discord-Join%20Us-7289da?logo=discord&logoColor=white)](https://discord.gg/STkp86wP9F)
[![Share](https://img.shields.io/badge/share-000000?logo=x&logoColor=white)](https://x.com/intent/tweet?text=Check%20out%20this%20project%20on%20GitHub:%20https://github.com/Doezer/Questarr%20%23gaming%20%23selfhosted)
[![Share](https://img.shields.io/badge/share-1877F2?logo=facebook&logoColor=white)](https://www.facebook.com/sharer/sharer.php?u=https://github.com/Doezer/Questarr)
[![Share](https://img.shields.io/badge/share-0A66C2?logo=linkedin&logoColor=white)](https://www.linkedin.com/sharing/share-offsite/?url=https://github.com/Doezer/Questarr)
[![Share](https://img.shields.io/badge/share-FF4500?logo=reddit&logoColor=white)](https://www.reddit.com/submit?title=Check%20out%20this%20project%20on%20GitHub:%20https://github.com/Doezer/Questarr)
[![Share](https://img.shields.io/badge/share-0088CC?logo=telegram&logoColor=white)](https://t.me/share/url?url=https://github.com/Doezer/Questarr&text=Check%20out%20this%20project%20on%20GitHub)
[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-Donate-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/doezer)

## Table of Contents

- [Questarr](#questarr)
  - [Table of Contents](#table-of-contents)
  - [List of features](#list-of-features)
  - [Installation](#installation)
  - [Screenshots](#screenshots)
  - [Release classification](#release-classification)
  - [Tech Stack](#tech-stack)
  - [Configuration](#configuration)
  - [Roadmap](#roadmap)
  - [Troubleshooting](#troubleshooting)
  - [Project Security \& Documentation](#project-security--documentation)
  - [Contributing](#contributing)
  - [License](#license)
  - [Acknowledgments](#acknowledgments)

## List of features

| Feature                     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Backlog management**      | Track game status, ratings, notes, and your play journal. Keep [personal screenshots](docs/PERSONAL_SCREENSHOTS.md) in each game’s Media gallery. Use [Backlog roulette](docs/BACKLOG_ROULETTE.md) to pick a game from Library or Playing. Group games into manual or smart **Collections**, label them with your own **tags**, log [play time](docs/PLAY_TIME.md), and follow your backlog burn-down and weekly and monthly backlog quests.                                                                |
| **Game Discovery**          | Browse IGDB, RSS, and xREL.to, manage ratings and visibility from game details, sync your Steam wishlist, get a **Recommended for You** row built from your own library, or discover games on disk with [Library Import](docs/LIBRARY_IMPORT.md).                                                                                                                                                                                                                                                           |
| **Search & Filter**         | Find games by genre, platform, and keyword, with automatic search until a release is found, plus release blacklisting, [release scoring](docs/API.md#release-scoring) with custom formats, optional auto-download of the best-scored release, FitGirl as a built-in search source, and preferred platforms. Settings → General → Platforms scopes the app to your chosen platforms, with optional filters to hide shelved/owned games and age-restricted or erotic content.                                 |
| **Download Management**     | Automate downloads and [library imports](docs/LIBRARY_IMPORT.md), with archive updates that preserve unrelated installed files, manual review, optional security scanning (extracted files included), an update policy with automatic upgrades for owned games, file-hoster links through Real-Debrid or TorBox, and experimental AI matching.                                                                                                                                                              |
| **Release Classification**  | A manually trained local machine-learning model tells the game from the patch, DLC, crack-only or demo release. The local model ships with Questarr and runs offline, no key needed. See [Release classification](#release-classification).                                                                                                                                                                                                                                                                 |
| **Real-time Notifications** | Choose in-app and [Apprise alerts](docs/NOTIFICATIONS.md) to know when a game is out, an auto-download has fired...                                                                                                                                                                                                                                                                                                                                                                                         |
| **Rich Game Metadata**      | Game details enriched with IGDB, Steam, PCGamingWiki, ProtonDB and NexusMods. See time to beat, trending mods and ratings.                                                                                                                                                                                                                                                                                                                                                                                  |
| **Statistics**              | Visualize collection statistics, play time, achievements and backlog burn-down, with Discord sharing support. 🚧                                                                                                                                                                                                                                                                                                                                                                                            |
| **Backup & restore**        | Scheduled and on-demand backups of the database and configuration, restored from the [Backups](docs/BACKUPS.md) page.                                                                                                                                                                                                                                                                                                                                                                                       |
| **Security Focused**        | Security first design, SSL support, and [OpenSSF certified](https://www.bestpractices.dev/projects/13450) — see [SECURITY.md](docs/SECURITY.md) for the full process.                                                                                                                                                                                                                                                                                                                                       |
| **Integrations**            | One-click install on UNRAID, ZimaOS, CasaOS, Umbrel and Cosmos Cloud, a Home Assistant add-on, a Windows installer, a Linux tarball with a systemd service, a macOS tarball with a launchd agent, and a Helm chart for Kubernetes, plus a [Playnite extension](extensions/playnite-questarr/README.md) to sync your library (Steam, GOG, Epic) and request games from the couch, achievement sync from Steam, RetroAchievements, PlayStation and Xbox, and signed [outbound webhooks](docs/WEBHOOKS.md). 🚧 |
| **Design**                  | Clean, minimalist, dark-first UI built with mobile usage in mind.                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### Supported Indexers/Downloaders

- Sync indexers from [Prowlarr](docs/INDEXERS.md).
- G4u.to: the site offers an API to VIP members, which can be used in Questarr.
- FitGirl is built in as a search source (repacks come with their magnet link), and the FitGirl and DODI Repacks [RSS feeds](docs/RSS.md) are added on fresh installs.
- Real-Debrid and TorBox also take file-hoster links (**Add download links**; TorBox needs **Fetch files to this server** turned on for this), see [Real-Debrid](docs/REAL-DEBRID.md#direct-download-links) and [TorBox](docs/TORBOX.md#direct-download-links).

| Indexers                   | Downloaders                                                                                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Torznab protocol (Torrent) | - qBittorent<br>- Transmission<br>- rTorrent<br>- Deluge<br>- Synology Download Station<br>- Real-Debrid ([docs](docs/REAL-DEBRID.md))<br>- TorBox ([docs](docs/TORBOX.md)) |
| Newznab protocol (Usenet)  | - Sabnzbd<br>- Nzbget                                                                                                                                                       |
| G4U.to                     | Same as Newznab                                                                                                                                                             |

## Installation

Docker is the easiest way to deploy Questarr with all dependencies included.
Since 1.5.0, native Windows installation is also supported via the [Windows installer](#windows-installer).
Questarr uses SQLite by default, with optional PostgreSQL support. Persist the
`data` volume to retain the SQLite database, configuration, and encryption keys.

**Supported architectures:** released Docker images are published for `linux/amd64` and `linux/arm64`, so Questarr runs on a Raspberry Pi 4/5 with a 64-bit OS, other 64-bit ARM SBCs, and ARM-based NAS boxes as well as on x86 hardware. Docker selects the right architecture automatically — the commands below are identical on every platform. (32-bit ARM, e.g. `armv7`/a 32-bit OS on Raspberry Pi 3 and earlier, is not supported. The [Home Assistant add-on](#home-assistant-add-on) is `amd64`-only.)

### Option 1: One-liner (Simplest but minimal)

```bash
docker run -d -p 5000:5000 -v ./data:/app/data --name questarr ghcr.io/doezer/questarr:latest
```

### Option 2: Docker Compose (more detailed)

1. **Use the [`docker-compose.yml`](https://github.com/Doezer/Questarr/blob/main/docker-compose.yml) file from the repo or create a minimal one:**

   ```yaml
   services:
     app:
       image: ghcr.io/doezer/questarr:latest
       ports:
         - "5000:5000"
       volumes:
         - ./data:/app/data
       environment:
         - SQLITE_DB_PATH=/app/data/sqlite.db
       restart: unless-stopped
   ```

2. **Start the application:**

   ```bash
   docker compose up -d
   ```

3. **Access the application:**
   Open your browser to `http://localhost:5000`

4. **Optional — use Postgres instead of SQLite:**

   Questarr uses SQLite by default and needs no database configuration. If you
   would rather run it against Postgres, use the bundled compose file:

   ```bash
   POSTGRES_PASSWORD=$(openssl rand -hex 32) docker compose -f docker-compose.postgres.yml up -d
   ```

   Keep whatever password you pick — the same value must be supplied on every
   restart, and it must be safe to embed in a connection URL (a hex string
   from `openssl rand -hex 32` always is).

   Switching an existing SQLite install to Postgres does not move your data —
   run `scripts/sqlite-to-pg.ts` to bring your library across. See
   [docs/DATABASE.md](docs/DATABASE.md).

### Windows (installer)

<details>
<summary><b>Install via the Windows installer (.exe)</b></summary>

Prefer running Questarr as a native Windows service instead of Docker? Download
`QuestarrSetup-<version>-windows-x64.exe` from the
[GitHub releases](https://github.com/Doezer/Questarr/releases), choosing a 1.5.0
or later release with the installer attached, and run it. The installer bundles Node.js, installs Questarr as a Windows service
(`Questarr.Service.exe`), and starts it automatically — open
`http://localhost:5000` once it finishes.

</details>

### Linux (tarball, systemd)

<details>
<summary><b>Install on any systemd-based Linux — no Docker, no Node.js to install</b></summary>

Each release from the version that ships it on carries `questarr-<version>-linux-x64.tar.gz`
and `questarr-<version>-linux-arm64.tar.gz` (with a `.sha256` file each) on the
[GitHub releases](https://github.com/Doezer/Questarr/releases) page. The archive bundles Node.js, so
only systemd and a recent distribution (glibc 2.35 or newer, for example Ubuntu 22.04 or Debian 12) are needed.

```bash
sha256sum -c questarr-<version>-linux-x64.tar.gz.sha256
tar -xzf questarr-<version>-linux-x64.tar.gz
cd questarr && sudo ./install.sh
```

The installer creates a `questarr` system user, puts the application in `/opt/questarr`, writes
`/opt/questarr/.env` once (port 5000, SQLite in `/opt/questarr/data`) and enables the `questarr`
service. Open `http://<host>:5000`. To update, extract the new archive and run `install.sh`
again: your `.env` and `data/` are kept. Logs: `journalctl -u questarr -f`. Set `QUESTARR_PORT` or
`QUESTARR_HOST` when running `install.sh` to change the defaults on first install.

The service runs as `questarr` with a hardened unit: the application files are owned by root and only
`/opt/questarr/data` is the only application path the service writes to by default. `ProtectSystem=full`
does not restrict other paths under `/opt`; writes there depend on Unix permissions. Your library and
download folders (for example under
`/mnt` or `/srv`) must be writable by the `questarr` user through normal filesystem permissions. Folders
under `/home` are read-only for the service; to allow them, run `sudo systemctl edit questarr`, add
`[Service]` followed by `ReadWritePaths=/path/to/library`, then `sudo systemctl restart questarr`.

For archive extraction and notifications, install `7zip`, `unrar` and `apprise` on the host if you use those features.

</details>

### macOS (tarball, launchd)

<details>
<summary><b>Install on a Mac — no Docker, no Node.js to install</b></summary>

Each release from the version that ships it on carries `questarr-<version>-macos-arm64.tar.gz` (Apple silicon)
and `questarr-<version>-macos-x64.tar.gz` (Intel) with a `.sha256` file each on the
[GitHub releases](https://github.com/Doezer/Questarr/releases) page. The archive bundles Node.js.

```bash
shasum -a 256 -c questarr-<version>-macos-arm64.tar.gz.sha256
tar -xzf questarr-<version>-macos-arm64.tar.gz
cd questarr && ./install.sh
```

The installer runs as your user (no `sudo`), puts the application and its data in
`~/Library/Application Support/Questarr`, writes a `.env` once (port 5000, listening on this Mac only) and starts a
launchd agent that runs Questarr at login. Open `http://localhost:5000`. To reach it from other devices, run the
installer with `QUESTARR_HOST=0.0.0.0` on first install, or edit `HOST` in the `.env`. To update, extract the new
archive and run `install.sh` again: your `.env` and `data/` are kept. Logs: `~/Library/Logs/Questarr/questarr.log`.
Run `./uninstall.sh` to remove the agent and the application files (your data stays).

The archives are not signed or notarized. If you download them in a browser, `install.sh` clears the macOS quarantine flag
on the extracted files; if Gatekeeper still blocks `node`, run `xattr -dr com.apple.quarantine questarr`. macOS may ask
once for permission to access folders such as Downloads or an external drive.

</details>

### Proxmox VE (LXC)

<details>
<summary><b>Deploy as a Proxmox LXC container — no Docker</b></summary>

Run this **on your Proxmox VE host**, as `root`, to create an LXC container with Questarr installed
and running as a `systemd` service:

```bash
bash -c "$(curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' https://raw.githubusercontent.com/Doezer/Questarr/main/scripts/proxmox/questarr-lxc.sh)"
```

The script picks the next free container ID, downloads a Debian template if needed, creates an
unprivileged container, builds Questarr from source, and prints the URL to open. Every prompt has a
default, so you can accept them all and be done in a few minutes.

Update later with `pct exec <ctid> -- update`.

See [docs/PROXMOX.md](docs/PROXMOX.md) for non-interactive installs, sizing guidance, configuration,
and troubleshooting.

</details>

### UNRAID

<details>
<summary><b>Install via Community Applications</b></summary>

Questarr is available in the Unraid **Apps** tab via Community Applications:

1. Open the **Apps** tab and search for **Questarr**, then click **Install**.
2. Set your **Data Path** (default `/mnt/user/appdata/questarr`), **PUID**/**PGID**, and ports (default `5000`
   HTTP, `9898` HTTPS if using it).
3. Optionally set **Library Path** to the same root your download client(s) write into (e.g.
   `/mnt/user/data`) if you want Questarr to move completed downloads into your game library. This host path
   is mounted at `/data` inside the container, so add a mapping under **Settings → Path Mappings** with
   **Local Path** set to `/data` and **Remote Path** set to the exact path your download client reports for
   that root. Leave Library Path blank if you manage imports manually.
4. Apply, then open `http://<unraid-host>:5000` to access the UI.

</details>

### ZimaOS

<details>
<summary><b>Install from the Questarr store</b></summary>

1. Open the **App Store** in ZimaOS and add a third-party store source (import a store link).
2. Paste this URL:
   `https://cdn.jsdelivr.net/gh/Doezer/questarr-zimaos-store@gh-pages/store.json`
3. Open the new store, pick **Questarr** and click **Install**. The web interface is on port `5000`.
4. Review the mounts — by default `/DATA/AppData/questarr` holds Questarr's data and
   `/DATA/Downloads` is mounted at `/data` so Questarr can import finished downloads. If you keep
   that second mount, add a matching entry under **Settings → Path Mappings**.

The store is maintained in [Doezer/questarr-zimaos-store](https://github.com/Doezer/questarr-zimaos-store).
On CasaOS (the predecessor of ZimaOS), use the legacy AppFile below instead.

</details>

### CasaOS (legacy)

<details>
<summary><b>Install via Custom Install (AppFile)</b></summary>

ZimaOS is the successor of CasaOS, and the ZimaOS store above is the maintained option. Use this AppFile only on a CasaOS install.

1. Open the **App Store** and click **Custom Install**.
2. Click the **import** icon (top right) and paste this URL:
   `https://raw.githubusercontent.com/Doezer/Questarr/main/casaos/docker-compose.yml`
3. Review the mounts — by default `/DATA/AppData/questarr` holds Questarr's data and
   `/DATA/Downloads` is mounted at `/data` so Questarr can import finished downloads. If you keep
   that second mount, add a matching entry under **Settings → Path Mappings**.
4. Click **Install**, then open Questarr from the CasaOS dashboard (port `5000`).

</details>

### Umbrel

<details>
<summary><b>Install via Community App Store</b></summary>

1. In umbrelOS, open the **App Store**.
2. Click the **⋮** menu (top right) → **Community App Stores**.
3. Add this repository URL: `https://github.com/Doezer/Questarr`
4. Open the **Doezer** store and install **Questarr** (app ID `doezer-questarr`), then open it from
   your dashboard (`http://umbrel.local:5000`).

</details>

### Cosmos Cloud

<details>
<summary><b>Install as a ServApp</b></summary>

1. Open **Market Place → Custom Install** (or **Servapps → Add**).
2. Paste this URL:
   `https://raw.githubusercontent.com/Doezer/Questarr/main/cosmos/questarr.cosmos-compose.json`
3. Fill in the install form: **Data folder**, optional **Library folder** (the root your download
   client writes into, mounted at `/data`), and `PUID`/`PGID`.
4. Install. Cosmos creates the route `questarr.<your-server-hostname>` and handles HTTPS for you.

</details>

### Kubernetes (Helm)

<details>
<summary><b>Install with the bundled Helm chart</b></summary>

A Helm chart lives in [`charts/questarr`](charts/questarr) and is published as an OCI chart on
GitHub Container Registry:

```bash
helm install questarr oci://ghcr.io/doezer/charts/questarr --namespace questarr --create-namespace
```

You can also install it from a clone with
`helm install questarr charts/questarr --namespace questarr --create-namespace`.

Then port-forward (or enable the Ingress) and open the UI:

```bash
kubectl port-forward -n questarr svc/questarr 5000:5000
```

Questarr keeps its state in a single SQLite database on a ReadWriteOnce volume, so the
chart never runs more than one replica. See [`charts/questarr/README.md`](charts/questarr/README.md)
for the full option reference — persistence, media mounts, secrets, Ingress and
subdirectory deployments.

</details>

### Home Assistant Add-on

<details>
<summary><b>Install as a Home Assistant add-on</b></summary>

You can install Questarr as a Home Assistant add-on from this repository:

1. In Home Assistant, open **Settings → Add-ons → Add-on Store**.
2. Click the menu (⋮) and choose **Repositories**.
3. Add this repository URL: `https://github.com/Doezer/Questarr`
4. Install the **Questarr** add-on and start it.
5. Open `http://<home-assistant-host>:5000` to access the UI.

</details>

All platform definitions live in the repository and share the same mounts and ports — see
[docs/HOME_SERVER_APPS.md](docs/HOME_SERVER_APPS.md) for details.

## Screenshots

<details closed>
<summary><b>👀 See the app in action</b></summary>

### Library

Your central hub for recent activity, collection overview and downloading available games. Manage your owned and wanted games.

<a href="images/Screenshots/library.png"><img src="images/Screenshots/library.png" /></a>

<p float="left">
  <a href="images/Screenshots/game_details.png"><img src="images/Screenshots/game_details.png" width="49%" /></a>
  <a href="images/Screenshots/download_modal.png"><img src="images/Screenshots/download_modal.png" width="49%" /></a>
</p>

### Wishlist & Release calendar

Manage your wanted games and when they release.

<p float="left">
  <a href="images/Screenshots/wishlist.png"><img src="images/Screenshots/wishlist.png" width="49%" /></a>
  <a href="images/Screenshots/calendar.png"><img src="images/Screenshots/calendar.png" width="49%" /></a>
</p>

### Discover Games

Browse and find new games to add to your collection. Download from a game’s details to add it as Wanted and send a release to your downloader.

<a href="images/Screenshots/discover.png"><img src="images/Screenshots/discover.png" /></a>

#### RSS & xRel.to feeds

Discover releases through [RSS feeds](docs/RSS.md) and xREL.to, with IGDB matching.

<p float="left">
  <a href="images/Screenshots/rss.png"><img src="images/Screenshots/rss.png" width="49%" /></a>
  <a href="images/Screenshots/xrelto.png"><img src="images/Screenshots/xrelto.png" width="49%" /></a>
</p>

### Downloads Queue

Monitor your downloaders' active downloads and history.

<a href="images/Screenshots/downloads.png"><img src="images/Screenshots/downloads.png" /></a>

### Statistics

Check out your library statistics.

<a href="images/Screenshots/stats.png"><img src="images/Screenshots/stats.png" /></a>

### Settings

Configure indexers, downloaders, and application preferences.

<p float="left">
  <a href="images/Screenshots/indexers.png"><img src="images/Screenshots/indexers.png" width="49%" /></a>
  <a href="images/Screenshots/downloaders.png"><img src="images/Screenshots/downloaders.png" width="49%" /></a>
</p>

<a href="images/Screenshots/settings.png"><img src="images/Screenshots/settings.png" /></a>

</details>

## Release classification

**Smart release filtering, built in and free.** Questarr recognizes patches, DLC, full games and non-game files (software, movies, soundtracks) right on your server, before anything is downloaded. No account, no API key, nothing leaves your network. Unsure cases can optionally be double-checked by a cloud model, and you stay in control: anything classified as a patch, DLC or non-game file is held for your review instead of being downloaded blindly (you can also hold releases the classifier cannot decide on).

Indexers return a lot of look-alikes: the game, a day-one patch, a DLC, a crack-only folder, a demo, a soundtrack. A fixed list of keywords cannot tell them apart reliably, because release names are inconsistent and the same words mean different things in different titles. Questarr classifies each release with a small machine-learning model and holds back the ones that are probably not the full game.

**What you get**

- **Fewer wrong grabs.** Before the automatic search sends a release to your download client, patches, DLC, expansions, crack-only releases, demos, soundtracks and other extras are held for your review instead of being downloaded.
- **Works offline.** The second layer is a local model (tf-idf with logistic regression) that runs on your machine. No account, no API key, and release names are not sent anywhere.
- **Learns from names, not only keywords.** It weighs the whole release name, so it handles spellings and group conventions that a hand-written rule list misses.
- **Optional cloud model.** In `hybrid` mode, the TypeSafe cloud model only receives the releases the rules and the local model could not settle (or all unsettled releases, if the local model cannot be loaded). In `cloud` mode it handles them without the local model. Use `local` mode to keep release names on your server.
- **Gets better with your input.** Optional active learning keeps the releases the classifier was unsure about so you can verify them in Settings and export the confirmed labels as CSV. Nothing is retrained automatically, a cloud suggestion is never stored as a verified label, and the labels and matches you provide stay on your server and are never sent to the cloud model. They are not sent anywhere else either, unless you tick **Share my verified labels automatically** in the review card (off by default, with a preview of the exact rows).

**How it works**

1. Fast rules catch the obvious cases.
2. The local model decides when it is confident enough (threshold 70% by default).
3. Only what is left can go to the cloud model, if you enabled it.

The local model is bundled with Questarr (including the Docker image), so it works out of the box. To use your own, place a `release-classifier.json` in `<database folder>/models/` or point `CLASSIFIER_MODEL_PATH` at it; it takes priority over the bundled one (see [The local model](docs/RELEASE_CLASSIFICATION.md)). If no model can be loaded, only the rules run locally, and `hybrid` sends every release the rules cannot settle to the cloud model, if one is configured.

Choose the mode in **Settings → Release classification**: `hybrid` (default), `local` (never leaves your machine) or `cloud`. The same card controls the confidence threshold, holding unclassified releases, and active learning. An environment variable, when set, wins over the saved setting and locks the field. The same pipeline types the manual search results and decides the automatic-download hold, so a release gets one type everywhere.

Details, environment variables and the dataset are in [docs/RELEASE_CLASSIFICATION.md](docs/RELEASE_CLASSIFICATION.md).

## Tech Stack

![React](https://img.shields.io/badge/React-20232A?style=flat&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=flat&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat&logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=flat&logo=tailwind-css&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-43853D?style=flat&logo=node.js&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-07405E?style=flat&logo=sqlite&logoColor=white)
[![Node.js](https://img.shields.io/badge/Node.js-22.19%2B-339933?logo=node.js&logoColor=white)](package.json)
[![language](https://img.shields.io/badge/language-TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![OS](https://img.shields.io/badge/OS-linux%2C%20windows%2C%20macOS-0078D4)](#installation)
[![CPU](https://img.shields.io/badge/CPU-amd64%2C%20arm64-FF8C00)](#installation)

- **APIs**: IGDB (game metadata), Torznab/Newznab (indexer search), PCGamingWiki, NexusMods, xREL.to
- **AIs usage**:
  - Claude and Github Copilot are used for AI-Assisted coding, internal code reviews, PR cleanup. Eventually automated coding and troubleshooting for small tasks and bug reports.
  - Gemini & Codex are used for automated code reviews, and brainstorming from time to time (as well as Perplexity for this usage).
  - Google Jules is used for light periodical refactoring.

## Configuration

1. **First-time setup:**

- Create your admin account
- Configure the IGDB credentials

Once logged-in:

- Configure indexers
- Add downloaders
- Add games!

See [Configuration on the Wiki](https://github.com/Doezer/Questarr/wiki/Configuring-the-application#configure-app-behavior-in-settings--general) for more detailed info.

<details>
<summary><b>Getting IGDB API Credentials</b></summary>

IGDB provides game metadata (covers, descriptions, ratings, release dates, etc.).

1. Go to [Twitch Developer Console](https://dev.twitch.tv/console)
2. Log in with your Twitch account (create one if needed)
3. Click "Register Your Application"
4. Fill in:
   - **Name**: Questarr (or any name)
   - **OAuth Redirect URLs**: `http://localhost` (not used, but required)
   - **Category**: Application Integration
5. Click "Create"
6. Copy your **Client ID** and **Client Secret**
7. Add them to your `.env` file

</details>

<details>
<summary><b>Upgrading from v1.0 (PostgreSQL)</b></summary>

If you are upgrading from an older version that used PostgreSQL, you need to migrate your data.

The migration tooling was removed in v1.5.0 and is now run from the archived
**v1.4.2** release. Follow [docs/MIGRATION.md](docs/MIGRATION.md), which inlines
the pinned compose file and links the sources by tag permalink.

> This is only for **pre-v1.1 PostgreSQL** installations. Running Questarr _on_
> PostgreSQL as an opt-in backend is a separate feature — see
> `docs/DATABASE.md`.

See [docs/MIGRATION.md](docs/MIGRATION.md) for more details.

</details>

<details>
<summary><b>Advanced usage</b></summary>

### Docker compose

This is mainly for users who want the latest commit (e.g when trying out fixes for an issue) or contributing users.

1. **Clone the repository:**

```bash
git clone https://github.com/Doezer/Questarr.git
cd Questarr
```

1. **Configure the application:**
   Edit `docker-compose.yml` directly if you need to setup a specific environment.

1. **Build and start the containers:**

```bash
docker-compose up -d
```

1. **Access the application:**
   Open your browser to `http://localhost:5000`

### Update to latest version for Docker

Your database content will be kept.

```bash
git pull
docker-compose down
docker-compose build --no-cache
docker-compose up -d
```

### Reverse proxy / subdirectory deployment

Want to serve Questarr from a path like `https://xxx.domain.com/Questarr`
instead of its own subdomain? Set `QUESTARR_BASE_PATH=/Questarr` on the
container (or in `.env` for npm installs) and point your reverse proxy at it
— no rebuild required. See [docs/REVERSE_PROXY.md](docs/REVERSE_PROXY.md) for
full setup instructions (nginx, Traefik, Caddy).

Behind any reverse proxy, also set `TRUST_PROXY=1` so rate limits see real
client IPs (see the same doc).

</details>

## Roadmap

Based on the [Product Requirements Document](docs/PRD.md), here is the release status and remaining work, in priority order:

- ✅ **P0 — Post-Processing Pipeline** : Move/copy completed downloads to a destination path, extract archives — closing the "set it and forget it" loop.
- ✅ **P1 — Smart Game Backlog**: Installed-version tracking, update filtering, an update policy and automatic upgrades of owned games shipped.
- ✅ **P2 — Direct Download Support**: Real-Debrid and TorBox are downloader options (torrents and file-hoster links), no seeding required.
- **P3 — External Library Sync**: ✅ Manual [owned Steam library import](docs/STEAM_LIBRARY.md) and local filesystem scans shipped, and the Playnite extension imports your GOG and Epic libraries; periodic owned-library reconciliation remains planned.
- **P4 — Integrations with External Tools**: ✅ Playnite extension shipped (library sync, request-to-download); ✅ RomM shipped (platform folders, rescan, ownership sync); signed [outbound webhooks](docs/WEBHOOKS.md) shipped for anything not explicitly supported, and a [Gameyfin setup guide](docs/GAMEYFIN.md) shows how to present the imported games there.
- ✅ **P5 — Indexer Page Links**: A "View on indexer" link on search results and downloads.
- ✅ **P6 — PostgreSQL Support**: PostgreSQL is available as an optional backend, with SQLite remaining the zero-config default.

**Ongoing:** mobile responsiveness, search UX, performance, and security improvements.

See the full [PRD](docs/PRD.md) for problem statements, detailed scope, and non-goals.

## Troubleshooting

See [Troubleshooting on the Wiki](https://github.com/Doezer/Questarr/wiki/Troubleshooting)

If you run into an issue, go to the **Logs** page and click **Send Logs** before reporting it — it makes diagnosing the problem much easier.

### Getting Help

- **Issues**: [GitHub Issues](https://github.com/Doezer/Questarr/issues)
- **Discussions**: [GitHub Discussions](https://github.com/Doezer/Questarr/discussions)
- **Discord**: [Join our Server](https://discord.gg/STkp86wP9F)

## Project Security & Documentation

- Start with [docs/GITHUB_DOCUMENTATION.md](docs/GITHUB_DOCUMENTATION.md) for the canonical documentation map.

## Star History

<a href="https://www.star-history.com/?repos=doezer%2Fquestarr&type=timeline&logscale=&releases=&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=doezer/questarr&type=timeline&theme=dark&logscale&legend=bottom-right" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=doezer/questarr&type=timeline&logscale&legend=bottom-right" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=doezer/questarr&type=timeline&logscale&legend=bottom-right" />
 </picture>
</a>

## Contributing

- See [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) for guidelines on how to contribute to this project.
- See [MAINTAINERS.md](docs/MAINTAINERS.md) for the current list of project members with access to sensitive resources.

### Contributors

<a href="https://github.com/Doezer/Questarr/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=Doezer/Questarr" />
</a>

Made with [contrib.rocks](https://contrib.rocks).

## Legal Disclaimer

Questarr is a self-hosted game manager designed solely for organizing, tracking, and automating game libraries using user-provided data and metadata APIs (such as IGDB). Questarr does not host, distribute, or provide any copyrighted game content, ROMs, or download links. It is a technology-neutral tool: any indexers, download clients, or sources you configure are chosen and operated entirely by you. You are solely responsible for ensuring that your use of Questarr, and any content you access or download through third-party services you configure, complies with all applicable laws and the terms of service of those third parties.

## License

GPL-3.0-only - see [COPYING](COPYING) for the full license text.

## Acknowledgments

- Inspired by [Sonarr](https://sonarr.tv/) and [GamezServer](https://github.com/05sonicblue/GamezServer)
- Game metadata powered by [IGDB API](https://www.igdb.com/)
- UI components from [shadcn/ui](https://ui.shadcn.com/)
- Security scanning supported by [Snyk](https://snyk.io) through the Snyk Open Source program
- AI code reviews by [CodeRabbit](https://coderabbit.ai), free for open source
- This project is tested with BrowserStack
