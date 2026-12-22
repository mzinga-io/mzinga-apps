#!/usr/bin/env bash
# Prints the newest stable release tag (X.Y.Z) of a public ghcr.io image,
# leaving out one version (the build under test). Prints nothing when there is none.
#
# Usage: ghcr-latest-release.sh <owner/image> [version-to-skip]
set -euo pipefail

image=$1
skip=${2:-}

token=$(curl -fsSL "https://ghcr.io/token?scope=repository:${image}:pull" | jq -r .token)
url="https://ghcr.io/v2/${image}/tags/list?n=1000"
tags=$(curl -fsSL -H "Authorization: Bearer ${token}" "$url" | jq -r '.tags[]?')

grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' <<<"$tags" | grep -vxF -- "${skip:-__none__}" | sort -V | tail -n 1 || true
