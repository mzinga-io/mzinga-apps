#!/usr/bin/env bash
# Waits for the API at $SERVER_URL, creates the first admin user and gives it
# an API key for the integration tests. Prints the key on stdout.
# Throwaway credentials for a database that lives only for this CI job.
set -euo pipefail

SERVER_URL=${SERVER_URL:?SERVER_URL is required}
EMAIL=${CI_ADMIN_EMAIL:-ci-admin@example.com}
PASSWORD=${CI_ADMIN_PASSWORD:-$(openssl rand -hex 16)}
API_KEY=${CI_API_KEY:-$(openssl rand -hex 24)}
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

curl -fsS -X PATCH "$SERVER_URL/api/users/$id" \
  -H "Content-Type: application/json" -H "Authorization: JWT $token" \
  -d "{\"enableAPIKey\":true,\"apiKey\":\"$API_KEY\"}" >/dev/null

# The key must work before the tests start.
curl -fsS "$SERVER_URL/api/users/me" -H "Authorization: users API-Key $API_KEY" | jq -e '.user.id' >/dev/null \
  || { echo "The API key doesn't authenticate" >&2; exit 1; }

echo "$API_KEY"
