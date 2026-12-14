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

- [What Questarr does](#what-questarr-does)
- [Install](#install)
- [Screenshots](#screenshots)
- [Release classification](#release-classification)
- [Tech Stack](#tech-stack)
- [Roadmap](#roadmap)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

## What Questarr does

- **Track your backlog**: status, ratings, notes and a play journal for every game, plus collections, your own tags, [personal screenshots](docs/PERSONAL_SCREENSHOTS.md), [play time](docs/PLAY_TIME.md) with backlog burn-down, [Backlog roulette](docs/BACKLOG_ROULETTE.md) and weekly and monthly quests.
- **Discover games**: browse IGDB, [RSS feeds](docs/RSS.md) (FitGirl and DODI included) and xREL.to, import your Steam wishlist and [library](docs/STEAM_LIBRARY.md), get [**Recommended for You**](docs/DISCOVER.md) picks, or find games already on disk with [Library Import](docs/LIBRARY_IMPORT.md).
- **Find and download releases**: search your Torznab/Newznab indexers (or sync them from [Prowlarr](docs/INDEXERS.md)), score releases, auto-search until one appears, send it to your download client, and import the result into your library. Owned games can [upgrade themselves](docs/UPDATES.md) when a newer version is released.
- **Use debrid services**: [Real-Debrid](docs/REAL-DEBRID.md) and [TorBox](docs/TORBOX.md) work as downloaders, and both accept file-hoster links. [AllDebrid](docs/ALLDEBRID.md) handles file-hoster links only.
- **Skip the wrong files**: a [classifier](#release-classification) (a local model by default; the mode is your choice) tells the game from patches, DLC, demos and extras before anything downloads.
- **Stay informed**: in-app and [Apprise](docs/NOTIFICATIONS.md) notifications, and signed [outbound webhooks](docs/WEBHOOKS.md) for your own automation. A [setup wizard and Diagnostics page](docs/DIAGNOSTICS.md) help when something is misconfigured.
- **Connect your accounts**: Steam, Playnite (Steam, GOG and Epic libraries), RomM, and achievements from Steam, RetroAchievements, PlayStation and Xbox. See the [Playnite extension](extensions/playnite-questarr/README.md).
- **Keep it safe**: [security-first design](docs/SECURITY.md) ([OpenSSF certified](https://www.bestpractices.dev/projects/13450)), HTTPS support, encrypted credentials and built-in [backups](docs/BACKUPS.md).
- **Use it on your phone**: a dark-first interface designed for mobile as well as desktop.

### Works with

| Indexers                                                                           | Download clients                                                                                                                         |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Torznab (torrents), FitGirl (built in)                                             | qBittorrent, Transmission, rTorrent, Deluge, Synology Download Station, [Real-Debrid](docs/REAL-DEBRID.md), [TorBox](docs/TORBOX.md)     |
| Newznab (Usenet), G4U.to (VIP API)                                                 | SABnzbd, NZBGet                                                                                                                          |
| [Direct-download RSS feeds](docs/RSS.md#direct-download-feeds) (file-hoster links) | [Real-Debrid](docs/REAL-DEBRID.md#direct-download-links), [TorBox](docs/TORBOX.md#direct-download-links), [AllDebrid](docs/ALLDEBRID.md) |

## Install

The quickest way is Docker. Keep the `data` folder: it holds your database and settings.

```bash
docker run -d -p 5000:5000 -v ./data:/app/data --name questarr ghcr.io/doezer/questarr:latest
```

Then open `http://localhost:5000`, create your account and follow the [getting started guide](docs/QUICKSTART.md).

**Other ways to install**: Docker Compose, a Windows installer, Linux and macOS tarballs, Proxmox, Unraid, TrueNAS, ZimaOS, CasaOS, Umbrel, Cosmos Cloud, Kubernetes (Helm) and Home Assistant are all covered in [Install Questarr](docs/INSTALLATION.md). Docker images run on `amd64` and `arm64` (including Raspberry Pi 4 and 5).

**Install with an AI agent**: paste this into an agent that runs on your server (Claude Code, Codex, Gemini CLI...). It asks you a few questions, reuses your reverse proxy and download client, and does the setup. See [Install with an AI agent](docs/AGENT_INSTALL.md).

```text
Read https://raw.githubusercontent.com/Doezer/Questarr/main/docs/AGENT_INSTALL.md and follow it to install and configure Questarr on this machine. Ask me before each decision and before anything that changes my system.
```

**Reverse proxy**: to serve Questarr from a path such as `https://example.com/Questarr`, or behind nginx, Traefik or Caddy, see [Reverse proxy](docs/REVERSE_PROXY.md).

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

Indexers return a lot of look-alikes: the game, a day-one patch, a DLC, a crack-only folder, a demo, a soundtrack. Questarr tells them apart on your server with a small local model, before anything is downloaded. In `local` mode it needs no account or key, works offline and does not send release names to a cloud model. Cloud suggestions and label sharing are opt-in and off by default.

- Releases it classifies as patches, DLC, demos, soundtracks or other extras are held for your review instead of being downloaded automatically (you can still send one to your downloader by hand), except that an automatic upgrade can still pick a patch. A release it cannot classify goes through unless you choose to hold those too, and with a cloud model a release whose file size looks implausible is held as well (the hold-unknown setting applies in `local` and `hybrid` modes, and a classifier failure can still let a release through).
- An optional cloud model can double-check the cases the local model is unsure about. Choose the mode in **Settings → Release Scoring**: `hybrid` (default), `local` (classification runs on your server) or `cloud`. With a TypeSafe key, `hybrid` sends release names the local model cannot settle to the cloud model.
- You can verify the cases it was unsure about and export your labels. Nothing is retrained or shared unless you choose to share it.

Details, environment variables and the dataset are in [Release classification](docs/RELEASE_CLASSIFICATION.md).

## Tech Stack

![React](https://img.shields.io/badge/React-20232A?style=flat&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=flat&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat&logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=flat&logo=tailwind-css&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-43853D?style=flat&logo=node.js&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-07405E?style=flat&logo=sqlite&logoColor=white)
[![Node.js](https://img.shields.io/badge/Node.js-22.19%2B-339933?logo=node.js&logoColor=white)](package.json)
[![language](https://img.shields.io/badge/language-TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![OS](https://img.shields.io/badge/OS-linux%2C%20windows%2C%20macOS-0078D4)](docs/INSTALLATION.md)
[![CPU](https://img.shields.io/badge/CPU-amd64%2C%20arm64-FF8C00)](docs/INSTALLATION.md)

- **APIs**: IGDB (game metadata), Torznab/Newznab (indexer search), PCGamingWiki, NexusMods, xREL.to
- **AIs usage**:
  - Claude and Github Copilot are used for AI-Assisted coding, internal code reviews, PR cleanup. Eventually automated coding and troubleshooting for small tasks and bug reports.
  - Gemini & Codex are used for automated code reviews, and brainstorming from time to time (as well as Perplexity for this usage).
  - Google Jules is used for light periodical refactoring.

## Roadmap

Based on the [Product Requirements Document](docs/PRD.md), here is the release status. Everything below is done, and a new roadmap is coming soon:

- ✅ **P0 — Post-Processing Pipeline** : Move/copy completed downloads to a destination path, extract archives — closing the "set it and forget it" loop.
- ✅ **P1 — Smart Game Backlog**: Installed-version tracking, update filtering, an update policy and automatic upgrades of owned games shipped.
- ✅ **P2 — Direct Download Support**: Real-Debrid and TorBox are downloader options (torrents and file-hoster links), no seeding required.
- ✅ **P3 — External Library Sync**: [Owned Steam library import](docs/STEAM_LIBRARY.md), local filesystem scans and the Playnite extension (which brings in your GOG and Epic libraries) shipped.
- ✅ **P4 — Integrations with External Tools**: Playnite extension (library sync, request-to-download), RomM (platform folders, rescan, ownership sync) and signed [outbound webhooks](docs/WEBHOOKS.md) shipped, and a [Gameyfin setup guide](docs/GAMEYFIN.md) shows how to present the imported games there.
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
