#!/bin/bash
# Download a device-test run's sealed outputs and decrypt them locally (key: /root/.config/freed-ci/artifact.key).
#   tool/fetch.sh <run-id> [dest-dir]     -> dest/<artifact name>/out/...
set -eu
RUN=$1
DEST=${2:-/root/.cache/freed-ci-$RUN}
mkdir -p "$DEST"
gh run download "$RUN" -R Mulhimfy/freed-ci -D "$DEST/dl"
# The secret may or may not keep the key file's trailing newline: try both.
K1=$(cat /root/.config/freed-ci/artifact.key)
export K1 K2="$K1"$'\n'
for d in "$DEST"/dl/*/; do
  name=$(basename "$d")
  mkdir -p "$DEST/$name"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:K1 -in "$d/out.tgz.sealed" -out "$DEST/$name/out.tgz" 2>/dev/null \
    || openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:K2 -in "$d/out.tgz.sealed" -out "$DEST/$name/out.tgz"
  tar xzf "$DEST/$name/out.tgz" -C "$DEST/$name"
  rm -f "$DEST/$name/out.tgz"
done
rm -rf "$DEST/dl"
echo "$DEST"
