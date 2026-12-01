#!/usr/bin/env bash
# Teste do gde-deploy.sh com Docker real: um registro local descartavel, imagens
# falsas (saudavel e doente), um repositorio git de mentira com tags e um backup
# simulado. Nao toca na VPS, no GitHub nem no GHCR.
# Ver deploy/release/test/run-in-docker.sh para rodar no Windows.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=$(dirname "$HERE")/gde-deploy.sh
WORK=$(mktemp -d)
REGISTRY_NAME=gde-deploy-test-registry
REGISTRY_PORT=${REGISTRY_PORT:-5055}

export COMPOSE_PROJECT_NAME=gde-deploy-test
export APP_DIR="$WORK/server"
export IMAGE_REPO="localhost:$REGISTRY_PORT/gde-deploy-test"
export BACKUP_ENV_FILE="$WORK/backup.env"
export DEPLOY_LOG="$WORK/deploy.log"
export HEALTH_TIMEOUT=25
unset APP_IMAGE SSH_ORIGINAL_COMMAND
FAILURES=0

cleanup() {
    [ ! -f "$APP_DIR/deploy/compose.yml" ] ||
        docker compose -f "$APP_DIR/deploy/compose.yml" down -v -t 1 >/dev/null 2>&1
    docker rm -f "$REGISTRY_NAME" >/dev/null 2>&1
    docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$IMAGE_REPO:" | xargs -r docker rmi -f >/dev/null 2>&1
    rm -rf "$WORK"
}
trap cleanup EXIT

check() { # descricao, comando...
    local description=$1
    shift
    if "$@" >"$WORK/last.log" 2>&1; then
        echo "ok   - $description"
    else
        echo "FAIL - $description"
        sed 's/^/       /' "$WORK/last.log"
        FAILURES=$((FAILURES + 1))
    fi
}

equals() { [ "$1" = "$2" ] || { echo "esperado '$2', veio '$1'"; return 1; }; }
contains() { grep -qF -- "$2" <<<"$1" || { echo "nao contem '$2': $1"; return 1; }; }
lacks() { ! grep -qF -- "$2" <<<"$1" || { echo "nao deveria conter '$2'"; return 1; }; }

deploy() { # preenche OUTPUT e STATUS
    OUTPUT=$(bash "$SCRIPT" "$@" 2>&1)
    STATUS=$?
}

compose() { docker compose -f "$APP_DIR/deploy/compose.yml" "$@"; }
container_of() { compose ps -q "$1"; }
running_image() { docker inspect -f '{{.Config.Image}}' "$(container_of app)"; }
health() { docker inspect -f '{{.State.Health.Status}}' "$(container_of app)"; }
env_image() { grep '^APP_IMAGE=' "$APP_DIR/deploy/.env"; }
head_tag() { git -C "$APP_DIR" describe --tags --exact-match HEAD; }
backups() { cat "$WORK/backups" 2>/dev/null | wc -l | tr -d ' '; }

publish_image() { # versao, comando do healthcheck
    printf 'FROM alpine:3\nHEALTHCHECK --interval=1s --retries=3 CMD %s\nCMD ["sh", "-c", "echo dado-sensivel-do-log; sleep 3600"]\n' "$2" |
        docker build -q -t "$IMAGE_REPO:$1" - >/dev/null &&
        docker push -q "$IMAGE_REPO:$1" >/dev/null &&
        docker rmi "$IMAGE_REPO:$1" >/dev/null
}

commit_tag() { # tag
    git -C "$WORK/origin" add -A &&
        git -C "$WORK/origin" commit -qm "$1" --allow-empty &&
        git -C "$WORK/origin" tag "$1"
}

# ---- preparacao ----
docker rm -f "$REGISTRY_NAME" >/dev/null 2>&1
docker run -d --name "$REGISTRY_NAME" -p "127.0.0.1:$REGISTRY_PORT:5000" registry:2 >/dev/null ||
    { echo "FAIL - registro local nao subiu"; exit 1; }
sleep 3

git config --global user.email test@example.invalid
git config --global user.name test
git config --global init.defaultBranch main

mkdir -p "$WORK/origin/deploy/backup"
git -C "$WORK/origin" init -q
printf 'deploy/.env\n' >"$WORK/origin/.gitignore"
cat >"$WORK/origin/deploy/compose.yml" <<'YAML'
services:
  db:
    image: alpine:3
    command: sleep 3600
  app:
    image: ${APP_IMAGE:?}
    depends_on: [db]
  caddy:
    image: alpine:3
    command: sleep 3600
    depends_on:
      app:
        condition: service_healthy
YAML
echo 'versao 1' >"$WORK/origin/deploy/Caddyfile"
cat >"$WORK/origin/deploy/backup/backup.sh" <<SH
#!/usr/bin/env bash
echo detalhe-do-backup "\$BACKUP_REMOTE"
[ ! -e "$WORK/backup-quebrado" ] || exit 1
echo feito >>"$WORK/backups"
SH
chmod +x "$WORK/origin/deploy/backup/backup.sh"
echo 'BACKUP_REMOTE=remoto-de-teste:' >"$BACKUP_ENV_FILE"
commit_tag v1.0.0
git clone -q "$WORK/origin" "$APP_DIR"
# senha sem quebra de linha no final: nao pode ser emendada com o APP_IMAGE
printf 'SEGREDO=nao-mexer' >"$APP_DIR/deploy/.env"
chmod 600 "$APP_DIR/deploy/.env"

# tags criadas depois do clone: o script precisa busca-las
echo 'versao 2' >"$WORK/origin/deploy/Caddyfile"
commit_tag v1.1.0
commit_tag v1.2.0   # imagem doente
commit_tag v1.3.0   # sem imagem publicada

publish_image v1.0.0 true || { echo "FAIL - nao publiquei a imagem de teste"; exit 1; }
publish_image v1.1.0 true
publish_image v1.2.0 false

echo "# entrada"
for bad in "" "latest" "1.0.0" "v1.0" 'v1.0.0; touch /tmp/invadido' 'v1.0.0 extra' $'v1.0.0\nid' '--help'; do
    deploy "$bad"
    check "recusa a versao $(printf %q "$bad")" equals "$STATUS" 2
done
SSH_ORIGINAL_COMMAND='bash -i' deploy
check "recusa comando arbitrario vindo pelo SSH" equals "$STATUS" 2
deploy v1.0.0 v1.1.0
check "recusa dois argumentos" equals "$STATUS" 2
check "entrada invalida nao gera backup" equals "$(backups)" 0

echo "# primeiro deploy, pela chave do GitHub"
SSH_ORIGINAL_COMMAND=v1.0.0 deploy
check "deploy via SSH_ORIGINAL_COMMAND funciona" equals "$STATUS" 0
check "aplicacao saudavel" equals "$(health)" healthy
check "roda a imagem pedida" equals "$(running_image)" "$IMAGE_REPO:v1.0.0"
check "o restante da stack subiu" test -n "$(container_of caddy)"
check "fez um backup" equals "$(backups)" 1
check "gravou a imagem no .env" equals "$(env_image)" "APP_IMAGE=$IMAGE_REPO:v1.0.0"
check "preservou o resto do .env" grep -qx 'SEGREDO=nao-mexer' "$APP_DIR/deploy/.env"
check ".env continua restrito" equals "$(stat -c %a "$APP_DIR/deploy/.env")" 600
check "a saida publica nao tem o detalhe do backup" lacks "$OUTPUT" detalhe-do-backup
check "o detalhe, com o env do backup, fica no servidor" grep -q 'detalhe-do-backup remoto-de-teste:' "$DEPLOY_LOG"

echo "# atualizacao"
CADDY_BEFORE=$(container_of caddy)
deploy v1.1.0
check "atualiza para v1.1.0" equals "$STATUS" 0
check "roda a imagem nova" equals "$(running_image)" "$IMAGE_REPO:v1.1.0"
check "o repositorio foi para a tag" equals "$(head_tag)" v1.1.0
check "APP_IMAGE aparece uma vez so'" equals "$(grep -c '^APP_IMAGE=' "$APP_DIR/deploy/.env")" 1
check "recria o caddy quando o Caddyfile muda" test "$CADDY_BEFORE" != "$(container_of caddy)"

echo "# versao doente"
deploy v1.2.0
check "o deploy falha" equals "$STATUS" 1
check "avisa que voltou" contains "$OUTPUT" "a versao anterior voltou ao ar"
check "a imagem anterior esta' no ar" equals "$(running_image)" "$IMAGE_REPO:v1.1.0"
check "e saudavel" equals "$(health)" healthy
check ".env voltou" equals "$(env_image)" "APP_IMAGE=$IMAGE_REPO:v1.1.0"
check "repositorio voltou" equals "$(git -C "$APP_DIR" rev-parse HEAD)" "$(git -C "$APP_DIR" rev-parse v1.1.0)"
check "logs da aplicacao nao vazam na saida publica" lacks "$OUTPUT" dado-sensivel-do-log
check "logs da aplicacao ficam no servidor" grep -q dado-sensivel-do-log "$DEPLOY_LOG"

echo "# falhas antes da troca: nada muda"
APP_BEFORE=$(container_of app)
unchanged() {
    equals "$(container_of app)" "$APP_BEFORE" &&
        equals "$(env_image)" "APP_IMAGE=$IMAGE_REPO:v1.1.0" &&
        equals "$(git -C "$APP_DIR" rev-parse HEAD)" "$(git -C "$APP_DIR" rev-parse v1.1.0)"
}
touch "$WORK/backup-quebrado"
deploy v1.0.0
check "backup com erro interrompe o deploy" contains "$OUTPUT" "o backup falhou"
check "com codigo de erro" equals "$STATUS" 1
check "nada mudou" unchanged
rm "$WORK/backup-quebrado"

deploy v1.3.0
check "imagem inexistente interrompe o deploy" contains "$OUTPUT" "nao consegui baixar a imagem"
check "nada mudou" unchanged

deploy v9.9.9
check "tag inexistente e' recusada" contains "$OUTPUT" "nao existe"
check "nada mudou" unchanged

echo 'editado no servidor' >>"$APP_DIR/deploy/Caddyfile"
deploy v1.0.0
check "alteracao local no servidor interrompe o deploy" contains "$OUTPUT" "alteracoes locais"
git -C "$APP_DIR" checkout -q -- deploy/Caddyfile
check "nada mudou" unchanged

exec 8>"$DEPLOY_LOG.lock"
flock -n 8
deploy v1.0.0 8>&-
check "recusa deploy simultaneo" contains "$OUTPUT" "ja' existe um deploy em andamento"
exec 8>&-
check "nada mudou" unchanged

echo "# volta manual"
deploy v1.0.0
check "publicar a versao anterior funciona" equals "$STATUS" 0
check "roda a imagem anterior" equals "$(running_image)" "$IMAGE_REPO:v1.0.0"

echo
if [ "$FAILURES" -eq 0 ]; then echo "TODOS OS TESTES PASSARAM"; else echo "$FAILURES FALHA(S)"; fi
exit "$((FAILURES > 0))"
