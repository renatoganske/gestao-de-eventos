import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { authed, call, unique } from './helpers'

const BASE = '/api/event-types'
const MISSING_ID = '00000000-0000-4000-8000-000000000000'

type EventType = { id: string; name: string; hasWeddingFields: boolean }

async function createEventType(body: Record<string, unknown>): Promise<EventType> {
  const response = await authed('POST', BASE, body)
  expect(response.status).toBe(201)
  return response.json()
}

describe('event types', () => {
  it('require a token', async () => {
    expect((await call(BASE)).status).toBe(401)
  })

  it('create an event type and return it with 201', async () => {
    const name = unique('Casamento')
    const created = await createEventType({ name, hasWeddingFields: true })

    expect(created).toEqual({ id: expect.any(String), name, hasWeddingFields: true })
  })

  it('treat a missing hasWeddingFields as false on create', async () => {
    const created = await createEventType({ name: unique('Aniversário') })

    expect(created.hasWeddingFields).toBe(false)
  })

  it('fill the search and sort columns from the name', async () => {
    const created = await createEventType({ name: 'Ávila Ensaio ' + unique('X') })
    const row = await env.DB.prepare('select name_norm, name_sort from tb_event_type where id = ?')
      .bind(created.id)
      .first<{ name_norm: string; name_sort: string }>()

    expect(row!.name_norm.startsWith('ávila ensaio')).toBe(true)
    expect(row!.name_sort.startsWith('avila ensaio')).toBe(true)
  })

  it('list event types ordered ignoring accents', async () => {
    const tag = unique('')
    const names = [`zeta${tag}`, `Álvaro${tag}`, `beta${tag}`, `alberto${tag}`]
    for (const name of names) await createEventType({ name })

    const list: EventType[] = await (await authed('GET', BASE)).json()
    const ours = list.filter((item) => item.name.endsWith(tag)).map((item) => item.name)

    expect(ours).toEqual([`alberto${tag}`, `Álvaro${tag}`, `beta${tag}`, `zeta${tag}`])
  })

  it('get an event type by id', async () => {
    const created = await createEventType({ name: unique('Batizado') })
    const response = await authed('GET', `${BASE}/${created.id}`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(created)
  })

  it('answer 404 for an unknown id', async () => {
    const response = await authed('GET', `${BASE}/${MISSING_ID}`)

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `EventType not found with id: ${MISSING_ID}` })
  })

  it('answer 400 for an id that is not a UUID', async () => {
    const response = await authed('GET', `${BASE}/abc`)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'id: must be a valid UUID' })
  })

  it.each([{}, { name: '' }, { name: '   ' }, { name: 123 }])('answer 400 when the name is invalid (%j)', async (body) => {
    const response = await authed('POST', BASE, body)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'name: must not be blank' })
  })

  it.each(['[]', 'null', '{"name":'])('answer 400 for a body that is not a JSON object (%s)', async (body) => {
    const response = await authed('POST', BASE, body)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'Malformed JSON request body' })
  })

  it('answer 400 when hasWeddingFields is not a boolean', async () => {
    const response = await authed('POST', BASE, { name: unique('X'), hasWeddingFields: 'yes' })

    expect(response.status).toBe(400)
  })

  it('answer 409 for a duplicate name', async () => {
    const name = unique('Formatura')
    await createEventType({ name })
    const response = await authed('POST', BASE, { name })

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      status: 409,
      message: 'Operation conflicts with existing data (duplicate value or record referenced by other data).',
    })
  })

  it('update the name and the wedding flag', async () => {
    const created = await createEventType({ name: unique('Old'), hasWeddingFields: false })
    const name = unique('Novo')
    const response = await authed('PUT', `${BASE}/${created.id}`, { name, hasWeddingFields: true })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: created.id, name, hasWeddingFields: true })
  })

  it('keep the wedding flag when the update omits it', async () => {
    const created = await createEventType({ name: unique('Casamento'), hasWeddingFields: true })
    const response = await authed('PUT', `${BASE}/${created.id}`, { name: unique('Casamento civil') })

    expect(((await response.json()) as EventType).hasWeddingFields).toBe(true)
  })

  it('update the sort column on rename', async () => {
    const created = await createEventType({ name: unique('a') })
    await authed('PUT', `${BASE}/${created.id}`, { name: 'Ênfase ' + unique('') })
    const row = await env.DB.prepare('select name_sort from tb_event_type where id = ?').bind(created.id).first<{ name_sort: string }>()

    expect(row!.name_sort.startsWith('enfase')).toBe(true)
  })

  it('answer 404 when updating an unknown id', async () => {
    const response = await authed('PUT', `${BASE}/${MISSING_ID}`, { name: unique('X') })

    expect(response.status).toBe(404)
  })

  it('answer 409 when renaming to an existing name', async () => {
    const existing = await createEventType({ name: unique('Existing') })
    const other = await createEventType({ name: unique('Other') })
    const response = await authed('PUT', `${BASE}/${other.id}`, { name: existing.name })

    expect(response.status).toBe(409)
  })

  it('delete an unused event type with 204', async () => {
    const created = await createEventType({ name: unique('Temporário') })
    const response = await authed('DELETE', `${BASE}/${created.id}`)

    expect(response.status).toBe(204)
    expect((await authed('GET', `${BASE}/${created.id}`)).status).toBe(404)
  })

  it('answer 404 when deleting an unknown id', async () => {
    expect((await authed('DELETE', `${BASE}/${MISSING_ID}`)).status).toBe(404)
  })

  it('answer 409 when deleting an event type used by events', async () => {
    const created = await createEventType({ name: unique('Em uso') })
    const insertEvent = env.DB.prepare('insert into tb_event (id, name, event_type_id) values (?, ?, ?)')
    await env.DB.batch([
      insertEvent.bind(crypto.randomUUID(), 'Evento 1', created.id),
      insertEvent.bind(crypto.randomUUID(), 'Evento 2', created.id),
    ])

    const response = await authed('DELETE', `${BASE}/${created.id}`)

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      status: 409,
      message: 'Event type is in use by 2 event(s) and cannot be deleted.',
    })
  })
})
