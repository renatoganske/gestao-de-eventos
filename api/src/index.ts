// Prova de conceito (etapa 0 de docs/plano-reescrita-typescript.md). So mede; nao e a API.
// Rotas:
//   POST /poc/login         { username, password } -> confere o hash bcrypt, devolve o tempo gasto
//   GET  /poc/search        mesma busca paginada do Java (filtros, ordenacao, pagina) -> linhas lidas
//   GET  /poc/dashboard     as tres contagens do dashboard -> linhas lidas
//   GET  /poc/names         nomes de clientes na ordem da coluna normalizada (acentos)
import bcrypt from 'bcryptjs'
import { Hono } from 'hono'

type Env = { DB: D1Database }
type Bind = string | number | null

const app = new Hono<{ Bindings: Env }>()

/** Soma as linhas lidas e o tempo de SQL de varios resultados do D1. */
function cost(results: D1Result[]) {
  return {
    queries: results.length,
    rowsRead: results.reduce((total, r) => total + (r.meta.rows_read ?? 0), 0),
    sqlMs: Number(results.reduce((total, r) => total + (r.meta.duration ?? 0), 0).toFixed(2)),
  }
}

app.post('/poc/login', async (c) => {
  const { username, password } = await c.req.json<{ username: string; password: string }>()
  const user = await c.env.DB.prepare('select password_hash from tb_app_user where username = ?')
    .bind(username)
    .first<{ password_hash: string }>()
  const started = Date.now()
  const ok = user ? await bcrypt.compare(password, user.password_hash) : false
  // Em producao Date.now() so avanca com I/O; o tempo de CPU real fica nos logs do Worker.
  return c.json({ ok, bcryptMs: Date.now() - started })
})

const escapeLike = (s: string) => `%${s.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`

app.get('/poc/search', async (c) => {
  const q = c.req.query()
  const where: string[] = []
  const args: Bind[] = []
  if (q.hdId) { where.push('e.hd_id = ?'); args.push(q.hdId) }
  if (q.eventTypeId) { where.push('e.event_type_id = ?'); args.push(q.eventTypeId) }
  if (q.deliveryStatus) { where.push('e.delivery_status = ?'); args.push(q.deliveryStatus) }
  if (q.from) { where.push('e.event_date >= ?'); args.push(q.from) }
  if (q.to) { where.push('e.event_date <= ?'); args.push(q.to) }
  if (q.customerId) { where.push('exists (select 1 from tb_event_customer ec where ec.event_id = e.id and ec.customer_id = ?)'); args.push(q.customerId) }
  if (q.venueId) { where.push('exists (select 1 from tb_event_event_venue ev where ev.event_id = e.id and ev.event_venue_id = ?)'); args.push(q.venueId) }
  if (q.q) {
    where.push(`(e.event_code_norm like ? escape '\\' or exists (select 1 from tb_event_customer ec join tb_customer cu on cu.id = ec.customer_id
      where ec.event_id = e.id and cu.name_norm like ? escape '\\'))`)
    args.push(escapeLike(q.q), escapeLike(q.q))
  }
  const whereSql = where.length ? `where ${where.join(' and ')}` : ''

  const [key, dir = 'asc'] = (q.sort ?? 'date,desc').split(',')
  const sortExpr: Record<string, string> = {
    date: 'e.event_date',
    code: 'e.event_code_norm',
    status: 'e.delivery_status',
    type: '(select t.name_norm from tb_event_type t where t.id = e.event_type_id)',
    hd: '(select h.name_norm from tb_hd h where h.id = e.hd_id)',
    venues: `(select min(v.name_norm) from tb_event_event_venue ev join tb_event_venue v on v.id = ev.event_venue_id where ev.event_id = e.id)`,
    customer: `coalesce(
      (select min(cu.name_norm) from tb_event_customer ec join tb_customer cu on cu.id = ec.customer_id where ec.event_id = e.id and ec.contracting = 1),
      (select min(cu.name_norm) from tb_event_customer ec join tb_customer cu on cu.id = ec.customer_id where ec.event_id = e.id))`,
  }
  const column = sortExpr[key]
  if (!column) return c.json({ error: `sort invalido: ${key}` }, 400)
  const size = Math.min(Number(q.size ?? 50), 500)
  const page = Number(q.page ?? 0)

  const db = c.env.DB
  const [count, rows] = await db.batch([
    db.prepare(`select count(*) as total from tb_event e ${whereSql}`).bind(...args),
    db.prepare(`select e.*, ${column} as sort_key from tb_event e ${whereSql}
      order by (sort_key is null), sort_key ${dir === 'desc' ? 'desc' : 'asc'}, e.event_code, e.id
      limit ? offset ?`).bind(...args, size, page * size),
  ])
  const events = rows.results as Array<{ id: string; event_code: string; sort_key: string | null }>
  const ids = events.map((e) => e.id)

  // Vinculos da pagina num lote so, como o batch fetch do Hibernate (sem N+1).
  const marks = ids.map(() => '?').join(',') || "''"
  const assoc = ids.length
    ? await db.batch([
        db.prepare(`select ec.event_id, cu.id, cu.name, ec.contracting from tb_event_customer ec join tb_customer cu on cu.id = ec.customer_id where ec.event_id in (${marks})`).bind(...ids),
        db.prepare(`select ev.event_id, v.id, v.name, ev.role from tb_event_event_venue ev join tb_event_venue v on v.id = ev.event_venue_id where ev.event_id in (${marks})`).bind(...ids),
        db.prepare(`select event_id, count(*) as total from tb_event_professional where event_id in (${marks}) group by event_id`).bind(...ids),
        db.prepare(`select t.* from tb_event_type t where t.id in (select event_type_id from tb_event where id in (${marks}))`).bind(...ids),
        db.prepare(`select h.id, h.name from tb_hd h where h.id in (select hd_id from tb_event where id in (${marks}))`).bind(...ids),
      ])
    : []

  return c.json({
    total: (count.results[0] as { total: number }).total,
    returned: events.length,
    first: events.slice(0, 5).map((e) => [e.event_code, e.sort_key]),
    cost: cost([count, rows, ...assoc]),
  })
})

app.get('/poc/dashboard', async (c) => {
  const db = c.env.DB
  const results = await db.batch([
    db.prepare(`select count(*) as n from tb_event where event_date between ? and ?`).bind('2026-12-01', '2026-12-31'),
    db.prepare(`select count(*) as n from tb_event where delivery_status = 'PENDING'`),
    db.prepare(`select count(*) as n from tb_hd where used_space_gb >= coalesce(real_capacity_gb, capacity_gb) * 0.9`),
  ])
  return c.json({ counts: results.map((r) => (r.results[0] as { n: number }).n), cost: cost(results) })
})

app.get('/poc/names', async (c) => {
  const r = await c.env.DB.prepare('select name from tb_customer order by name_norm, id').all<{ name: string }>()
  const names = r.results.map((row) => row.name)
  // Onde comecam os nomes com inicial acentuada: no Postgres com colacao pt/en eles ficam
  // junto da letra sem acento; aqui (ordem binaria) vao para depois do "z".
  const firstAccented = names.findIndex((n) => /^[À-ÿ]/.test(n))
  return c.json({ total: names.length, firstAccented, around: names.slice(Math.max(0, firstAccented - 3), firstAccented + 3), cost: cost([r]) })
})

export default app
