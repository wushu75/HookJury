# Hook Jury production image: Node 22 + ffmpeg, runs as an unprivileged user.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: no dependency needs an install script (better-sqlite3 ships prebuilt binaries).
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY . .

# Defaults for a single server with a persistent disk mounted at /var/data.
# Clips are encrypted by the app before they are written to the disk.
# Override with env vars (e.g. STORAGE_DRIVER=s3) on other setups.
ENV NODE_ENV=production \
    PORT=10000 \
    DATA_DIR=/var/data \
    DATABASE_PATH=/var/data/hookjury.sqlite \
    STORAGE_DRIVER=local \
    LOCAL_STORAGE_DIR=/var/data/storage \
    ALLOW_LOCAL_STORAGE_IN_PRODUCTION=true
EXPOSE 10000

# The entrypoint makes sure the persistent disk is writable, then drops root.
ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
