#!/usr/bin/env bash
# Teste de ponta a ponta dos scripts de backup, com PostgreSQL 18 real e um remoto
# rclone criptografado sobre uma pasta local (nao toca em conta nenhuma).
# Precisa de bash, docker com compose e rclone. Roda num projeto Compose proprio
# e descartavel. Ver deploy/backup/test/run-in-docker.sh para rodar no Windows.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
BACKUP_SCRIPTS=$(dirname "$HERE")
REPO=$(cd "$BACKUP_SCRIPTS/../.." && pwd)
WORK=$(mktemp -d)

export COMPOSE_PROJECT_NAME=gde-backup-test
export POSTGRES_PASSWORD=throwaway-test-only JWT_SECRET=unused-in-this-test APP_DOMAIN=localhost
export BACKUP_DIR="$WORK/local"
export RCLONE_CONFIG="$WORK/rclone.conf"
export BACKUP_REMOTE=cripto:

COMPOSE=(docker compose -f "$REPO/deploy/compose.yml")
FAILURES=0

cleanup() {
    "${COMPOSE[@]}" down -v >/dev/null 2>&1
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

refute() { # descricao, comando que DEVE falhar
    local description=$1
    shift
    if "$@" >"$WORK/last.log" 2>&1; then
        echo "FAIL - $description (o comando deveria ter falhado)"
        sed 's/^/       /' "$WORK/last.log"
        FAILURES=$((FAILURES + 1))
    else
        echo "ok   - $description"
    fi
}

sql() { # banco, comando
    "${COMPOSE[@]}" exec -T db psql -U gestao -d "$1" -v ON_ERROR_STOP=1 -qtAc "$2"
}

dumps() { find "$BACKUP_DIR" -maxdepth 1 -name 'db-*.dump' | wc -l; }
newest_dump() { find "$BACKUP_DIR" -maxdepth 1 -name 'db-*.dump' | sort | tail -1; }
remote_files() { rclone lsf "$BACKUP_REMOTE" --files-only; }
same_counts() { diff <("$BACKUP_SCRIPTS/table-counts.sh" "$1") <("$BACKUP_SCRIPTS/table-counts.sh" "$2"); }
equals() { [ "$1" = "$2" ] || { echo "esperado '$2', veio '$1'"; return 1; }; }

mkdir -p "$WORK/remote"
rclone config create cripto crypt remote="$WORK/remote" \
    password="$(rclone obscure throwaway-one)" password2="$(rclone obscure throwaway-two)" \
    --no-obscure >/dev/null

"${COMPOSE[@]}" up -d --wait db >/dev/null 2>&1 || { echo "FAIL - banco nao subiu"; exit 1; }

# schema real das migrations + alguns dados
for migration in $(ls "$REPO"/gestao-de-eventos/src/main/resources/db/migration/V*.sql | sort -V); do
    "${COMPOSE[@]}" exec -T db psql -U gestao -d gestaodeeventosdb -v ON_ERROR_STOP=1 -q <"$migration" >/dev/null \
        || { echo "FAIL - migration $migration"; exit 1; }
done
sql gestaodeeventosdb "create table amostra(id int primary key, nome text);
    insert into amostra select g, 'João ' || g from generate_series(1, 500) g;"

echo "# backup"
check "gera o backup e envia ao remoto" "$BACKUP_SCRIPTS/backup.sh"
check "existe 1 arquivo local" equals "$(dumps)" 1
check "existe 1 arquivo no remoto" equals "$(remote_files | wc -l)" 1
check "o arquivo local nao e' legivel por outros usuarios" equals "$(stat -c %a "$(newest_dump)")" 600
refute "no remoto o nome esta' criptografado" grep -rq 'db-' <(ls "$WORK/remote")
refute "no remoto o conteudo esta' criptografado" grep -rqa 'PGDMP' "$WORK/remote"

echo "# restauracao"
mkdir -p "$WORK/download"
rclone copy "$BACKUP_REMOTE" "$WORK/download"
DOWNLOADED=$(find "$WORK/download" -name 'db-*.dump')
check "restaura o arquivo baixado do remoto em restore_check" "$BACKUP_SCRIPTS/restore.sh" "$DOWNLOADED"
check "contagem de todas as tabelas e' igual" same_counts gestaodeeventosdb restore_check
check "acentos preservados" equals "$(sql restore_check "select nome from amostra where id = 7")" "João 7"
check "repetir a restauracao de conferencia funciona" "$BACKUP_SCRIPTS/restore.sh" "$DOWNLOADED"
head -c 3000 "$DOWNLOADED" >"$WORK/truncado.dump"
refute "arquivo truncado nao restaura" "$BACKUP_SCRIPTS/restore.sh" "$WORK/truncado.dump"

echo "# banco principal"
sql gestaodeeventosdb "delete from amostra where id > 100"
refute "recusa o banco principal sem --overwrite-main" "$BACKUP_SCRIPTS/restore.sh" "$DOWNLOADED" gestaodeeventosdb
refute "recusa com confirmacao errada" bash -c "echo errado | '$BACKUP_SCRIPTS/restore.sh' '$DOWNLOADED' --overwrite-main"
refute "arquivo truncado nao troca o banco principal" bash -c "echo gestaodeeventosdb | '$BACKUP_SCRIPTS/restore.sh' '$WORK/truncado.dump' --overwrite-main"
check "banco principal intacto apos as recusas" equals "$(sql gestaodeeventosdb 'select count(*) from amostra')" 100
check "sobrescreve com confirmacao" bash -c "echo gestaodeeventosdb | '$BACKUP_SCRIPTS/restore.sh' '$DOWNLOADED' --overwrite-main"
check "dados voltaram" equals "$(sql gestaodeeventosdb 'select count(*) from amostra')" 500
PREVIOUS=$(sql postgres "select datname from pg_database where datname like 'gestaodeeventosdb_antes_%'")
check "banco anterior foi preservado" equals "$(sql "$PREVIOUS" 'select count(*) from amostra')" 100

echo "# retencao"
touch -d '10 days ago' "$BACKUP_DIR/db-20000101T000000Z.dump"
touch -d '3 days ago' "$BACKUP_DIR/db-20000102T000000Z.dump"
echo x >"$WORK/x"
rclone copyto "$WORK/x" "${BACKUP_REMOTE}db-19990101T000000Z.dump"
touch -d '40 days ago' "$WORK/x"
rclone copyto "$WORK/x" "${BACKUP_REMOTE}db-19990102T000000Z.dump"
rclone copyto "$WORK/x" "${BACKUP_REMOTE}outro-arquivo.txt"
sleep 1
check "novo backup com arquivos antigos presentes" "$BACKUP_SCRIPTS/backup.sh"
refute "remove o local com mais de 7 dias" test -e "$BACKUP_DIR/db-20000101T000000Z.dump"
check "mantem o local recente" test -e "$BACKUP_DIR/db-20000102T000000Z.dump"
refute "remove do remoto o backup com mais de 30 dias" grep -qx db-19990102T000000Z.dump <(remote_files)
check "mantem no remoto arquivo que nao e' backup" grep -qx outro-arquivo.txt <(remote_files)

echo "# falhas"
touch -d '10 days ago' "$BACKUP_DIR/db-20000103T000000Z.dump"
BEFORE=$(dumps)
sleep 1
refute "falha no envio faz o script falhar" env BACKUP_REMOTE=inexistente: "$BACKUP_SCRIPTS/backup.sh"
check "falha no envio nao apaga backups antigos" test -e "$BACKUP_DIR/db-20000103T000000Z.dump"
check "o dump novo fica guardado localmente" equals "$(dumps)" "$((BEFORE + 1))"
refute "sem BACKUP_REMOTE o script falha" env -u BACKUP_REMOTE "$BACKUP_SCRIPTS/backup.sh"
"${COMPOSE[@]}" stop db >/dev/null 2>&1
BEFORE=$(dumps)
refute "banco parado faz o script falhar" "$BACKUP_SCRIPTS/backup.sh"
check "falha no dump nao cria arquivo" equals "$(dumps)" "$BEFORE"
check "falha no dump nao deixa arquivo parcial" equals "$(find "$BACKUP_DIR" -name '*.part' | wc -l)" 0
check "falha no dump nao apaga backups antigos" test -e "$BACKUP_DIR/db-20000103T000000Z.dump"

echo
if [ "$FAILURES" -eq 0 ]; then echo "TODOS OS TESTES PASSARAM"; else echo "$FAILURES FALHA(S)"; fi
exit "$((FAILURES > 0))"
