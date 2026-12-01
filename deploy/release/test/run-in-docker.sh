#!/usr/bin/env bash
# Roda test-deploy.sh dentro de um Linux descartavel, usando o Docker da maquina.
# So' para desenvolvimento: o socket do Docker da' ao container controle sobre o
# Docker local. A rede "host" faz o "localhost" do teste ser o mesmo do daemon.
#   bash deploy/release/test/run-in-docker.sh
set -eu
REPO=$(cd "$(dirname "$0")/../../.." && (pwd -W 2>/dev/null || pwd))

MSYS_NO_PATHCONV=1 docker run --rm --network host \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$REPO:/repo:ro" \
    docker:cli sh -c '
        apk add -q bash coreutils findutils grep git util-linux &&
        bash /repo/deploy/release/test/test-deploy.sh'
