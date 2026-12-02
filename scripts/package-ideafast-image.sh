#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$repo_root"

image=datascienceinstitute/itmat-broker:3.1.0
archive="$repo_root/dmp.tar"

yarn build --skip-nx-cache

existing_image=$(docker image ls --quiet "$image")
if [[ -n "$existing_image" ]]; then
    docker image rm "$image"
fi

docker buildx build --platform linux/amd64 --load -t "$image" -f packages/itmat-docker/Dockerfile .

temporary_archive=$(mktemp "$repo_root/.dmp.tar.XXXXXX")
trap 'rm -f -- "$temporary_archive"' EXIT
docker image save "$image" > "$temporary_archive"
mv -f -- "$temporary_archive" "$archive"
printf 'Saved %s to %s\n' "$image" "$archive"
