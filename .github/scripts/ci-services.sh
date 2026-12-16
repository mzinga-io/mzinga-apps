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
RABBITMQ_HOST_PORT=${RABBITMQ_HOST_PORT:-35672}

docker rm -f mzinga-ci-mongo mzinga-ci-rabbitmq >/dev/null 2>&1 || true
docker network inspect "$NETWORK" >/dev/null 2>&1 || docker network create "$NETWORK" >/dev/null

docker run -d --name mzinga-ci-mongo --network "$NETWORK" --network-alias mongo \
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
[ "$primary" = true ] || { echo "MongoDB did not become primary"; exit 1; }

for _ in $(seq 1 60); do
  docker exec mzinga-ci-rabbitmq rabbitmq-diagnostics -q check_port_connectivity >/dev/null 2>&1 && { echo "MongoDB and RabbitMQ are ready"; exit 0; }
  sleep 2
done
echo "RabbitMQ did not start"
exit 1
