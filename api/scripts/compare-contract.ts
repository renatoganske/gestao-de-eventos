// Compara as respostas do Java (Render + Neon) e do Worker (wrangler dev + cópia no D1)
// para os mesmos GETs (etapa 7, ADR-0034). Só leitura: nenhuma rota de escrita é chamada.
//
// Antes: copiar o Neon para o D1 local (npm run copy:neon) e subir o Worker (npm run dev).
// Uso (senha só na linha de comando; o mesmo usuário existe nos dois, vindo da cópia):
//   $env:JAVA_API_URL = 'https://<endereço do Java>'; $env:COMPARE_USERNAME = '<usuario>'; $env:COMPARE_PASSWORD = '...'; npm run compare:contract
// Opcional: $env:WORKER_API_URL (padrão http://localhost:8787).
//
// O console mostra só contagens e rotas sem valores. O relatório com as diferenças tem
// dados reais e fica em api/.copy/ (fora do git).
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareResponses, type Outcome, type Response } from '../tools/contract-compare.ts'

const javaUrl = process.env.JAVA_API_URL?.replace(/\/$/, '')
const workerUrl = (process.env.WORKER_API_URL ?? 'http://localhost:8787').replace(/\/$/, '')
const username = process.env.COMPARE_USERNAME
const password = process.env.COMPARE_PASSWORD

if (!javaUrl || !username || !password) {
  console.error('Defina JAVA_API_URL, COMPARE_USERNAME e COMPARE_PASSWORD (ver o topo do script).')
  process.exit(1)
}

// O Render dorme sem uso: a primeira chamada pode levar uns 2 minutos.
const TIMEOUT_MS = 180_000

async function login(base: string): Promise<string> {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (response.status !== 200) throw new Error(`Login falhou em ${base}: status ${response.status}`)
  return ((await response.json()) as { token: string }).token
}

console.log('Entrando nas duas APIs (o Java pode demorar se estiver dormindo)...')
const [javaToken, workerToken] = await Promise.all([login(javaUrl), login(workerUrl)])

async function get(base: string, token: string, path: string): Promise<Response> {
  const response = await fetch(`${base}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const text = await response.text()
  let body: unknown = text
  try {
    body = text === '' ? null : JSON.parse(text)
  } catch {
    // Corpo que não é JSON é comparado como texto.
  }
  return { status: response.status, body }
}

/** Uma chamada: `label` vai para o console (sem valores reais); `path` só para o relatório. */
type Check = { label: string; path: string }
type Result = Check & { outcome: Outcome }
const results: Result[] = []

/** Chama as duas APIs para cada rota, poucas por vez para não sobrecarregar o Render. */
async function run(checks: Check[]) {
  const queue = [...checks]
  const worker = async () => {
    for (let check = queue.shift(); check; check = queue.shift()) {
      const [java, ts] = await Promise.all([get(javaUrl!, javaToken, check.path), get(workerUrl, workerToken, check.path)])
      results.push({ ...check, outcome: compareResponses(java, ts) })
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
}

/** Lista do Java, usada para montar as chamadas seguintes com ids reais. */
async function javaList<T>(path: string): Promise<T[]> {
  const response = await get(javaUrl!, javaToken, path)
  if (response.status !== 200 || !Array.isArray(response.body)) throw new Error(`GET ${path} no Java: status ${response.status}`)
  return response.body as T[]
}

const check = (label: string, path: string): Check => ({ label, path })
const sample = <T>(items: T[], size: number) => items.slice(0, size)

// --- 1. Listas, opções e cada registro por id --------------------------------------------------
const RESOURCES = ['event-types', 'professional-types', 'specialty-tags', 'customers', 'event-venues', 'hds', 'professionals', 'events']
const ids: Record<string, string[]> = {}
const checks: Check[] = []
for (const resource of RESOURCES) {
  const list = await javaList<{ id: string }>(`/api/${resource}`)
  ids[resource] = list.map((item) => item.id)
  checks.push(check(`GET /api/${resource}`, `/api/${resource}`))
  for (const id of ids[resource]) checks.push(check(`GET /api/${resource}/{id}`, `/api/${resource}/${id}`))
}
for (const resource of ['customers', 'event-venues', 'hds', 'professionals']) {
  checks.push(check(`GET /api/${resource}/options`, `/api/${resource}/options`))
}
checks.push(check('GET /api/hds/near-capacity', '/api/hds/near-capacity'))
checks.push(check('GET /api/dashboard/summary', '/api/dashboard/summary'))
checks.push(check('GET /api/events/upcoming', '/api/events/upcoming'))
checks.push(check('GET /api/events/upcoming?limit=50', '/api/events/upcoming?limit=50'))

// --- 2. Busca de profissionais por tipo e especialidade -----------------------------------------
checks.push(check('GET /api/professionals/search', '/api/professionals/search'))
for (const id of ids['professional-types']) checks.push(check('GET /api/professionals/search?typeId', `/api/professionals/search?typeId=${id}`))
for (const id of ids['specialty-tags']) {
  checks.push(check('GET /api/professionals/search?specialtyTagId', `/api/professionals/search?specialtyTagId=${id}`))
}

// --- 3. Busca de eventos: ordenações, paginação e filtros ----------------------------------------
const search = (label: string, query: string) => check(`GET /api/events/search?${label}`, `/api/events/search?${query}`)
const eventCount = ids.events.length
checks.push(search('(padrão)', ''))
for (const key of ['code', 'customer', 'venues', 'type', 'date', 'hd', 'status']) {
  for (const direction of ['asc', 'desc']) {
    // Todas as páginas de 500, para a ordenação ser conferida na lista inteira.
    for (let page = 0; page * 500 < Math.max(eventCount, 1); page++) {
      checks.push(search(`sort=${key},${direction}&size=500`, `sort=${key},${direction}&size=500&page=${page}`))
    }
  }
}
checks.push(search('size=7&page=1', 'size=7&page=1'), search('page além do fim', 'page=9999'))
for (const id of ids['event-types']) checks.push(search('eventTypeId', `eventTypeId=${id}&size=500`))
for (const id of ids.hds) checks.push(search('hdId', `hdId=${id}&size=500`))
for (const id of sample(ids['event-venues'], 30)) checks.push(search('venueId', `venueId=${id}&size=500`))
for (const id of sample(ids.customers, 30)) checks.push(search('customerId', `customerId=${id}&size=500`))
for (const id of sample(ids.professionals, 30)) checks.push(search('professionalId', `professionalId=${id}&size=500`))
for (const status of ['PENDING', 'DELIVERED', 'ARCHIVED']) checks.push(search(`deliveryStatus=${status}`, `deliveryStatus=${status}&size=500`))
for (const flag of ['daytimeWedding', 'outdoorWedding']) {
  for (const value of ['true', 'false']) checks.push(search(`${flag}=${value}`, `${flag}=${value}&size=500`))
}
for (const [from, to] of [['2020-01-01', '2020-12-31'], ['2024-01-01', '2024-12-31'], ['2025-01-01', ''], ['', '2019-12-31']]) {
  const query = [from && `from=${from}`, to && `to=${to}`].filter(Boolean).join('&')
  checks.push(search(query, `${query}&size=500`))
}
// Texto: pedaços de códigos e nomes reais (no console aparece só o nome do filtro).
const events = await javaList<{ eventCode: string | null }>('/api/events')
const customers = await javaList<{ name: string }>('/api/customers')
const fragments = (values: string[]) =>
  [...new Set(values.filter((v) => v.length >= 3).flatMap((v) => [v.slice(0, 3), v.slice(-3).toUpperCase()]))].slice(0, 15)
const codeFragments = fragments(events.map((e) => e.eventCode ?? ''))
const nameFragments = fragments(customers.map((c) => c.name))
for (const text of codeFragments) checks.push(search('eventCode=<trecho>', `eventCode=${encodeURIComponent(text)}&size=500`))
for (const text of nameFragments) checks.push(search('customerName=<trecho>', `customerName=${encodeURIComponent(text)}&size=500`))
for (const text of [...codeFragments.slice(0, 5), ...nameFragments.slice(0, 5)]) {
  checks.push(search('q=<trecho>', `q=${encodeURIComponent(text)}&size=500`))
}

console.log(`Comparando ${checks.length} chamadas...`)
await run(checks)

// --- 4. Resultado ---------------------------------------------------------------------------------
const byKind = (kind: Outcome['kind']) => results.filter((r) => r.outcome.kind === kind)
/** Rota e, para "só ordem", a lista que muda (sem índices nem valores): seguro para o console. */
const where = (r: Result) => (r.outcome.kind === 'order' ? `${r.label}  ${r.outcome.path.replace(/\[\d+\]/g, '[]')}` : r.label)
const summarize = (items: Result[]) => {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(where(item), (counts.get(where(item)) ?? 0) + 1)
  return [...counts].sort().map(([label, count]) => `  ${label}  (${count})`)
}
const order = byKind('order')
const different = byKind('different')
console.log(`\nIguais: ${byKind('equal').length}  Só ordem: ${order.length}  Diferentes: ${different.length}`)
if (order.length > 0) console.log('\nSó a ordem muda (conferir se é a ordem sem acento aprovada):', ...summarize(order).map((l) => `\n${l}`))
if (different.length > 0) console.log('\nDiferentes:', ...summarize(different).map((l) => `\n${l}`))

const reportDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.copy')
mkdirSync(reportDir, { recursive: true })
const report = join(reportDir, 'compare-report.md')
const detail = (r: Result) =>
  r.outcome.kind === 'different'
    ? `- \`${r.path}\` em \`${r.outcome.path}\`: Java ${JSON.stringify(r.outcome.java)} / Worker ${JSON.stringify(r.outcome.worker)}`
    : `- \`${r.path}\` em \`${r.outcome.kind === 'order' ? r.outcome.path : ''}\``
writeFileSync(
  report,
  [
    `# Comparação Java × Worker (${new Date().toISOString()})`,
    '',
    `Iguais: ${byKind('equal').length} · Só ordem: ${order.length} · Diferentes: ${different.length}`,
    '',
    '## Diferentes',
    ...different.map(detail),
    '',
    '## Só ordem',
    ...order.map(detail),
    '',
  ].join('\n'),
)
console.log(`\nRelatório com os detalhes (tem dados reais, não compartilhe): ${report}`)
process.exit(different.length > 0 ? 1 : 0)
