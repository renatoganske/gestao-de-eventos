// Copia os dados do Neon (Postgres do Java) para o D1 (etapa 7, ADR-0034).
//
// Lê as 13 tabelas numa transação só de leitura, converte os tipos, preenche as colunas
// *_norm/*_sort, aplica o SQL no D1 e confere as contagens de cada tabela.
//
// Uso (a URL do Neon tem a senha: só na linha de comando, nunca em arquivo):
//   $env:NEON_DATABASE_URL = 'postgresql://...'; npm run copy:neon                 # D1 local
//   $env:NEON_DATABASE_URL = 'postgresql://...'; npm run copy:neon -- --replace    # apaga o que houver antes
//   $env:NEON_DATABASE_URL = 'postgresql://...'; npm run copy:neon -- --remote     # D1 de produção (virada)
//
// Sem --replace, recusa um D1 que já tenha eventos. O arquivo SQL gerado tem dados de
// clientes e o hash da senha: fica em api/.copy/ (fora do git) e é apagado ao final.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { buildCopySql, countSql, selectSql, TABLES, type TableRows } from '../tools/neon-to-d1.ts'

const args = process.argv.slice(2)
const remote = args.includes('--remote')
const replace = args.includes('--replace')
const target = remote ? 'D1 de produção' : 'D1 local'
const connectionString = process.env.NEON_DATABASE_URL

if (!connectionString) {
  console.error('Uso: $env:NEON_DATABASE_URL = "<url>"; npm run copy:neon -- [--replace] [--remote]')
  process.exit(1)
}

const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const wrangler = join(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin', 'wrangler.js')

/** Roda `wrangler d1 execute` no banco escolhido e devolve as linhas do último comando. */
function d1(extra: string[]): Record<string, number>[] {
  const output = execFileSync(
    process.execPath,
    [wrangler, 'd1', 'execute', 'DB', remote ? '--remote' : '--local', '--json', '--yes', ...extra],
    { cwd: apiDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 },
  )
  const results = JSON.parse(output) as { results: Record<string, number>[] }[]
  return results[results.length - 1].results
}

// 1. O D1 de destino precisa estar vazio, ou a cópia substitui o que houver.
const existing = d1(['--command', 'select count(*) as n from tb_event'])[0].n
if (existing > 0 && !replace) {
  console.error(`O ${target} já tem ${existing} eventos. Rode de novo com --replace para apagar e copiar.`)
  process.exit(1)
}

// 2. Leitura do Neon: uma transação só de leitura, para as 13 tabelas saírem do mesmo instante.
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value) // date como 'AAAA-MM-DD', sem fuso
const client = new pg.Client({ connectionString })
await client.connect()
const data: TableRows[] = []
try {
  await client.query('begin transaction isolation level repeatable read read only')
  for (const table of TABLES) {
    const { rows } = await client.query(selectSql(table))
    data.push({ table, rows })
  }
  await client.query('commit')
} finally {
  await client.end()
}
for (const { table, rows } of data) console.log(`Neon  ${table.name.padEnd(26)} ${rows.length}`)

// 3. Conversão e gravação. O arquivo é apagado mesmo se a gravação falhar.
const copyDir = join(apiDir, '.copy')
const sqlFile = join(copyDir, 'neon-data.sql')
mkdirSync(copyDir, { recursive: true })
try {
  writeFileSync(sqlFile, buildCopySql(data, { replace }))
  console.log(`Gravando no ${target}...`)
  d1(['--file', sqlFile])
} finally {
  rmSync(sqlFile, { force: true })
}

// 4. Contagens: cada tabela do D1 precisa ter as linhas lidas do Neon.
const counts = d1(['--command', countSql()])[0]
let mismatches = 0
for (const { table, rows } of data) {
  const ok = counts[table.name] === rows.length
  if (!ok) mismatches++
  console.log(`D1    ${table.name.padEnd(26)} ${counts[table.name]}${ok ? '' : `  <- esperado ${rows.length}`}`)
}
if (mismatches > 0) {
  console.error(`${mismatches} tabela(s) com contagem diferente do Neon.`)
  process.exit(1)
}
console.log(`Cópia concluída: as 13 tabelas do ${target} batem com o Neon.`)
