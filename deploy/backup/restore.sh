#!/usr/bin/env bash
# Restaura um backup (ADR-0033).
#
#   restore.sh <arquivo.dump>                     em "restore_check", para conferencia
#   restore.sh <arquivo.dump> --overwrite-main    no banco principal (pede confirmacao)
#
# Ao trocar o banco principal nada e' apagado: o backup e' restaurado em um banco
# temporario e, so' se der certo, o atual e' renomeado para <banco>_antes_<data>.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

usage="uso: restore.sh <arquivo.dump> [--overwrite-main]"
file=${1:?$usage}
mode=${2:-}
[ -f "$file" ] || die "arquivo nao encontrado: $file"
[ "$#" -le 2 ] && { [ -z "$mode" ] || [ "$mode" = --overwrite-main ]; } || die "$usage"

main_db=$(in_db 'printf %s "$POSTGRES_DB"')

# cria o banco $1 do zero e restaura nele; remove o banco se a restauracao falhar
restore_into() {
    in_db 'dropdb -U "$POSTGRES_USER" --if-exists "$1" && createdb -U "$POSTGRES_USER" "$1"' "$1"
    if ! in_db_stdin 'pg_restore -U "$POSTGRES_USER" -d "$1" --no-owner --no-privileges --exit-on-error' "$1" <"$file"; then
        in_db 'dropdb -U "$POSTGRES_USER" --if-exists "$1"' "$1"
        die "a restauracao falhou"
    fi
}

if [ -z "$mode" ]; then
    restore_into restore_check
    log "restaurado em restore_check (o banco principal nao foi alterado)"
    exit 0
fi

[ -z "$(compose ps --status running -q app)" ] \
    || die "pare a aplicacao antes: docker compose -f deploy/compose.yml stop app"

echo "Isto troca o banco principal '$main_db' pelo conteudo de $(basename "$file")."
printf 'Digite o nome do banco para confirmar: '
read -r answer
[ "$answer" = "$main_db" ] || die "confirmacao diferente; nada foi alterado"

restore_into restore_tmp
previous="${main_db}_antes_$(date -u +%Y%m%d%H%M%S)"
in_db 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -q \
    -v main="$1" -v previous="$2" <<SQL
BEGIN;
ALTER DATABASE :"main" RENAME TO :"previous";
ALTER DATABASE restore_tmp RENAME TO :"main";
COMMIT;
SQL' "$main_db" "$previous"

log "banco '$main_db' restaurado; o anterior ficou em '$previous'"
