// Exporta os dados do Neon para um arquivo JSON, para importar em outro sistema.
//
// Só lê o banco (transação somente leitura). Usuários e senhas não são exportados.
// O arquivo tem dados de clientes: fica em api/.copy/ (fora do git).
//
// Uso (a URL do Neon tem a senha: só na linha de comando, nunca em arquivo):
//   $env:NEON_DATABASE_URL = 'postgresql://...'; npm run export:json
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildExport, EXPORT_TABLES } from '../tools/export-json.ts'
import { readNeon } from './read-neon.ts'

const connectionString = process.env.NEON_DATABASE_URL
if (!connectionString) {
  console.error('Uso: $env:NEON_DATABASE_URL = "<url>"; npm run export:json')
  process.exit(1)
}

const data = buildExport(await readNeon(connectionString, EXPORT_TABLES), new Date().toISOString())

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.copy')
const file = join(outDir, 'export.json')
mkdirSync(outDir, { recursive: true })
writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)

for (const [key, value] of Object.entries(data)) {
  if (Array.isArray(value)) console.log(`${key.padEnd(20)} ${value.length}`)
}
console.log(`Arquivo gravado em ${file}`)
