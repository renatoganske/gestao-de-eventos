import type { Context, Hono } from 'hono'
import type { AppEnv } from '../env'
import { ApiError, validationError } from '../errors'
import { toSearchKey } from '../text'
import { today } from '../time'
import { queryId } from './common'
import { customerDtos, groupBy, SELECT_CUSTOMERS, SELECT_VENUES, typeDto, venueDtos, type CustomerRow, type VenueRow } from './event-links'

export const MAX_PAGE_SIZE = 500
export const MAX_UPCOMING_LIMIT = 50
const DELIVERY_STATUSES = ['PENDING', 'DELIVERED', 'ARCHIVED']

// ---------------------------------------------------------------------------
// Parâmetros da URL
// ---------------------------------------------------------------------------

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function queryDate(c: Context, name: string): string | null {
  const value = c.req.query(name)
  if (value === undefined || value === '') return null
  const match = DATE_PATTERN.exec(value)
  const valid =
    match !== null &&
    (() => {
      const [year, month, day] = match.slice(1).map(Number)
      const date = new Date(Date.UTC(year, month - 1, day))
      return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    })()
  if (!valid) throw validationError([[name, 'must be a valid date (yyyy-MM-dd)']])
  return value
}

// Os mesmos textos que o StringToBooleanConverter do Spring aceita.
const TRUE_VALUES = ['true', 'on', 'yes', '1']
const FALSE_VALUES = ['false', 'off', 'no', '0']

function queryBoolean(c: Context, name: string): boolean | null {
  const value = c.req.query(name)?.trim().toLowerCase()
  if (value === undefined || value === '') return null
  if (TRUE_VALUES.includes(value)) return true
  if (FALSE_VALUES.includes(value)) return false
  throw validationError([[name, 'must be true or false']])
}

function queryInteger(c: Context, name: string, fallback: number): number {
  const value = c.req.query(name)?.trim()
  if (value === undefined || value === '') return fallback
  if (!/^[+-]?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw validationError([[name, 'must be an integer']])
  return Number(value)
}

function queryEnum(c: Context, name: string, values: string[]): string | null {
  const value = c.req.query(name)
  if (value === undefined || value === '') return null
  if (!values.includes(value)) throw validationError([[name, `must be one of ${values.join(', ')}`]])
  return value
}

/** Texto do filtro; só espaços é o mesmo que ausente (isBlank do Java). */
function queryText(c: Context, name: string): string | null {
  const value = c.req.query(name)
  return value === undefined || value.trim() === '' ? null : value
}

// ---------------------------------------------------------------------------
// Filtros (EventSpecifications)
// ---------------------------------------------------------------------------

type Where = { sql: string[]; binds: unknown[] }

/** Padrão do LIKE: "contém", sem diferenciar maiúsculas, com `%`, `_` e `\` literais. */
const containsPattern = (fragment: string) => `%${toSearchKey(fragment).replace(/[\\%_]/g, (char) => `\\${char}`)}%`

const CUSTOMER_NAME_MATCH = `exists (select 1 from tb_event_customer l join tb_customer c on c.id = l.customer_id
  where l.event_id = e.id and c.name_norm like ? escape '\\')`
const CODE_MATCH = `e.event_code_norm like ? escape '\\'`

function searchWhere(c: Context): Where {
  const where: Where = { sql: [], binds: [] }
  const add = (sql: string, ...binds: unknown[]) => {
    where.sql.push(sql)
    where.binds.push(...binds)
  }

  const eventTypeId = queryId(c, 'eventTypeId')
  const venueId = queryId(c, 'venueId')
  const professionalId = queryId(c, 'professionalId')
  const from = queryDate(c, 'from')
  const to = queryDate(c, 'to')
  const hdId = queryId(c, 'hdId')
  const deliveryStatus = queryEnum(c, 'deliveryStatus', DELIVERY_STATUSES)
  const customerId = queryId(c, 'customerId')
  const customerName = queryText(c, 'customerName')
  const eventCode = queryText(c, 'eventCode')
  const daytimeWedding = queryBoolean(c, 'daytimeWedding')
  const outdoorWedding = queryBoolean(c, 'outdoorWedding')
  const text = queryText(c, 'q')

  if (eventTypeId) add('e.event_type_id = ?', eventTypeId)
  // Local, profissional e cliente: basta um dos vínculos do evento bater.
  if (venueId) add('exists (select 1 from tb_event_event_venue l where l.event_id = e.id and l.event_venue_id = ?)', venueId)
  if (professionalId) add('exists (select 1 from tb_event_professional l where l.event_id = e.id and l.professional_id = ?)', professionalId)
  // Com algum limite, evento sem data não entra: `null >= ?` não é verdadeiro.
  if (from) add('e.event_date >= ?', from)
  if (to) add('e.event_date <= ?', to)
  if (hdId) add('e.hd_id = ?', hdId)
  if (deliveryStatus) add('e.delivery_status = ?', deliveryStatus)
  if (customerId) add('exists (select 1 from tb_event_customer l where l.event_id = e.id and l.customer_id = ?)', customerId)
  if (customerName) add(CUSTOMER_NAME_MATCH, containsPattern(customerName))
  if (eventCode) add(CODE_MATCH, containsPattern(eventCode))
  // Flags de casamento: só pegam true/false gravados; `null = ?` não é verdadeiro.
  if (daytimeWedding !== null) add('e.daytime_wedding = ?', daytimeWedding ? 1 : 0)
  if (outdoorWedding !== null) add('e.outdoor_wedding = ?', outdoorWedding ? 1 : 0)
  // Caixa de busca da lista (ADR-0029): código OU nome de qualquer cliente.
  if (text) add(`(${CODE_MATCH} or ${CUSTOMER_NAME_MATCH})`, containsPattern(text), containsPattern(text))
  return where
}

// ---------------------------------------------------------------------------
// Ordenação (EventSort)
// ---------------------------------------------------------------------------

const SORT_COLUMNS = {
  code: 'e.event_code_sort',
  // Cliente contratante; sem contratante, o primeiro cliente por nome.
  customer: `coalesce(
    (select min(c.name_sort) from tb_event_customer l join tb_customer c on c.id = l.customer_id where l.event_id = e.id and l.contracting = 1),
    (select min(c.name_sort) from tb_event_customer l join tb_customer c on c.id = l.customer_id where l.event_id = e.id))`,
  venues: '(select min(v.name_sort) from tb_event_event_venue l join tb_event_venue v on v.id = l.event_venue_id where l.event_id = e.id)',
  type: '(select t.name_sort from tb_event_type t where t.id = e.event_type_id)',
  date: 'e.event_date',
  hd: '(select h.name_sort from tb_hd h where h.id = e.hd_id)',
  // ARCHIVED < DELIVERED < PENDING, a mesma ordem dos rótulos da lista.
  status: 'e.delivery_status',
} as const

type SortKey = keyof typeof SORT_COLUMNS
const SORT_KEYS = Object.keys(SORT_COLUMNS) as SortKey[]

/** `"<chave>,<asc|desc>"`, direção opcional (asc); vazio é `date,desc`. Mesmas mensagens do Java. */
export function parseSort(value: string | undefined): { key: SortKey; ascending: boolean } {
  if (value === undefined || value.trim() === '') return { key: 'date', ascending: false }
  const invalid = () => new ApiError(400, `Invalid sort '${value}': use <key>,<asc|desc> with key one of ${SORT_KEYS.join(', ')}.`)
  const parts = value.split(',')
  if (parts.length > 2) throw invalid()
  const key = parts[0].trim().toLowerCase() as SortKey
  if (!SORT_KEYS.includes(key)) throw invalid()
  const direction = parts.length === 2 ? parts[1].trim().toLowerCase() : 'asc'
  if (direction !== 'asc' && direction !== 'desc') throw invalid()
  return { key, ascending: direction === 'asc' }
}

/** Vazios sempre por último, nas duas direções; desempate por código (vazio por último) e id. */
function orderBy(sort: { key: SortKey; ascending: boolean }) {
  const column = SORT_COLUMNS[sort.key]
  return `order by (${column}) is null, ${column} ${sort.ascending ? 'asc' : 'desc'}, e.event_code_sort is null, e.event_code_sort, e.id`
}

// ---------------------------------------------------------------------------
// Leitura (EventListItemDto)
// ---------------------------------------------------------------------------

type ListRow = {
  id: string
  event_code: string | null
  name: string
  event_date: string | null
  delivery_status: string | null
  hd_id: string | null
  hd_name: string | null
  type_id: string | null
  type_name: string | null
  type_has_wedding_fields: number | null
  professional_count: number
}

const SELECT_LIST = `
  select e.id, e.event_code, e.name, e.event_date, e.delivery_status, e.hd_id, h.name as hd_name,
         t.id as type_id, t.name as type_name, t.has_wedding_fields as type_has_wedding_fields,
         (select count(*) from tb_event_professional p where p.event_id = e.id) as professional_count
  from tb_event e
  left join tb_event_type t on t.id = e.event_type_id
  left join tb_hd h on h.id = e.hd_id`

/**
 * Uma página de eventos e os vínculos dela, num lote só (sem outra ida e volta ao banco):
 * os vínculos vêm por `event_id in (<a mesma página>)`.
 */
function pageStatements(db: D1Database, where: Where, order: string, limit: number, offset: number) {
  const whereSql = where.sql.length > 0 ? `where ${where.sql.join(' and ')}` : ''
  const pageIds = `select e.id from tb_event e ${whereSql} ${order} limit ? offset ?`
  const binds = [...where.binds, limit, offset]
  return [
    db.prepare(`${SELECT_LIST} ${whereSql} ${order} limit ? offset ?`).bind(...binds),
    db.prepare(`${SELECT_VENUES} where l.event_id in (${pageIds})`).bind(...binds),
    db.prepare(`${SELECT_CUSTOMERS} where l.event_id in (${pageIds})`).bind(...binds),
  ]
}

function toListItems([events, venues, customers]: D1Result<unknown>[]) {
  const venuesByEvent = groupBy(venues.results as VenueRow[])
  const customersByEvent = groupBy(customers.results as CustomerRow[])
  return (events.results as ListRow[]).map((row) => ({
    id: row.id,
    eventCode: row.event_code,
    type: typeDto(row),
    name: row.name,
    eventDate: row.event_date,
    deliveryStatus: row.delivery_status,
    hdId: row.hd_id,
    hdName: row.hd_name,
    venues: venueDtos(venuesByEvent.get(row.id) ?? []),
    customers: customerDtos(customersByEvent.get(row.id) ?? []),
    professionalCount: row.professional_count,
  }))
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------

/** `/search` e `/upcoming`, registradas antes de `/:id` nas rotas de eventos. */
export function registerSearchRoutes(routes: Hono<AppEnv>) {
  routes.get('/search', async (c) => {
    const where = searchWhere(c)
    const page = queryInteger(c, 'page', 0)
    const size = queryInteger(c, 'size', 50)
    const sort = parseSort(c.req.query('sort'))
    if (page < 0) throw new ApiError(400, `Invalid page ${page}: pages start at 0.`)
    if (size < 1 || size > MAX_PAGE_SIZE) throw new ApiError(400, `Invalid size ${size}: use 1 to ${MAX_PAGE_SIZE} events per page.`)

    const db = c.env.DB
    const whereSql = where.sql.length > 0 ? `where ${where.sql.join(' and ')}` : ''
    const [count, ...pageResults] = await db.batch<unknown>([
      db.prepare(`select count(*) as n from tb_event e ${whereSql}`).bind(...where.binds),
      ...pageStatements(db, where, orderBy(sort), size, page * size),
    ])
    const totalElements = (count.results[0] as { n: number }).n
    return c.json({
      content: toListItems(pageResults),
      page,
      size,
      totalElements,
      totalPages: Math.ceil(totalElements / size),
    })
  })

  routes.get('/upcoming', async (c) => {
    const limit = queryInteger(c, 'limit', 5)
    if (limit < 1 || limit > MAX_UPCOMING_LIMIT) {
      throw new ApiError(400, `Invalid limit ${limit}: use 1 to ${MAX_UPCOMING_LIMIT} events.`)
    }
    const db = c.env.DB
    const where: Where = { sql: ['e.event_date >= ?'], binds: [today()] }
    const results = await db.batch<unknown>(pageStatements(db, where, orderBy({ key: 'date', ascending: true }), limit, 0))
    return c.json(toListItems(results))
  })
}
