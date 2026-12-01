#!/usr/bin/env bash
# Lista a contagem exata de linhas de cada tabela, para comparar dois bancos.
#   table-counts.sh [banco]   (padrao: o banco principal)
set -euo pipefail
source "$(dirname "$0")/lib.sh"

in_db 'psql -U "$POSTGRES_USER" -d "${1:-$POSTGRES_DB}" -v ON_ERROR_STOP=1 -qtA -F" " -c "
    select table_name,
           (xpath('"'"'/row/c/text()'"'"', query_to_xml(
               format('"'"'select count(*) as c from %I.%I'"'"', table_schema, table_name),
               false, true, '"'"''"'"')))[1]::text::bigint
    from information_schema.tables
    where table_schema = '"'"'public'"'"' and table_type = '"'"'BASE TABLE'"'"'
    order by table_name"' "${1:-}"
