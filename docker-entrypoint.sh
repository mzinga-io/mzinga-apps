#!/bin/sh
set -e

if [ "$1" = 'node' ]; then
    # The images run as user 1000 since 2.7. A volume that belongs to root needs
    # a new owner once: say so now, instead of failing at the first upload.
    for folder in "/app/$TENANT" "/app/$TENANT/uploads"; do
        if [ -n "$TENANT" ] && [ -d "$folder" ] && [ ! -w "$folder" ]; then
            echo "WARNING: user $(id -u) can't write to $folder: uploads will fail. See \"Container user\" in the README." >&2
        fi
    done
    node /docker-entrypoint/build-env.js /app/dist/
fi

exec "$@"
