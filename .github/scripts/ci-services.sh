#!/usr/bin/env bash
# Starts MongoDB (single-node replica set) and RabbitMQ for the in-CI
# integration tests (decision R-2.0d), on a Docker network that the API
# container joins too. Only RabbitMQ is published on localhost, for the tests,
# on an uncommon port: the runners are shared, and other jobs leave containers
# (core's test MongoDB on 27017, for example) behind.
set -euo pipefail

NETWORK=${CI_NETWORK:-mzinga-ci}
MONGO_IMAGE=${MONGO_IMAGE:-mongo:8.0}
RABBITMQ_IMAGE=${RABBITMQ_IMAGE:-rabbitmq:4}
# Throwaway broker user: `guest` only accepts connections from loopback.
RABBITMQ_USER=${RABBITMQ_USER:-mzinga-ci}
RABBITMQ_PASSWORD=${RABBITMQ_PASSWORD:-mzinga-ci}
RABBITMQ_HOST_PORT=${RABBITMQ_HOST_PORT:-25673}

docker rm -f mzinga-ci-mongo mzinga-ci-rabbitmq >/dev/null 2>&1 || true
docker network inspect "$NETWORK" >/dev/null 2>&1 || docker network create "$NETWORK" >/dev/null

# --hostname: mongod must resolve its own replica set member name without DNS.
docker run -d --name mzinga-ci-mongo --network "$NETWORK" --network-alias mongo --hostname mongo \
  "$MONGO_IMAGE" --replSet rs0 --bind_ip_all >/dev/null
docker run -d --name mzinga-ci-rabbitmq --network "$NETWORK" --network-alias rabbitmq \
  -e RABBITMQ_DEFAULT_USER="$RABBITMQ_USER" -e RABBITMQ_DEFAULT_PASS="$RABBITMQ_PASSWORD" \
  -p "$RABBITMQ_HOST_PORT:5672" "$RABBITMQ_IMAGE" >/dev/null

for _ in $(seq 1 30); do
  docker exec mzinga-ci-mongo mongosh --quiet --eval "db.adminCommand('ping')" >/dev/null 2>&1 && break
  sleep 2
done
# Members are addressed by the network alias: only the API container talks to MongoDB.
docker exec mzinga-ci-mongo mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'mongo:27017'}]})" >/dev/null
primary=false
for _ in $(seq 1 30); do
  if [ "$(docker exec mzinga-ci-mongo mongosh --quiet --eval 'db.hello().isWritablePrimary')" = "true" ]; then
    primary=true
    break
  fi
  sleep 2
done
[ "$primary" = true ] || { echo "MongoDB did not become primary"; docker logs --tail 50 mzinga-ci-mongo; exit 1; }

# As the user of the server: asked as root too early, the tool creates the cookie
# file for root, and RabbitMQ can't read it and stops.
rabbitmq_ready=false
for _ in $(seq 1 60); do
  if docker exec -u rabbitmq mzinga-ci-rabbitmq rabbitmq-diagnostics -q check_port_connectivity >/dev/null 2>&1; then
    rabbitmq_ready=true
    break
  fi
  sleep 2
done
[ "$rabbitmq_ready" = true ] || { echo "RabbitMQ did not start"; docker logs --tail 50 mzinga-ci-rabbitmq; exit 1; }

# Docker's embedded DNS isn't reliable on the Docker-in-Docker runners
# (getaddrinfo EAI_AGAIN): containers that need these services get the
# addresses with --add-host instead.
ip_of() { docker inspect -f "{{(index .NetworkSettings.Networks \"$NETWORK\").IPAddress}}" "$1"; }
MONGO_IP=$(ip_of mzinga-ci-mongo)
RABBITMQ_IP=$(ip_of mzinga-ci-rabbitmq)
echo "MongoDB ($MONGO_IP) and RabbitMQ ($RABBITMQ_IP) are ready"
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "MONGO_IP=$MONGO_IP" >> "$GITHUB_ENV"
  echo "RABBITMQ_IP=$RABBITMQ_IP" >> "$GITHUB_ENV"
fi
