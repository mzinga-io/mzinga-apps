#!/usr/bin/env bash
# Waits for the API at $SERVER_URL, creates the first admin user and an API
# client with the admin role for the integration tests (user API keys are off
# by default since Mzinga apps 2.0). Prints the client's key on stdout; tests
# send `Authorization: api-clients API-Key <key>`.
# Throwaway credentials for a database that lives only for this CI job.
set -euo pipefail

SERVER_URL=${SERVER_URL:?SERVER_URL is required}
EMAIL=${CI_ADMIN_EMAIL:-ci-admin@example.com}
# With an uppercase letter: Mzinga asks for one by default.
PASSWORD=${CI_ADMIN_PASSWORD:-A$(openssl rand -hex 16)}
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT

ready=false
for _ in $(seq 1 90); do
  if curl -fsS "$SERVER_URL/probes/ready" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done
[ "$ready" = true ] || { echo "API at $SERVER_URL did not become ready" >&2; exit 1; }

user=$(curl -fsS -X POST "$SERVER_URL/api/users/first-register" -c "$JAR" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\",\"firstName\":\"CI\",\"lastName\":\"Admin\",\"roles\":[\"admin\"]}")
id=$(echo "$user" | jq -r '.user.id // .doc.id // empty')
[ -n "$id" ] || { echo "first-register returned no user id" >&2; exit 1; }

token=$(curl -fsS -X POST "$SERVER_URL/api/users/login" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" | jq -r '.token')

client=$(curl -fsS -X POST "$SERVER_URL/api/api-clients" \
  -H "Content-Type: application/json" -H "Authorization: JWT $token" \
  -d '{"name":"ci-integration-tests","roles":["admin"]}' | jq -r '.doc.id // empty')
[ -n "$client" ] || { echo "Could not create the API client" >&2; exit 1; }

API_KEY=$(curl -fsS -X POST "$SERVER_URL/api/api-clients/$client/rotate" \
  -H "Content-Type: application/json" -H "Authorization: JWT $token" \
  -d '{"graceHours":0}' | jq -r '.key // empty')
[ -n "$API_KEY" ] || { echo "The API client got no key" >&2; exit 1; }

# The key must work before the tests start.
curl -fsS "$SERVER_URL/api/api-clients?limit=1" -H "Authorization: api-clients API-Key $API_KEY" | jq -e '.docs' >/dev/null \
  || { echo "The API key doesn't authenticate" >&2; exit 1; }

echo "$API_KEY"
