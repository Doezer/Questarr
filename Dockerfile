FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
WORKDIR /app

RUN apk update && apk upgrade --no-cache && \
    apk add --no-cache g++ make python3

COPY package*.json ./
RUN npm ci --ignore-scripts

# Prune in its own stage so dev dependencies never end up in a shipped layer
FROM base AS prod-deps
RUN npm prune --omit=dev

FROM base AS builder

COPY . .
RUN npm run build

# RARLAB only publishes a prebuilt Linux unrar for x64, so it is built from the pinned,
# checksummed source release. That gives a native binary on every architecture (arm64
# included) instead of an x64 binary that cannot run on a Raspberry Pi.
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS unrar-build
ARG RARLAB_UNRAR_SRC_VERSION=7.1.2
ARG RARLAB_UNRAR_SRC_SHA256=143dcacb3a9d9ca0af695adecabe1350b0a3e93d927a065ef8f7cc605ab2d322
RUN apk add --no-cache curl g++ make && \
    curl -fsSL --proto '=https' --tlsv1.2 -o /tmp/unrarsrc.tar.gz \
      "https://www.rarlab.com/rar/unrarsrc-${RARLAB_UNRAR_SRC_VERSION}.tar.gz" && \
    echo "${RARLAB_UNRAR_SRC_SHA256}  /tmp/unrarsrc.tar.gz" | sha256sum -c - && \
    tar -xzf /tmp/unrarsrc.tar.gz -C /tmp && \
    make -C /tmp/unrar -j"$(nproc)" -f makefile && \
    install -Dm755 /tmp/unrar/unrar /out/unrar && \
    /out/unrar > /dev/null

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS production

WORKDIR /app

ENV SQLITE_DB_PATH=/app/data/sqlite.db
ENV NODE_ENV=production
ENV PORT=5000
ENV PUID=1000
ENV PGID=1000
ENV UMASK=022

COPY requirements/apprise.txt /tmp/requirements-apprise.txt
RUN apk update && apk upgrade --no-cache && \
    apk add --no-cache 7zip curl gcompat libstdc++ py3-pip python3 shadow su-exec && \
    python3 -m pip install --no-cache-dir --break-system-packages --only-binary :all: \
      --require-hashes -r /tmp/requirements-apprise.txt && \
    rm /tmp/requirements-apprise.txt

COPY --from=unrar-build /out/unrar /usr/local/bin/unrar

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package*.json ./

RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/lib/node_modules/corepack

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/migrations ./migrations
COPY --from=builder /app/migrations-pg ./migrations-pg
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/package.json ./

# Non-recursive chown on purpose: a recursive one duplicates node_modules into a new layer
RUN addgroup questarr && \
    adduser -G questarr -s /bin/sh -D questarr && \
    mkdir -p /app/data && \
    chown questarr:questarr /app /app/data

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 5000

# Starts as root so entrypoint.sh can apply PUID/PGID, then drops privileges via su-exec
# nosemgrep: dockerfile.security.missing-user-entrypoint.missing-user-entrypoint -- see comment above
ENTRYPOINT ["/entrypoint.sh"]
# nosemgrep: dockerfile.security.missing-user.missing-user -- entrypoint.sh drops to the unprivileged questarr user via su-exec before this CMD ever runs
CMD ["node", "dist/server/index.js"]

LABEL org.opencontainers.image.title="Questarr"
LABEL org.opencontainers.image.description="Questarr is a smart game library manager that automates discovery and downloads, inspired by the *Arr ecosystem."
LABEL org.opencontainers.image.authors="Doezer"
LABEL org.opencontainers.image.source="https://github.com/Doezer/questarr"
LABEL org.opencontainers.image.licenses="GPL-3.0-only"
LABEL org.opencontainers.image.version="1.7.2"
