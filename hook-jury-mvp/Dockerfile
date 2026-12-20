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

ENV NODE_ENV=production \
    PORT=10000 \
    DATA_DIR=/var/data
EXPOSE 10000

# The entrypoint makes sure the persistent disk is writable, then drops root.
ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
