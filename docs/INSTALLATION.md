# Install Questarr

Pick the method that matches your setup. Docker is the easiest and works everywhere. Prefer to let an AI agent do the work? See [Install with an AI agent](AGENT_INSTALL.md).

Whatever you choose:

- Questarr listens on port `5000` and stores everything (database, settings, encryption keys) in its data folder. Keep that folder across updates.
- It uses SQLite by default. PostgreSQL is optional (see [Database](DATABASE.md)).
- Docker images exist for `linux/amd64` and `linux/arm64`, so Questarr runs on a Raspberry Pi 4/5 with a 64-bit OS and on ARM NAS boxes. 32-bit ARM is not supported.
- Once it runs, open `http://<host>:5000`, create your account and follow the [getting started guide](QUICKSTART.md).

| Platform                                 | Method                      |
| ---------------------------------------- | --------------------------- |
| [Docker](#docker)                        | One command or Compose file |
| [Windows](#windows)                      | Installer (`.exe`)          |
| [Linux](#linux)                          | Tarball with systemd        |
| [macOS](#macos)                          | Tarball with launchd        |
| [Proxmox VE](#proxmox-ve)                | LXC container script        |
| [Unraid](#unraid)                        | Community Applications      |
| [TrueNAS](#truenas)                      | Community app catalog       |
| [ZimaOS](#zimaos)                        | Third-party store           |
| [CasaOS](#casaos-legacy)                 | AppFile (legacy)            |
| [Umbrel](#umbrel)                        | Community app store         |
| [Cosmos Cloud](#cosmos-cloud)            | ServApp                     |
| [Kubernetes](#kubernetes-helm)           | Helm chart                  |
| [Home Assistant](#home-assistant-add-on) | Add-on                      |

The home-server definitions all use the same image, ports and mounts. See [Home server apps](HOME_SERVER_APPS.md) for the details.

## Docker

Quickest start:

```bash
docker run -d -p 5000:5000 -v ./data:/app/data --name questarr ghcr.io/doezer/questarr:latest
```

With Docker Compose (the repository also has a ready-made [`docker-compose.yml`](https://github.com/Doezer/Questarr/blob/main/docker-compose.yml)):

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

```bash
docker compose up -d
```

Then open `http://localhost:5000`.

To import finished downloads into your library, also mount the folder your download client writes into (for example `/mnt/user/data:/data`) and add a matching entry under **Settings → Path Mappings**.

### Run as a fixed user (TrueNAS Apps, Kubernetes, `--user`)

Platforms that start the container as a fixed non-root user (TrueNAS Apps, Kubernetes `runAsUser`, `docker run --user 1000:1000`) work without extra steps. In that mode Questarr ignores `PUID` and `PGID`, and the platform must make the data folder writable by that user. Questarr checks that `/app/data` is writable at start and stops with a clear message when it is not.

### Use PostgreSQL instead of SQLite

SQLite needs no setup. To use Postgres, start the bundled compose file. It is not part of the quick start above, so download [`docker-compose.postgres.yml`](https://github.com/Doezer/Questarr/blob/main/docker-compose.postgres.yml) into a new folder (or clone the repository and work from its root), then run these commands in that folder. On a first start, make sure `POSTGRES_PASSWORD` is not exported in your shell (run `unset POSTGRES_PASSWORD`): Compose would use that value instead of the one in `.env`, and the database would start with a password that is not saved. If you already started this stack with an exported password, do not unset it yet: run `touch .env && chmod 600 .env`, then put that exact value in `.env` as `POSTGRES_PASSWORD='your-password'` (keep the single quotes, so characters such as `$` are read literally; the password is also placed in a connection URL, so keep it URL-safe: an existing password made of letters, digits and characters such as `-` or `_` can stay as it is, but characters such as `/`, `@`, `:`, `%`, `#`, `?` or `&` make the app reject the URL), because the existing database keeps its original password. Use the same value in every later `docker compose` command.

```bash
touch .env && chmod 600 .env &&
{ [ -s .env ] && [ -n "$(tail -c1 .env)" ] && echo >> .env; true; } &&
{ grep -Eq '^(export[[:space:]]+)?POSTGRES_PASSWORD=' .env || {
  pw=$(openssl rand -hex 32) && [ -n "$pw" ] && echo "POSTGRES_PASSWORD=$pw" >> .env; true
}; } &&
{ grep -Eq '^(export[[:space:]]+)?POSTGRES_PASSWORD=.' .env || { echo "No password was saved: install openssl or add POSTGRES_PASSWORD to .env yourself." >&2; false; }; } &&
docker compose -f docker-compose.postgres.yml up -d
```

The password is created once and saved in `.env` next to the compose file, which Compose reads at every start (running the commands again keeps the saved password). Keep that file (and back it up securely).

#### Move an existing SQLite library to PostgreSQL

Switching does not move your data by itself. The copy needs the repository source and Node.js (the migration script is not in the Docker image), so do it from a clone:

1. Stop your SQLite Questarr (`docker compose down` for a Compose install, `docker stop questarr` for the single `docker run` command) and make a copy of your whole data folder first. The copy itself only reads your SQLite file, but an older install must first be started once on this version so its database is brought up to date, and that changes it. If you do that upgrade start, stop Questarr again before you go on. The copy of your data folder is your fallback.
2. Clone the repository, run `npm ci` in it, and start **only the database**, not the app. Starting the app first fills the new database with its default data, and the copy refuses a database that is not empty. Add the `.env` password as above, add `ports: ["127.0.0.1:5432:5432"]` to the `db` service of `docker-compose.postgres.yml`, then run `docker compose -f docker-compose.postgres.yml up -d db`.
3. Follow the migration steps in [Database](DATABASE.md), skipping `createdb` (Compose already created the database) and the last "start Questarr" step. Use `postgres://questarr:<your saved POSTGRES_PASSWORD>@localhost:5432/questarr` as the connection string and your SQLite file as the source.
4. Bring your old setup across. In `docker-compose.postgres.yml`, point the `./data` mount at your old data folder (this keeps `config.yaml`, the `ssl` folder and any custom classifier model), and repeat whatever else you had changed in your old compose file or `.env`: the download and library folder mounts, custom `HOST_SIDE_PORT` and `SSL_PORT`, `QUESTARR_BASE_PATH` and `TRUST_PROXY` if you use a reverse proxy, `PUID` and `PGID` if you set them (add them to the `app` environment too), or a `--user` setting on your old `docker run` command (add it as `user:` on the `app` service), and `CREDENTIALS_ENCRYPTION_KEY` if you had set it yourself (add `- CREDENTIALS_ENCRYPTION_KEY=${CREDENTIALS_ENCRYPTION_KEY}` to the `app` environment and put the value in `.env`). Without that key the saved indexer and downloader passwords cannot be read. A key Questarr generated itself is stored in the database and travels with the copy.
5. Remove the extra `ports` line, then start everything: `docker compose -f docker-compose.postgres.yml up -d`. This recreates the database without the open port and starts the app on PostgreSQL.

If the app already ran on the new database before you copied, the copy will refuse to run. When that database holds nothing you want to keep, stop the stack and remove its empty volume (`docker compose -f docker-compose.postgres.yml down -v`) before starting again from step 2. If it already holds a library you use, do not delete it: ask for help first.

### Update

```bash
docker compose pull
docker compose up -d
```

If you use PostgreSQL, add `-f docker-compose.postgres.yml` to both commands. Your data is kept. If you started with the single `docker run` command, pull the image, remove the container and run the same command again with the same `-v ./data:/app/data` mount:

```bash
docker pull ghcr.io/doezer/questarr:latest
docker rm -f questarr
docker run -d -p 5000:5000 -v ./data:/app/data --name questarr ghcr.io/doezer/questarr:latest
```

If you build from a clone of the repository instead (to try the latest commit), run `git pull`, then `docker build --no-cache -t ghcr.io/doezer/questarr:latest .` and `docker compose up -d` (with `-f docker-compose.postgres.yml` if you use PostgreSQL). The Compose file only references the published image, so building and tagging it locally is what makes Compose run your clone.

## Windows

Download `QuestarrSetup-<version>-windows-x64.exe` from the [GitHub releases](https://github.com/Doezer/Questarr/releases) (use a release that has the installer attached, 1.5.0 or later) and run it. It installs Questarr as a Windows service and starts it. Open `http://localhost:5000` when it finishes.

## Linux

For any systemd-based Linux, with no Docker and no Node.js to install. Each release has `questarr-<version>-linux-x64.tar.gz` and `questarr-<version>-linux-arm64.tar.gz` (plus a `.sha256` file each) on the [releases page](https://github.com/Doezer/Questarr/releases). You need systemd and a recent distribution (glibc 2.35 or newer, for example Ubuntu 22.04 or Debian 12).

```bash
sha256sum -c questarr-<version>-linux-x64.tar.gz.sha256
tar -xzf questarr-<version>-linux-x64.tar.gz
cd questarr && sudo ./install.sh
```

The installer creates a `questarr` user, installs the app in `/opt/questarr`, writes `/opt/questarr/.env` once (port 5000, SQLite in `/opt/questarr/data`) and enables the `questarr` service. Open `http://<host>:5000`.

- **Update**: extract the new archive and run `install.sh` again. Your `.env` and `data/` are kept.
- **Logs**: `journalctl -u questarr -f`.
- **Port or address**: set `QUESTARR_PORT` or `QUESTARR_HOST` when running `install.sh` the first time.
- **Folders**: the service only writes to `/opt/questarr/data` by default. Your library and download folders (for example under `/mnt` or `/srv`) must be writable by the `questarr` user. Folders under `/home` are read-only for the service; to allow one, run `sudo systemctl edit questarr`, add `[Service]` and `ReadWritePaths=/path/to/library`, then `sudo systemctl restart questarr`.
- **Optional tools**: install `7zip`, `unrar` and `apprise` on the host if you use archive extraction or notifications.

## macOS

No Docker and no Node.js to install. Each release has `questarr-<version>-macos-arm64.tar.gz` (Apple silicon) and `questarr-<version>-macos-x64.tar.gz` (Intel), plus a `.sha256` file each, on the [releases page](https://github.com/Doezer/Questarr/releases).

```bash
shasum -a 256 -c questarr-<version>-macos-arm64.tar.gz.sha256
tar -xzf questarr-<version>-macos-arm64.tar.gz
cd questarr && ./install.sh
```

The installer runs as your user (no `sudo`), keeps the app and its data in `~/Library/Application Support/Questarr` and starts a launchd agent at login. Open `http://localhost:5000`.

- **Other devices**: run the installer with `QUESTARR_HOST=0.0.0.0` the first time, or edit `HOST` in the `.env`.
- **Update**: extract the new archive and run `install.sh` again. Your `.env` and `data/` are kept.
- **Logs**: `~/Library/Logs/Questarr/questarr.log`.
- **Remove**: `./uninstall.sh` removes the agent and the app files. Your data stays.
- **Gatekeeper**: the archives are not signed or notarized. `install.sh` clears the quarantine flag; if macOS still blocks `node`, run `xattr -dr com.apple.quarantine questarr`. macOS may ask once for access to folders such as Downloads or an external drive.

## Proxmox VE

Run this on your Proxmox host, as `root`. It creates an LXC container with Questarr running as a systemd service, with no Docker:

```bash
bash -c "$(curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' https://raw.githubusercontent.com/Doezer/Questarr/main/scripts/proxmox/questarr-lxc.sh)"
```

The script picks a free container ID, downloads a Debian template if needed, builds Questarr and prints the URL. Every prompt has a default. Update later with `pct exec <ctid> -- update`. See [Proxmox](PROXMOX.md) for unattended installs, sizing and troubleshooting.

## Unraid

Questarr is in the **Apps** tab (Community Applications).

1. Search for **Questarr** and click **Install**.
2. Set the **Data Path** (default `/mnt/user/appdata/questarr`), **PUID**/**PGID** and ports (`5000` for HTTP, `9898` for HTTPS if you use it).
3. Optional: set **Library Path** to the root your download clients write into (for example `/mnt/user/data`) so Questarr can move finished downloads into your library. It is mounted at `/data`, so add a mapping under **Settings → Path Mappings** with **Local Path** `/data` and **Remote Path** set to the path your download client reports for that root. Leave it blank if you import manually.
4. Apply, then open `http://<unraid-host>:5000`.

## TrueNAS

Questarr is in the TrueNAS community app catalog (`truenas/apps`, train `community`).

1. Open **Apps → Discover Apps** and search for **Questarr**.
2. Click **Install**. The catalog publishes the web interface on port `30666` by default. Open it from the app's **Web UI** button in TrueNAS, or use the port you set under **Network**.
3. Keep the default **Data** storage (mounted at `/app/data`). The app runs as user `568` and sets the folder permissions for you.
4. Optional: add **Additional Storage** for the root your download client writes into, mounted at `/data`, then add a matching entry under **Settings → Path Mappings**. An ixVolume gets its permissions set for you. A Host Path keeps its existing permissions, so make that directory readable and writable by UID and GID `568` first.

Questarr needs v1.7.1 or later to run as the non-root TrueNAS user.

## ZimaOS

1. Open the **App Store** and add a third-party store source (import a store link).
2. Paste `https://cdn.jsdelivr.net/gh/Doezer/questarr-zimaos-store@gh-pages/store.json`.
3. Open the new store, pick **Questarr** and click **Install**. The web interface is on port `5000`.
4. Review the mounts. By default `/DATA/AppData/questarr` holds Questarr's data and `/DATA/Downloads` is mounted at `/data` so Questarr can import finished downloads. If you keep that second mount, add a matching entry under **Settings → Path Mappings**.

The store lives in [Doezer/questarr-zimaos-store](https://github.com/Doezer/questarr-zimaos-store).

## CasaOS (legacy)

ZimaOS replaced CasaOS, so use the ZimaOS store above unless you still run CasaOS.

1. Open the **App Store** and click **Custom Install**.
2. Click the **import** icon (top right) and paste `https://raw.githubusercontent.com/Doezer/Questarr/main/casaos/docker-compose.yml`.
3. Review the mounts (same defaults as ZimaOS), click **Install**, then open Questarr from the dashboard (port `5000`).

## Umbrel

1. In umbrelOS, open the **App Store**.
2. Click the **⋮** menu (top right) → **Community App Stores**.
3. Add `https://github.com/Doezer/Questarr`.
4. Open the **Doezer** store, install **Questarr** (`doezer-questarr`) and open it from your dashboard (`http://umbrel.local:5000`).

## Cosmos Cloud

1. Open **Market Place → Custom Install** (or **Servapps → Add**).
2. Paste `https://raw.githubusercontent.com/Doezer/Questarr/main/cosmos/questarr.cosmos-compose.json`.
3. Fill in the form: **Data folder**, optional **Library folder** (the root your download client writes into, mounted at `/data`) and `PUID`/`PGID`.
4. Install. Cosmos creates the route `questarr.<your-server-hostname>` and handles HTTPS for you.

## Kubernetes (Helm)

The chart lives in [`charts/questarr`](https://github.com/Doezer/Questarr/tree/main/charts/questarr) and is published on GitHub Container Registry (and listed on [Artifact Hub](https://artifacthub.io/packages/search?repo=questarr)):

```bash
helm install questarr oci://ghcr.io/doezer/charts/questarr --namespace questarr --create-namespace
kubectl port-forward -n questarr svc/questarr 5000:5000
```

You can also install from a clone with `helm install questarr charts/questarr --namespace questarr --create-namespace`. Questarr keeps its state in one SQLite database on a ReadWriteOnce volume, so the chart never runs more than one replica. The [chart README](https://github.com/Doezer/Questarr/blob/main/charts/questarr/README.md) lists every option (persistence, media mounts, secrets, Ingress, subdirectory deployments).

## Home Assistant add-on

1. In Home Assistant, open **Settings → Add-ons → Add-on Store**.
2. Click the menu (⋮) → **Repositories** and add `https://github.com/Doezer/Questarr`.
3. Install the **Questarr** add-on and start it.
4. Open `http://<home-assistant-host>:5000`.

The add-on is `amd64` only.

## Behind a reverse proxy

To serve Questarr from a path such as `https://example.com/Questarr`, set `QUESTARR_BASE_PATH=/Questarr`. Behind any reverse proxy, also set `TRUST_PROXY=1` so rate limits see real client addresses. See [Reverse proxy](REVERSE_PROXY.md) for nginx, Traefik and Caddy.

## Upgrading from v1.0 (PostgreSQL)

Only for installs from before v1.1 that ran on PostgreSQL. The migration tooling now lives in the archived v1.4.2 release; follow [Migration](MIGRATION.md). Running Questarr on PostgreSQL as an option is a different feature, described in [Database](DATABASE.md).
