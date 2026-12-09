# Install with an AI agent

Let an AI agent that already runs on your server (Claude Code, Codex, Gemini CLI or similar) install and configure Questarr for you. It asks a few questions, reuses what you already run (a reverse proxy, a download client, Prowlarr), then installs and checks the result.

## For you: the prompt

Paste this into your agent, on the machine where Questarr should run:

```text
Read https://raw.githubusercontent.com/Doezer/Questarr/main/docs/AGENT_INSTALL.md and follow it to install and configure Questarr on this machine. Ask me before each decision and before anything that changes my system.
```

The agent needs shell access to that machine. You stay in control: it must show its plan and wait for your approval before it installs anything.

---

## For the agent: instructions

You are installing Questarr, a self-hosted video game manager (web app on port 5000). Follow these rules and steps in order.

### Rules

- Ask the user before every decision and show the full plan (files to create, commands to run, ports and folders used) before changing anything. Wait for a yes.
- Look before you touch. Inspect what already runs (containers, services, listening ports, existing compose files) and never stop, overwrite or recreate something that is not Questarr.
- Never ask for, print or store the user's passwords or tokens in chat, logs or files other than the app's own `.env` or compose file. The user creates the Questarr admin account in the browser themselves.
- Do not expose Questarr to the internet without HTTPS and the user's explicit agreement. If the user wants outside access, put it behind their existing reverse proxy.
- Prefer the official image `ghcr.io/doezer/questarr:latest`. Other methods are in [Install Questarr](INSTALLATION.md).

### Step 1: Inspect the machine

Collect, without changing anything:

- OS and CPU architecture (`linux/amd64` and `linux/arm64` images exist; 32-bit ARM is not supported).
- Whether Docker with Compose is installed and running (`docker version`, `docker compose version`). If not, offer Docker, or another method from [Install Questarr](INSTALLATION.md) that fits the platform (a Linux or macOS tarball, a Windows installer, a Proxmox script, Unraid, Helm...).
- What already listens on port 5000.
- An existing reverse proxy (nginx, Traefik, Caddy, Nginx Proxy Manager, Cosmos...) and whether it already provides HTTPS.
- Existing download clients (qBittorrent, Transmission, rTorrent, Deluge, SABnzbd, NZBGet, Synology Download Station) and indexer managers (Prowlarr, Jackett): where they run and which folder they download to.
- Existing Questarr data or containers (then this is an update, not an install: stop and ask).

### Step 2: Ask the user

Ask one short question at a time, give a default, and skip what you already know:

1. **Install method** (default: Docker Compose).
2. **Install folder and data folder** (default: `./questarr` with data in `./questarr/data`). The data folder holds the database, settings and encryption keys, so it must persist and be backed up.
3. **Port** (default 5000).
4. **Who owns the files** (`PUID` and `PGID`, default 1000 and 1000). Use the user that owns the library and download folders so imports can write there.
5. **Library and downloads**: do they want Questarr to import finished downloads into a library? If yes, which host folder do their download clients write into? Mount it at `/data`.
6. **Reverse proxy**: none, or the existing one (and the domain or sub-path to use).
7. **Database**: SQLite (default, no setup) or PostgreSQL (only if they ask for it).
8. **Optional keys**: an IGDB client ID and secret from the [Twitch developer console](https://dev.twitch.tv/console) (needed for game search; they can also enter it in the app), a Steam Web API key, a NexusMods key. Tell the user where to get each, and let them paste them into the app instead of chat if they prefer.

### Step 3: Prepare the files

For Docker Compose, write `docker-compose.yml` from this template, removing lines the answers make unnecessary:

```yaml
services:
  app:
    image: ghcr.io/doezer/questarr:latest
    ports:
      - "127.0.0.1:5000:5000" # loopback only; see the rules below to change it
    environment:
      - PUID=1000
      - PGID=1000
      - SQLITE_DB_PATH=/app/data/sqlite.db
      # - IGDB_CLIENT_ID=...
      # - IGDB_CLIENT_SECRET=...
      # - TRUST_PROXY=1 # behind a reverse proxy
      # - QUESTARR_BASE_PATH=/Questarr # served from a sub-path
    volumes:
      - ./data:/app/data
      # - /path/to/downloads:/data # the folder the download clients write into
    restart: unless-stopped
```

Rules for the answers:

- **Who can reach it**: the template above only listens on this machine, so nothing is exposed by accident. If the user wants other devices on their network to reach Questarr, change the mapping to `"5000:5000"` after confirming the machine is not directly reachable from the internet.
- **Reverse proxy**: set `TRUST_PROXY=1` (a hop count, or the proxy's address or subnet) so rate limits see real client addresses. If the proxy and Questarr share a Docker network, drop the published port and let the proxy reach `app:5000`; if the proxy runs on this machine, keep the loopback mapping; if it runs on another machine, publish the port on this machine's LAN address only (for example `"192.168.1.10:5000:5000"`) and make sure a firewall blocks other sources. Do not set `HOST=127.0.0.1` in a container: the app would then be unreachable through the published port (`HOST` is only for tarball installs). For a sub-path, set `QUESTARR_BASE_PATH` and follow [Reverse proxy](REVERSE_PROXY.md) (do not strip the prefix). Use the user's existing proxy syntax; do not install a second proxy.
- **Download clients in Docker**: put Questarr on the same network as the client so `http://<client-name>:<port>` works, or use the host address. Questarr must see the same files as the client: mount the same host folder at `/data` and, in the app, add a **Settings → Path Mappings** entry with **Local Path** `/data` and **Remote Path** set to the path the client reports for that root.
- **Postgres**: use the repository's `docker-compose.postgres.yml` and follow [Database](DATABASE.md). Save the generated password in a `.env` file next to the compose file (`chmod 600`), as described in [Install Questarr](INSTALLATION.md#use-postgresql-instead-of-sqlite); it is needed at every restart. Create it only if no `POSTGRES_PASSWORD` line exists (append with `>>`, never overwrite): a new password would lock the app out of the existing `questarr-pgdata` volume. That file publishes ports `5000` and `9898` on all interfaces by default, so edit its `ports` entries to match the access plan from the earlier steps (for example `127.0.0.1:5000:5000`, and drop or bind the `9898` mapping the same way) before starting it. For Postgres, add `-f docker-compose.postgres.yml` to every `docker compose` command in these steps.
- **Secrets**: leave `JWT_SECRET` and `CREDENTIALS_ENCRYPTION_KEY` unset. Questarr generates them and stores them in the data folder. Never put the data folder in a public repository.
- The data folder must be writable by `PUID`/`PGID`.

Other environment variables are listed in [`.env.example`](https://github.com/Doezer/Questarr/blob/main/.env.example).

### Step 4: Install and check

After the user approves the plan:

1. For Docker Compose: create the folders and files, then run `docker compose up -d`. For any other method (tarball, Windows installer, Proxmox, Unraid...), follow that method's section in [Install Questarr](INSTALLATION.md) instead, and use its own service, log and update commands in place of the Compose ones below.
2. Wait for it to be healthy. With a published port, `curl -fsS http://<bind address>:<port>/api/health` must answer HTTP 200 (use `localhost` for a loopback bind, the LAN address if that is where you published it, and the chosen base path). With no published port (a proxy on the same Docker network), run `docker compose exec app node -e "require('http').get('http://localhost:5000/api/health', r => process.exit(r.statusCode === 200 ? 0 : 1))"` (the shipped Compose file defines no health check, so `docker compose ps` only shows "running"). If it fails, read `docker compose logs app` and fix the cause; the usual ones are an unwritable data folder (fix the ownership) and a port already in use.
3. If a reverse proxy is involved, open the public address and check that the login page loads and that real-time updates work (the proxy must forward WebSocket upgrades).

### Step 5: Finish with the user

Tell the user to open the address, create their admin account, and follow the setup wizard, which asks which platforms they manage and whether Questarr should search and download. Then offer to help with:

- the IGDB credentials, if they were not set (the app asks for them);
- indexers, either through Prowlarr or directly ([Indexers](INDEXERS.md));
- adding their download client under **Downloaders** and testing the connection (add the path mapping from Step 3);
- running **Diagnostics** (under System): it checks the library root, path mappings, indexers and download clients and explains each problem;
- a backup plan: the data folder, or the built-in [Backups](BACKUPS.md) page. With PostgreSQL the library lives in the `questarr-pgdata` volume, so back that up too (for example with `docker compose -f docker-compose.postgres.yml exec -T db pg_dump -U questarr -d questarr > questarr-backup.sql`, run after `umask 077` because the dump holds password hashes and secrets: keep it private) or rely on the Backups page.

Finish by summarizing what you created (paths, ports, container name, how to update, for example `docker compose pull && docker compose up -d` for Compose) and anything left for the user to do.
