import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { ApiError } from '../errors'
import { toSearchKey, toSortKey } from '../text'
import { notFound, optionalBoolean, pathId, readObject, requiredName, withConflictCheck } from './common'

type EventTypeRow = { id: string; name: string; has_wedding_fields: number }

/** EventTypeDto do Java; o booleano sai como true/false, nunca 0/1. */
const toDto = (row: EventTypeRow) => ({ id: row.id, name: row.name, hasWeddingFields: row.has_wedding_fields === 1 })

const COLUMNS = 'id, name, has_wedding_fields'

export const eventTypeRoutes = new Hono<AppEnv>()

eventTypeRoutes.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(`select ${COLUMNS} from tb_event_type order by name_sort, name, id`).all<EventTypeRow>()
  return c.json(results.map(toDto))
})

eventTypeRoutes.get('/:id', async (c) => {
  const id = pathId(c)
  const row = await c.env.DB.prepare(`select ${COLUMNS} from tb_event_type where id = ?`).bind(id).first<EventTypeRow>()
  if (!row) throw notFound('EventType', id)
  return c.json(toDto(row))
})

eventTypeRoutes.post('/', async (c) => {
  const body = await readObject(c)
  const name = requiredName(body)
  // Ausente ao criar significa false, como no CreateEventTypeDto.toEntity().
  const hasWeddingFields = optionalBoolean(body, 'hasWeddingFields') ?? false
  const row = await withConflictCheck(() =>
    c.env.DB.prepare(
      `insert into tb_event_type (id, name, name_norm, name_sort, has_wedding_fields) values (?, ?, ?, ?, ?) returning ${COLUMNS}`,
    )
      .bind(crypto.randomUUID(), name, toSearchKey(name), toSortKey(name), hasWeddingFields ? 1 : 0)
      .first<EventTypeRow>(),
  )
  return c.json(toDto(row!), 201)
})

eventTypeRoutes.put('/:id', async (c) => {
  const id = pathId(c)
  const body = await readObject(c)
  const name = requiredName(body)
  // Ausente ao editar mantém o valor atual, para renomear não desmarcar o tipo.
  const hasWeddingFields = optionalBoolean(body, 'hasWeddingFields')
  const row = await withConflictCheck(() =>
    c.env.DB.prepare(
      `update tb_event_type set name = ?, name_norm = ?, name_sort = ?, has_wedding_fields = coalesce(?, has_wedding_fields)
       where id = ? returning ${COLUMNS}`,
    )
      .bind(name, toSearchKey(name), toSortKey(name), hasWeddingFields === undefined ? null : hasWeddingFields ? 1 : 0, id)
      .first<EventTypeRow>(),
  )
  if (!row) throw notFound('EventType', id)
  return c.json(toDto(row))
})

eventTypeRoutes.delete('/:id', async (c) => {
  const id = pathId(c)
  const [found, usage] = await c.env.DB.batch<{ n: number }>([
    c.env.DB.prepare('select count(*) as n from tb_event_type where id = ?').bind(id),
    c.env.DB.prepare('select count(*) as n from tb_event where event_type_id = ?').bind(id),
  ])
  if (found.results[0].n === 0) throw notFound('EventType', id)
  const usageCount = usage.results[0].n
  if (usageCount > 0) {
    throw new ApiError(409, `Event type is in use by ${usageCount} event(s) and cannot be deleted.`)
  }
  await withConflictCheck(() => c.env.DB.prepare('delete from tb_event_type where id = ?').bind(id).run())
  return c.body(null, 204)
})
