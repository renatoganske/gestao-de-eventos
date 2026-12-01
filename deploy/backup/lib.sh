# Funcoes compartilhadas pelos scripts de backup (ADR-0033). Usar com "source".
# O Compose le' deploy/.env sozinho; COMPOSE_PROJECT_NAME troca o projeto (testes).

DEPLOY_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

compose() {
    docker compose -f "$DEPLOY_DIR/compose.yml" "$@"
}

# Executa um comando no container do banco, onde POSTGRES_USER e POSTGRES_DB existem.
# Uso: in_db 'comando shell' [argumentos disponiveis como $1, $2...]
# A entrada fica fechada: "compose exec" consumiria a entrada do script (ex.: a
# confirmacao do restore.sh). Para enviar um arquivo, use in_db_stdin.
in_db() {
    in_db_stdin "$@" </dev/null
}

in_db_stdin() {
    local script=$1
    shift
    compose exec -T db sh -c "$script" sh "$@"
}

log() {
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"
}

die() {
    echo "ERRO: $*" >&2
    exit 1
}
