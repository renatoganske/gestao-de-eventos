import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { validationError } from '../errors'
import { toSearchKey, toSortKey } from '../text'
import {
  isBlank,
  malformed,
  notFound,
  optionalBoolean,
  optionalDate,
  optionalEnum,
  optionalInteger,
  optionalLong,
  optionalNumber,
  optionalString,
  optionalUuid,
  pathId,
  readObject,
  withConflictCheck,
} from './common'

export const DELIVERY_STATUSES = ['PENDING', 'DELIVERED', 'ARCHIVED'] as const

type Body = Record<string, unknown>
type FieldError = [string, string]

// ---------------------------------------------------------------------------
// Leitura do corpo (CreateEventDto)
// ---------------------------------------------------------------------------

type VenueAssignment = { id: string; role: string | null }
type CustomerAssignment = { id: string; contracting: boolean }
type ProfessionalAssignment = { id: string; role: string | null }

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Lista de vínculos. `null` ou ausente vira `null` ("manter os vínculos atuais"). Cada item
 * precisa ser um objeto; id ausente é erro de validação (`@NotNull`), id que não é UUID é
 * corpo malformado (Jackson).
 */
function assignmentList<T>(
  body: Body,
  field: string,
  idField: string,
  errors: FieldError[],
  read: (item: Body, id: string) => T,
): T[] | null {
  const value = body[field]
  if (value === undefined || value === null) return null
  if (!Array.isArray(value)) throw malformed()
  const items: T[] = []
  value.forEach((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw malformed()
    const id = (item as Body)[idField]
    if (id === undefined || id === null) {
      errors.push([`${field}[${index}].${idField}`, 'must not be null'])
      return
    }
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw malformed()
    items.push(read(item as Body, id.toLowerCase()))
  })
  return items
}

/**
 * Um local ou profissional repetido fica com a última entrada, na posição da primeira, como
 * o LinkedHashMap.put do Java (dedupeByVenue/dedupeByProfessional). O Map do JS faz o mesmo.
 */
function keepLast<T extends { id: string }>(items: T[]): T[] {
  const byId = new Map<string, T>()
  for (const item of items) byId.set(item.id, item)
  return [...byId.values()]
}

/** Um cliente repetido fica uma vez; é contratante se alguma das entradas o marcar (dedupeByCustomer). */
function mergeCustomers(items: CustomerAssignment[]): CustomerAssignment[] {
  const byId = new Map<string, CustomerAssignment>()
  for (const item of items) {
    const kept = byId.get(item.id)
    byId.set(item.id, kept && !item.contracting ? kept : item)
  }
  return [...byId.values()]
}

function parseEventBody(body: Body) {
  const errors: FieldError[] = []
  const event = {
    eventCode: optionalString(body, 'eventCode'),
    eventTypeId: optionalUuid(body, 'eventTypeId'),
    eventDate: optionalDate(body, 'eventDate'),
    daytimeWedding: optionalBoolean(body, 'daytimeWedding') ?? null,
    outdoorWedding: optionalBoolean(body, 'outdoorWedding') ?? null,
    guestCount: optionalLong(body, 'guestCount'),
    description: optionalString(body, 'description'),
    amount: optionalNumber(body, 'amount'),
    sizeGb: optionalInteger(body, 'sizeGb'),
    deliveryStatus: optionalEnum(body, 'deliveryStatus', DELIVERY_STATUSES),
    hdId: optionalUuid(body, 'hdId'),
  }
  const venues = assignmentList<VenueAssignment>(body, 'venues', 'venueId', errors, (item, id) => ({
    id,
    role: optionalString(item, 'role'),
  }))
  const customers = assignmentList<CustomerAssignment>(body, 'customers', 'customerId', errors, (item, id) => ({
    id,
    contracting: optionalBoolean(item, 'contracting') ?? false,
  }))
  const professionals = assignmentList<ProfessionalAssignment>(body, 'professionals', 'professionalId', errors, (item, id) => ({
    id,
    role: optionalString(item, 'roleInEvent'),
  }))

  if (isBlank(body.name)) errors.unshift(['name', 'must not be blank'])
  // @AssertTrue isAtMostOneContractingCustomer: conta clientes distintos marcados.
  const contracting = new Set((customers ?? []).filter((customer) => customer.contracting).map((customer) => customer.id))
  if (contracting.size > 1) {
    errors.push(['atMostOneContractingCustomer', 'at most one customer can be marked as contracting'])
  }
  if (errors.length > 0) throw validationError(errors)

  return {
    ...event,
    name: body.name as string,
    venues: venues && keepLast(venues),
    customers: customers && mergeCustomers(customers),
    professionals: professionals && keepLast(professionals),
  }
}

type EventInput = ReturnType<typeof parseEventBody>

// ---------------------------------------------------------------------------
// Leitura do banco (EventDto)
// ---------------------------------------------------------------------------

type EventRow = {
  id: string
  event_code: string | null
  type_id: string | null
  type_name: string | null
  type_has_wedding_fields: number | null
  name: string
  event_date: string | null
  daytime_wedding: number | null
  outdoor_wedding: number | null
  guest_count: number | null
  description: string | null
  amount: number | null
  size_gb: number | null
  delivery_status: string | null
  hd_id: string | null
}
type VenueRow = { event_id: string; venue_id: string; venue_name: string; role: string | null }
type CustomerRow = { event_id: string; customer_id: string; customer_name: string; contracting: number }
type ProfessionalRow = { event_id: string; professional_id: string; professional_name: string; role_in_event: string | null }

const SELECT_EVENTS = `
  select e.id, e.event_code, e.name, e.event_date, e.daytime_wedding, e.outdoor_wedding, e.guest_count,
         e.description, e.amount, e.size_gb, e.delivery_status, e.hd_id,
         t.id as type_id, t.name as type_name, t.has_wedding_fields as type_has_wedding_fields
  from tb_event e
  left join tb_event_type t on t.id = e.event_type_id`

const SELECT_VENUES = `
  select l.event_id, v.id as venue_id, v.name as venue_name, l.role
  from tb_event_event_venue l join tb_event_venue v on v.id = l.event_venue_id join tb_event e on e.id = l.event_id`

const SELECT_CUSTOMERS = `
  select l.event_id, c.id as customer_id, c.name as customer_name, l.contracting
  from tb_event_customer l join tb_customer c on c.id = l.customer_id join tb_event e on e.id = l.event_id`

const SELECT_PROFESSIONALS = `
  select l.event_id, p.id as professional_id, p.name as professional_name, l.role_in_event
  from tb_event_professional l join tb_professional p on p.id = l.professional_id join tb_event e on e.id = l.event_id`

/** As quatro consultas de leitura, para ir num lote só; `where` usa o alias `e`. */
function loadStatements(db: D1Database, where: string, binds: unknown[]) {
  return [SELECT_EVENTS, SELECT_VENUES, SELECT_CUSTOMERS, SELECT_PROFESSIONALS].map((sql) =>
    db.prepare(`${sql} ${where}`).bind(...binds),
  )
}

const bool = (value: number | null) => (value === null ? null : value === 1)

/** Ordem sem acento; empate pelo id, para a ordem não depender do banco. */
const compareBy =
  <T>(name: (item: T) => string, id: (item: T) => string) =>
  (a: T, b: T) => {
    const [left, right] = [toSortKey(name(a)), toSortKey(name(b))]
    if (left !== right) return left < right ? -1 : 1
    return id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0
  }

function groupBy<T extends { event_id: string }>(rows: T[]) {
  const groups = new Map<string, T[]>()
  for (const row of rows) groups.set(row.event_id, [...(groups.get(row.event_id) ?? []), row])
  return groups
}

function toDtos(results: D1Result<unknown>[]) {
  const [events, venues, customers, professionals] = results.map((result) => result.results)
  const venuesByEvent = groupBy(venues as VenueRow[])
  const customersByEvent = groupBy(customers as CustomerRow[])
  const professionalsByEvent = groupBy(professionals as ProfessionalRow[])

  return (events as EventRow[]).map((row) => ({
    id: row.id,
    eventCode: row.event_code,
    type: row.type_id === null ? null : { id: row.type_id, name: row.type_name, hasWeddingFields: row.type_has_wedding_fields === 1 },
    name: row.name,
    eventDate: row.event_date,
    daytimeWedding: bool(row.daytime_wedding),
    outdoorWedding: bool(row.outdoor_wedding),
    guestCount: row.guest_count,
    description: row.description,
    amount: row.amount,
    sizeGb: row.size_gb,
    deliveryStatus: row.delivery_status,
    hdId: row.hd_id,
    venues: (venuesByEvent.get(row.id) ?? [])
      .sort(compareBy((v) => v.venue_name, (v) => v.venue_id))
      .map((v) => ({ venueId: v.venue_id, venueName: v.venue_name, role: v.role })),
    // Contratante primeiro, como no Java; os demais por nome.
    customers: (customersByEvent.get(row.id) ?? [])
      .sort((a, b) => b.contracting - a.contracting || compareBy<CustomerRow>((c) => c.customer_name, (c) => c.customer_id)(a, b))
      .map((c) => ({ customerId: c.customer_id, customerName: c.customer_name, contracting: c.contracting === 1 })),
    eventProfessionals: (professionalsByEvent.get(row.id) ?? [])
      .sort(compareBy((p) => p.professional_name, (p) => p.professional_id))
      .map((p) => ({
        eventId: row.id,
        eventCode: row.event_code,
        eventName: row.name,
        professionalId: p.professional_id,
        professionalName: p.professional_name,
        roleInEvent: p.role_in_event,
      })),
  }))
}

// ---------------------------------------------------------------------------
// Escrita
// ---------------------------------------------------------------------------

const placeholders = (count: number) => (count === 0 ? "''" : Array(count).fill('?').join(', '))

/**
 * Confere num lote só, antes de gravar, tudo o que precisa existir, e responde o 404 do
 * Java na mesma ordem: evento (na edição), tipo, HD, locais, clientes, profissionais.
 */
async function checkReferences(db: D1Database, input: EventInput, eventId?: string) {
  const venueIds = (input.venues ?? []).map((item) => item.id)
  const customerIds = (input.customers ?? []).map((item) => item.id)
  const professionalIds = (input.professionals ?? []).map((item) => item.id)
  const results = await db.batch<{ id: string }>([
    db.prepare('select id from tb_event where id = ?').bind(eventId ?? ''),
    db.prepare('select id from tb_event_type where id = ?').bind(input.eventTypeId ?? ''),
    db.prepare('select id from tb_hd where id = ?').bind(input.hdId ?? ''),
    db.prepare(`select id from tb_event_venue where id in (${placeholders(venueIds.length)})`).bind(...venueIds),
    db.prepare(`select id from tb_customer where id in (${placeholders(customerIds.length)})`).bind(...customerIds),
    db.prepare(`select id from tb_professional where id in (${placeholders(professionalIds.length)})`).bind(...professionalIds),
  ])
  const found = results.map((result) => new Set(result.results.map((row) => row.id)))
  if (eventId !== undefined && found[0].size === 0) throw notFound('Event', eventId)
  if (input.eventTypeId !== null && found[1].size === 0) throw notFound('EventType', input.eventTypeId)
  if (input.hdId !== null && found[2].size === 0) throw notFound('Hd', input.hdId)
  const checks: Array<[string, string[], Set<string>]> = [
    ['EventVenue', venueIds, found[3]],
    ['Customer', customerIds, found[4]],
    ['Professional', professionalIds, found[5]],
  ]
  for (const [resource, ids, existing] of checks) {
    const missing = ids.find((id) => !existing.has(id))
    if (missing) throw notFound(resource, missing)
  }
}

const EVENT_COLUMNS = [
  'event_code',
  'event_code_norm',
  'event_code_sort',
  'event_type_id',
  'name',
  'event_date',
  'daytime_wedding',
  'outdoor_wedding',
  'guest_count',
  'description',
  'amount',
  'size_gb',
  'delivery_status',
  'hd_id',
]

const toFlag = (value: boolean | null) => (value === null ? null : value ? 1 : 0)

function eventValues(input: EventInput) {
  return [
    input.eventCode,
    input.eventCode === null ? null : toSearchKey(input.eventCode),
    input.eventCode === null ? null : toSortKey(input.eventCode),
    input.eventTypeId,
    input.name,
    input.eventDate,
    toFlag(input.daytimeWedding),
    toFlag(input.outdoorWedding),
    input.guestCount,
    input.description,
    input.amount,
    input.sizeGb,
    input.deliveryStatus,
    input.hdId,
  ]
}

/** Troca os vínculos cuja lista veio no corpo; lista `null` mantém os atuais (ADR-0021/0025/0026). */
function linkStatements(db: D1Database, eventId: string, input: EventInput, replace: boolean) {
  const statements: D1PreparedStatement[] = []
  if (input.venues) {
    if (replace) statements.push(db.prepare('delete from tb_event_event_venue where event_id = ?').bind(eventId))
    for (const venue of input.venues) {
      statements.push(
        db.prepare('insert into tb_event_event_venue (event_id, event_venue_id, role) values (?, ?, ?)').bind(eventId, venue.id, venue.role),
      )
    }
  }
  if (input.customers) {
    if (replace) statements.push(db.prepare('delete from tb_event_customer where event_id = ?').bind(eventId))
    for (const customer of input.customers) {
      statements.push(
        db
          .prepare('insert into tb_event_customer (event_id, customer_id, contracting) values (?, ?, ?)')
          .bind(eventId, customer.id, customer.contracting ? 1 : 0),
      )
    }
  }
  if (input.professionals) {
    if (replace) statements.push(db.prepare('delete from tb_event_professional where event_id = ?').bind(eventId))
    for (const professional of input.professionals) {
      statements.push(
        db
          .prepare('insert into tb_event_professional (event_id, professional_id, role_in_event) values (?, ?, ?)')
          .bind(eventId, professional.id, professional.role),
      )
    }
  }
  return statements
}

/**
 * Ajusta o espaço usado do HD do evento pelo tamanho atual dele no banco (`sign` = +1 ou -1).
 * Como o adjustHdUsedSpace do Java: sem HD, sem tamanho ou tamanho zero, nada muda; HD sem
 * espaço usado conta como zero. A conta é feita pelo próprio banco.
 */
function adjustHdStatement(db: D1Database, eventId: string, sign: 1 | -1) {
  return db
    .prepare(
      `update tb_hd set used_space_gb = coalesce(used_space_gb, 0) + ? * (select size_gb from tb_event where id = ?)
       where id = (select hd_id from tb_event where id = ?) and coalesce((select size_gb from tb_event where id = ?), 0) <> 0`,
    )
    .bind(sign, eventId, eventId, eventId)
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------

export const eventRoutes = new Hono<AppEnv>()

eventRoutes.get('/', async (c) => {
  const db = c.env.DB
  const results = await db.batch(loadStatements(db, '', []))
  // O Java não define ordem; aqui, data mais recente primeiro (sem data por último), depois código e id.
  const events = toDtos(results).sort(
    (a, b) =>
      (a.eventDate === null ? 1 : 0) - (b.eventDate === null ? 1 : 0) ||
      (b.eventDate ?? '').localeCompare(a.eventDate ?? '') ||
      (a.eventCode ?? '\uffff').localeCompare(b.eventCode ?? '\uffff') ||
      a.id.localeCompare(b.id),
  )
  return c.json(events)
})

eventRoutes.get('/:id', async (c) => {
  const id = pathId(c)
  const db = c.env.DB
  const [event] = toDtos(await db.batch(loadStatements(db, 'where e.id = ?', [id])))
  if (!event) throw notFound('Event', id)
  return c.json(event)
})

eventRoutes.post('/', async (c) => {
  const input = parseEventBody(await readObject(c))
  const db = c.env.DB
  await checkReferences(db, input)
  const id = crypto.randomUUID()
  // Um lote: grava o evento e os vínculos, soma o tamanho ao HD e relê tudo.
  const results = await withConflictCheck(() =>
    db.batch<unknown>([
      db
        .prepare(`insert into tb_event (id, ${EVENT_COLUMNS.join(', ')}) values (?, ${placeholders(EVENT_COLUMNS.length)})`)
        .bind(id, ...eventValues(input)),
      ...linkStatements(db, id, input, false),
      adjustHdStatement(db, id, 1),
      ...loadStatements(db, 'where e.id = ?', [id]),
    ]),
  )
  return c.json(toDtos(results.slice(-4))[0], 201)
})

eventRoutes.put('/:id', async (c) => {
  const id = pathId(c)
  const input = parseEventBody(await readObject(c))
  const db = c.env.DB
  await checkReferences(db, input, id)
  // Um lote: tira o tamanho antigo do HD antigo, grava o evento e os vínculos, soma o
  // tamanho novo ao HD novo e relê tudo.
  const results = await withConflictCheck(() =>
    db.batch<unknown>([
      adjustHdStatement(db, id, -1),
      db
        .prepare(`update tb_event set ${EVENT_COLUMNS.map((column) => `${column} = ?`).join(', ')} where id = ?`)
        .bind(...eventValues(input), id),
      ...linkStatements(db, id, input, true),
      adjustHdStatement(db, id, 1),
      ...loadStatements(db, 'where e.id = ?', [id]),
    ]),
  )
  const [event] = toDtos(results.slice(-4))
  if (!event) throw notFound('Event', id)
  return c.json(event)
})

eventRoutes.delete('/:id', async (c) => {
  const id = pathId(c)
  const db = c.env.DB
  // Um lote: tira o tamanho do HD, apaga os vínculos (sem ON DELETE CASCADE) e o evento.
  const results = await db.batch([
    adjustHdStatement(db, id, -1),
    db.prepare('delete from tb_event_professional where event_id = ?').bind(id),
    db.prepare('delete from tb_event_customer where event_id = ?').bind(id),
    db.prepare('delete from tb_event_event_venue where event_id = ?').bind(id),
    db.prepare('delete from tb_event where id = ?').bind(id),
  ])
  if (results[4].meta.changes === 0) throw notFound('Event', id)
  return c.body(null, 204)
})
