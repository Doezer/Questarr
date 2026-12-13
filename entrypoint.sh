#!/bin/sh
set -e

# ──────────────────────────────────────────────────────────────
# PUID / PGID handling (LinuxServer.io / *-arr convention)
# Allows the container to run with the host user's UID/GID
# so that mounted volumes have correct ownership.
# ──────────────────────────────────────────────────────────────

PUID=${PUID:-1000}
PGID=${PGID:-1000}
UMASK=${UMASK:-022}

echo "───────────────────────────────────────"
echo "  Questarr — Starting container"
echo "  PUID: ${PUID}"
echo "  PGID: ${PGID}"
echo "  UMASK: ${UMASK}"
echo "───────────────────────────────────────"

umask "$UMASK"

# Started as a non-root user (e.g. TrueNAS Apps runs the container as uid 568, Kubernetes
# runAsUser, `docker run --user`). usermod/chown/su-exec all need root and PUID/PGID cannot
# apply, so skip them: the platform is responsible for making /app/data writable by that user.
if [ "$(id -u)" != "0" ]; then
  echo "Running as non-root user $(id -u):$(id -g); PUID/PGID are ignored."
  mkdir -p /app/data 2>/dev/null || true
  if [ ! -w /app/data ]; then
    echo "ERROR: /app/data is not writable by uid $(id -u)."
    echo "  Make the data volume writable by that user (e.g. chown $(id -u):$(id -g) on the host)."
    exit 1
  fi
  if [ -z "$SQLITE_DB_PATH" ]; then
    export SQLITE_DB_PATH="/app/data/sqlite.db"
  fi
  # The app directory belongs to the image user, so a different uid cannot create server.log
  # there and the logger would fail at startup. Write the log to the data volume instead.
  # It is only a fallback (LOG_FILE_FALLBACK): an explicit LOG_FILE, including one from .env, wins.
  if ! { [ -w /app/server.log ] || { [ ! -e /app/server.log ] && [ -w /app ]; }; }; then
    export LOG_FILE_FALLBACK="/app/data/server.log"
  fi
  # A directory in SQLITE_DB_PATH means "sqlite.db inside it" (see server/db/sqlite-path.ts)
  _NR_DB_FILE="$SQLITE_DB_PATH"
  if [ -d "$_NR_DB_FILE" ]; then
    _NR_DB_FILE="${_NR_DB_FILE%/}/sqlite.db"
  fi
  if [ -f "$_NR_DB_FILE" ] && [ ! -w "$_NR_DB_FILE" ]; then
    echo "ERROR: existing database file ${_NR_DB_FILE} is not writable by uid $(id -u)."
    exit 1
  fi
  exec "$@"
fi

# Adjust the questarr group GID if it differs from PGID
CURRENT_GID=$(id -g questarr)
if [ "$CURRENT_GID" != "$PGID" ]; then
  echo "Updating questarr group GID from ${CURRENT_GID} to ${PGID}"
  groupmod -o -g "$PGID" questarr
fi

# Adjust the questarr user UID if it differs from PUID
CURRENT_UID=$(id -u questarr)
if [ "$CURRENT_UID" != "$PUID" ]; then
  echo "Updating questarr user UID from ${CURRENT_UID} to ${PUID}"
  usermod -o -u "$PUID" questarr
fi

# Ensure the data directory exists and key directories are owned by the correct user
mkdir -p /app/data

QUESTARR_UID=$(id -u questarr)
QUESTARR_GID=$(id -g questarr)

# Only chown /app if ownership does not already match (avoids failures on NFS with root squash)
APP_OWNER_UID=$(stat -c '%u' /app)
APP_OWNER_GID=$(stat -c '%g' /app)
if [ "$APP_OWNER_UID" != "$QUESTARR_UID" ] || [ "$APP_OWNER_GID" != "$QUESTARR_GID" ]; then
  echo "Setting ownership of /app to questarr:questarr"
  chown questarr:questarr /app
fi

# Only chown /app/data if the directory itself or any nested file/dir has wrong ownership.
# Scanning recursively catches post-restore trees where the top-level inode matches but
# inner files were created by a different host UID/GID.
# `head -n 1` ends the scan at the first mismatch so this is fast even on large trees.
# BusyBox find (Alpine) has no -uid/-gid/-quit: -user/-group take numeric ids instead.
if find /app/data \( ! -user "$QUESTARR_UID" -o ! -group "$QUESTARR_GID" \) -print 2>/dev/null | head -n 1 | grep -q .; then
  echo "Setting ownership of /app/data to questarr:questarr"
  chown -R questarr:questarr /app/data
fi

# Verify the questarr user can actually write to /app/data before dropping privileges.
# If this fails, the DB would crash at startup with an unhelpful SQLite error.
if ! su-exec questarr test -w /app/data 2>/dev/null; then
  echo "ERROR: questarr (UID ${QUESTARR_UID}) cannot write to /app/data."
  echo "  The chown above may have failed due to filesystem restrictions (e.g. rootless Docker, NFS)."
  echo "  Fix on the host: sudo chown -R ${QUESTARR_UID}:${QUESTARR_GID} ./data"
  echo "  Or match the data directory's owner by setting PUID/PGID in your compose environment."
  exit 1
fi

# If the database file already exists, verify it is writable too.
# A recursive chown on the directory won't help if the file itself has a mode like 400.
if [ -z "$SQLITE_DB_PATH" ]; then
  export SQLITE_DB_PATH="/app/data/sqlite.db"
fi
_DB_FILE="$SQLITE_DB_PATH"
if [ -f "$_DB_FILE" ] && ! su-exec questarr test -w "$_DB_FILE" 2>/dev/null; then
  echo "ERROR: questarr (UID ${QUESTARR_UID}) cannot write to existing database file ${_DB_FILE}."
  echo "  Fix on the host: sudo chown ${QUESTARR_UID}:${QUESTARR_GID} \"${_DB_FILE}\""
  exit 1
fi

# Drop root privileges and exec the CMD as questarr
exec su-exec questarr "$@"
