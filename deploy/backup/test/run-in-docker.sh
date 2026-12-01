#!/usr/bin/env bash
# Roda test-backup.sh dentro de um Linux descartavel, usando o Docker da maquina.
# A base e' a imagem oficial docker:cli (Alpine) com bash e as ferramentas GNU que o
# Ubuntu do servidor usa. So' para desenvolvimento: o socket do Docker da' ao
# container controle sobre o Docker local.
#   bash deploy/backup/test/run-in-docker.sh
set -eu
REPO=$(cd "$(dirname "$0")/../../.." && (pwd -W 2>/dev/null || pwd))

MSYS_NO_PATHCONV=1 docker run --rm \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$REPO:/repo:ro" \
    docker:cli sh -c '
        apk add -q bash coreutils findutils diffutils grep rclone &&
        bash /repo/deploy/backup/test/test-backup.sh'
