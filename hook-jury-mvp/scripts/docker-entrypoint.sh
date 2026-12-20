#!/bin/sh
# Persistent disks are usually mounted root-owned. Prepare the data folder as
# root, then run the app as the unprivileged "node" user.
set -e
DATA_DIR="${DATA_DIR:-/var/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR/storage"
  chown -R node:node "$DATA_DIR"
  chmod 700 "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
