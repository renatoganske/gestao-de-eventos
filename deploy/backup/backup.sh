#!/usr/bin/env bash
# Backup diario do banco (ADR-0033): pg_dump, conferencia do arquivo, copia fora da
# VPS com rclone e, so' depois de tudo dar certo, limpeza dos antigos.
#
# BACKUP_REMOTE          obrigatorio: destino rclone, de preferencia do tipo crypt
# BACKUP_DIR             pasta local (padrao: ~/backups)
# BACKUP_LOCAL_DAYS      retencao local em dias (padrao: 7)
# BACKUP_REMOTE_DAYS     retencao remota em dias (padrao: 30)
set -euo pipefail
source "$(dirname "$0")/lib.sh"

: "${BACKUP_REMOTE:?defina BACKUP_REMOTE (ex.: gde-backup:)}"
BACKUP_DIR=${BACKUP_DIR:-$HOME/backups}
BACKUP_LOCAL_DAYS=${BACKUP_LOCAL_DAYS:-7}
BACKUP_REMOTE_DAYS=${BACKUP_REMOTE_DAYS:-30}

umask 077
mkdir -p "$BACKUP_DIR"

file="$BACKUP_DIR/db-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f "$file.part"' EXIT
[ ! -e "$file" ] || die "ja' existe $file"

log "gerando $file"
in_db 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' >"$file.part"

# Le o arquivo inteiro: "pg_restore --list" so' olha o indice e aceitaria um dump cortado.
in_db_stdin 'pg_restore -f /dev/null' <"$file.part" || die "o dump gerado nao pode ser lido"
mv "$file.part" "$file"

log "enviando para $BACKUP_REMOTE"
rclone copy "$file" "$BACKUP_REMOTE"

# Daqui para baixo so' roda se o backup novo ja' esta' nos dois lugares.
log "limpando backups antigos"
find "$BACKUP_DIR" -maxdepth 1 -name 'db-*.dump' -mmin "+$((BACKUP_LOCAL_DAYS * 1440))" -delete
rclone delete "$BACKUP_REMOTE" --min-age "${BACKUP_REMOTE_DAYS}d" --include '/db-*.dump'

log "backup concluido: $(basename "$file") ($(stat -c %s "$file") bytes)"
