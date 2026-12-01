#!/usr/bin/env bash
# Publica uma versao na VPS (ADR-0034): backup, troca da imagem, conferencia de saude
# e volta para a imagem anterior se a nova nao subir. O banco NUNCA e' restaurado aqui.
#
#   gde-deploy vX.Y.Z
#
# Instalado em /usr/local/bin/gde-deploy, fora do repositorio, para que atualizar o
# clone nao mude o que a chave de deploy executa. Pela chave do GitHub (comando
# forcado no authorized_keys), a versao chega em SSH_ORIGINAL_COMMAND.
#
# A saida aparece no log PUBLICO do GitHub Actions: aqui so' saem mensagens curtas.
# O detalhe (backup, Docker, logs da aplicacao) fica em DEPLOY_LOG, no servidor.
set -uo pipefail
# se o SSH cair no meio, o deploy termina mesmo assim
trap '' HUP PIPE

APP_DIR=${APP_DIR:-$HOME/gestao-de-eventos}
IMAGE_REPO=${IMAGE_REPO:-ghcr.io/renatoganske/gestao-de-eventos}
BACKUP_ENV_FILE=${BACKUP_ENV_FILE:-/etc/gde-backup.env}
DEPLOY_LOG=${DEPLOY_LOG:-$HOME/gde-deploy.log}
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-180}

log() {
    local line
    line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"
    echo "$line" >>"$DEPLOY_LOG"
    echo "$line" 2>/dev/null || true
}

die() {
    log "ERRO: $*"
    exit 1
}

# saida do comando so' no log do servidor
quiet() {
    "$@" >>"$DEPLOY_LOG" 2>&1
}

compose() {
    docker compose -f "$APP_DIR/deploy/compose.yml" "$@"
}

run_backup() (
    if [ -f "$BACKUP_ENV_FILE" ]; then
        set -a
        # shellcheck source=/dev/null
        . "$BACKUP_ENV_FILE"
        set +a
    fi
    "$APP_DIR/deploy/backup/backup.sh"
)

# grava APP_IMAGE no deploy/.env, para um "compose up" manual usar a mesma imagem
set_app_image() (
    umask 077
    env_file="$APP_DIR/deploy/.env"
    tmp="$env_file.tmp"
    { grep -v '^APP_IMAGE=' "$env_file" || [ $? -eq 1 ]; } >"$tmp" &&
        echo "APP_IMAGE=$1" >>"$tmp" &&
        mv "$tmp" "$env_file"
)

wait_healthy() {
    local deadline=$((SECONDS + HEALTH_TIMEOUT)) container status
    while [ "$SECONDS" -lt "$deadline" ]; do
        container=$(compose ps -q app 2>>"$DEPLOY_LOG")
        if [ -n "$container" ]; then
            status=$(docker inspect -f '{{.State.Health.Status}}' "$container" 2>>"$DEPLOY_LOG")
            [ "$status" != healthy ] || return 0
        fi
        sleep 2
    done
    return 1
}

# Sobe so' a aplicacao: no "up" completo o Caddy espera ela ficar saudavel, e a
# espera aqui precisa de um prazo.
start_app() {
    quiet compose up -d --no-build app && wait_healthy
}

# $1 = commit de onde se vem. O Caddyfile e' montado como arquivo: o checkout troca o
# arquivo, e o container so' enxerga o novo se for recriado.
start_rest() {
    quiet compose up -d --no-build || return 1
    if ! git diff --quiet "$1" HEAD -- deploy/Caddyfile; then
        quiet compose up -d --no-build --no-deps --force-recreate caddy || return 1
    fi
}

version=${1-${SSH_ORIGINAL_COMMAND-}}
# a unica entrada vinda de fora: so' passa uma versao exata
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
    echo "ERRO: informe uma versao no formato vX.Y.Z" >&2
    exit 2
}
[ "$#" -le 1 ] || { echo "ERRO: uso: gde-deploy vX.Y.Z" >&2; exit 2; }

umask 077
touch "$DEPLOY_LOG" || { echo "ERRO: nao consigo escrever o log do deploy" >&2; exit 1; }
exec 9>"$DEPLOY_LOG.lock"
flock -n 9 || die "ja' existe um deploy em andamento"

cd "$APP_DIR" || die "pasta da aplicacao nao encontrada"
[ -f deploy/.env ] || die "deploy/.env nao existe"
[ -z "$(git status --porcelain --untracked-files=no)" ] ||
    die "o repositorio no servidor tem alteracoes locais; nada foi alterado"

image="$IMAGE_REPO:$version"
log "deploy de $version"

# Tudo ate' o checkout pode falhar sem mudar o que esta' no ar.
quiet git fetch --quiet --force --tags origin || die "nao consegui buscar as versoes no GitHub"
git cat-file -e "refs/tags/$version:deploy/compose.yml" 2>/dev/null ||
    die "a versao $version nao existe ou nao tem deploy/compose.yml"
quiet docker pull "$image" || die "nao consegui baixar a imagem de $version; nada foi alterado"

log "fazendo backup antes da troca"
quiet run_backup || die "o backup falhou; nada foi alterado"

previous_commit=$(git rev-parse HEAD) || die "nao consegui ler a versao atual"
previous_image=
container=$(compose ps -q app 2>>"$DEPLOY_LOG")
[ -z "$container" ] || previous_image=$(docker inspect -f '{{.Config.Image}}' "$container" 2>>"$DEPLOY_LOG")

quiet git checkout --quiet --detach "refs/tags/$version" || die "nao consegui trocar para $version"

log "subindo $version"
if set_app_image "$image" && start_app; then
    start_rest "$previous_commit" ||
        die "$version esta' saudavel, mas o restante da stack nao subiu; veja o log no servidor"
    log "deploy de $version concluido"
    exit 0
fi

log "ERRO: $version nao ficou saudavel em ${HEALTH_TIMEOUT}s"
quiet compose logs --no-color --tail 200 app

[ -n "$previous_image" ] ||
    die "nao havia aplicacao no ar para voltar; veja o log no servidor"

log "voltando para a imagem anterior"
failed_commit=$(git rev-parse HEAD)
quiet git checkout --quiet --detach "$previous_commit" ||
    die "nao consegui voltar o repositorio; intervencao manual necessaria"
set_app_image "$previous_image" ||
    die "nao consegui voltar o deploy/.env; intervencao manual necessaria"
start_app && start_rest "$failed_commit" ||
    die "a imagem anterior tambem nao subiu; intervencao manual necessaria (o banco nao foi restaurado)"

die "$version falhou; a versao anterior voltou ao ar (o banco nao foi restaurado)"
