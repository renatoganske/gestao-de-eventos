// Cria o usuario de login, ou troca a senha se ele ja existir. O Worker nao tem "boot"
// para semear o admin como o AdminUserSeeder do Java; em producao o usuario vem da copia
// do Neon (etapa 7), e este comando fica como via de recuperacao de acesso.
//
// Uso (a senha so na linha de comando, nunca em arquivo):
//   $env:NEW_USER_PASSWORD = '...'; npm run user:create -- <usuario>            # banco local
//   $env:NEW_USER_PASSWORD = '...'; npm run user:create -- <usuario> --remote   # producao
import bcrypt from 'bcryptjs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const args = process.argv.slice(2)
const remote = args.includes('--remote')
const username = args.find((arg) => !arg.startsWith('--'))
const password = process.env.NEW_USER_PASSWORD

if (!username || !password) {
  console.error('Uso: NEW_USER_PASSWORD=<senha> npm run user:create -- <usuario> [--remote]')
  process.exit(1)
}

// Custo 10, o mesmo do BCryptPasswordEncoder do Spring.
const hash = bcrypt.hashSync(password, 10)
const quote = (value) => `'${value.replaceAll("'", "''")}'`
const sql =
  `insert into tb_app_user (id, username, password_hash) values (${quote(randomUUID())}, ${quote(username)}, ${quote(hash)}) ` +
  `on conflict (username) do update set password_hash = excluded.password_hash`

// O wrangler nao exporta bin/wrangler.js; o caminho sai da pasta do pacote.
const wranglerPackage = createRequire(import.meta.url).resolve('wrangler/package.json')
const wrangler = join(dirname(wranglerPackage), 'bin', 'wrangler.js')
execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', remote ? '--remote' : '--local', '--command', sql], {
  stdio: 'inherit',
})
console.log(`Usuario '${username}' gravado no banco ${remote ? 'de producao' : 'local'}.`)
