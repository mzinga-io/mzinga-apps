#!/usr/bin/env bash
# Fails unless a Deployment in the e2e namespace runs the expected image, both
# in its spec and in every pod that isn't terminating.
#
# The e2e namespace is managed by Argo CD: a sync can put the release image back
# after `kubectl set image`, and the tests then run against the wrong build.
#
# Usage: e2e-check-image.sh <deployment> <container> <image>
set -euo pipefail

deployment=$1
container=$2
expected=$3
namespace=${TEST_NAMESPACE:?TEST_NAMESPACE is not set}

deployment_json=$(kubectl get deployment "$deployment" -n "$namespace" -o json)

spec_image=$(jq -r --arg c "$container" \
  '.spec.template.spec.containers[] | select(.name == $c) | .image' <<<"$deployment_json")
if [[ "$spec_image" != "$expected" ]]; then
  echo "::error::$deployment: the spec has image '$spec_image', expected '$expected'"
  exit 1
fi

selector=$(jq -r \
  '.spec.selector.matchLabels | to_entries | map("\(.key)=\(.value)") | join(",")' <<<"$deployment_json")
pod_images=$(kubectl get pods -n "$namespace" -l "$selector" -o json \
  | jq -r --arg c "$container" \
    '.items[] | select(.metadata.deletionTimestamp == null) | .spec.containers[] | select(.name == $c) | .image' \
  | sort -u)
if [[ "$pod_images" != "$expected" ]]; then
  echo "::error::$deployment: pods run '$(tr '\n' ' ' <<<"$pod_images")', expected only '$expected'"
  exit 1
fi

echo "$deployment runs $expected"
