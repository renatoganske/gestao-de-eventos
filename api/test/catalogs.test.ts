import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { authed, call, unique } from './helpers'

const MISSING_ID = '00000000-0000-4000-8000-000000000000'
const CONFLICT = {
  status: 409,
  message: 'Operation conflicts with existing data (duplicate value or record referenced by other data).',
}

type Dto = Record<string, unknown> & { id: string; name: string; eventCount: number }

/** Grava `count` eventos ligados ao registro, do jeito que cada recurso é usado. */
type LinkEvents = (id: string, count: number) => Promise<void>

const newEvents = (count: number) => Array.from({ length: count }, () => crypto.randomUUID())
const insertEvent = (eventId: string, hdId: string | null = null) =>
  env.DB.prepare('insert into tb_event (id, name, hd_id) values (?, ?, ?)').bind(eventId, 'Evento', hdId)

const linkCustomer: LinkEvents = async (id, count) => {
  const events = newEvents(count)
  await env.DB.batch([
    ...events.map((eventId) => insertEvent(eventId)),
    ...events.map((eventId) => env.DB.prepare('insert into tb_event_customer (event_id, customer_id) values (?, ?)').bind(eventId, id)),
  ])
}

const linkVenue: LinkEvents = async (id, count) => {
  const events = newEvents(count)
  await env.DB.batch([
    ...events.map((eventId) => insertEvent(eventId)),
    ...events.map((eventId) => env.DB.prepare('insert into tb_event_event_venue (event_id, event_venue_id) values (?, ?)').bind(eventId, id)),
  ])
}

const linkHd: LinkEvents = async (id, count) => {
  await env.DB.batch(newEvents(count).map((eventId) => insertEvent(eventId, id)))
}

async function create(base: string, body: Record<string, unknown>): Promise<Dto> {
  const response = await authed('POST', base, body)
  expect(response.status).toBe(201)
  return response.json()
}

async function list(path: string): Promise<Dto[]> {
  const response = await authed('GET', path)
  expect(response.status).toBe(200)
  return response.json()
}

describe.each([
  {
    base: '/api/customers',
    resource: 'Customer',
    table: 'tb_customer',
    full: { contact: '(11) 99999-0000', address: 'Rua A, 1', notes: 'Indicação' },
    link: linkCustomer,
  },
  {
    base: '/api/event-venues',
    resource: 'EventVenue',
    table: 'tb_event_venue',
    full: { address: 'Estrada B', city: 'Campinas', state: 'SP', type: 'Chácara' },
    link: linkVenue,
  },
  {
    base: '/api/hds',
    resource: 'Hd',
    table: 'tb_hd',
    full: {
      capacityGb: 2000,
      realCapacityGb: 1863,
      usedSpaceGb: 100,
      physicalLocation: 'Gaveta 1',
      serialNumber: 'SN-1',
      acquisitionDate: '2024-02-29',
      status: 'ACTIVE',
    },
    link: linkHd,
  },
])('$base', ({ base, resource, table, full, link }) => {
  const emptyFields = Object.fromEntries(Object.keys(full).map((key) => [key, null]))

  it('require a token', async () => {
    expect((await call(base)).status).toBe(401)
    expect((await call(`${base}/options`)).status).toBe(401)
  })

  it('create with every field and return eventCount 0', async () => {
    const name = unique('Novo')
    const created = await create(base, { name, ...full })

    expect(created).toEqual({ id: expect.any(String), name, ...full, eventCount: 0 })
  })

  it('create with only the name and return the other fields as null', async () => {
    const name = unique('Só nome')

    expect(await create(base, { name })).toEqual({ id: expect.any(String), name, ...emptyFields, eventCount: 0 })
  })

  it('fill the search and sort columns', async () => {
    const created = await create(base, { name: 'João ' + unique('') })
    const row = await env.DB.prepare(`select name_norm, name_sort from ${table} where id = ?`)
      .bind(created.id)
      .first<{ name_norm: string; name_sort: string }>()

    expect(row!.name_norm.startsWith('joão ')).toBe(true)
    expect(row!.name_sort.startsWith('joao ')).toBe(true)
  })

  it('get by id with the event count', async () => {
    const created = await create(base, { name: unique('Contado') })
    await link(created.id, 3)

    const response = await authed('GET', `${base}/${created.id}`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ...created, eventCount: 3 })
  })

  it('list with event counts, ordered ignoring accents', async () => {
    const tag = unique('')
    const zeta = await create(base, { name: `zeta${tag}` })
    await create(base, { name: `Álvaro${tag}` })
    await create(base, { name: `alberto${tag}` })
    await link(zeta.id, 2)

    const ours = (await list(base)).filter((item) => item.name.endsWith(tag))

    expect(ours.map((item) => item.name)).toEqual([`alberto${tag}`, `Álvaro${tag}`, `zeta${tag}`])
    expect(ours.map((item) => item.eventCount)).toEqual([0, 0, 2])
  })

  it('list options as id and name, ordered ignoring accents', async () => {
    const tag = unique('')
    const beta = await create(base, { name: `beta${tag}`, ...full })
    const alvaro = await create(base, { name: `Álvaro${tag}` })

    const ours = (await list(`${base}/options`)).filter((item) => item.name.endsWith(tag))

    expect(ours).toEqual([
      { id: alvaro.id, name: alvaro.name },
      { id: beta.id, name: beta.name },
    ])
  })

  it('answer 404 for an unknown id', async () => {
    const response = await authed('GET', `${base}/${MISSING_ID}`)

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `${resource} not found with id: ${MISSING_ID}` })
  })

  it('answer 400 for a blank name', async () => {
    const response = await authed('POST', base, { name: '  ', ...full })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'name: must not be blank' })
  })

  it('answer 400 when an optional field has the wrong type', async () => {
    const [field] = Object.keys(full)
    const response = await authed('POST', base, { name: unique('X'), [field]: { nested: true } })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'Malformed JSON request body' })
  })

  it('update every field, clearing the ones sent as null, and keep the event count', async () => {
    const created = await create(base, { name: unique('Antigo'), ...full })
    await link(created.id, 1)
    const name = unique('Novo nome')

    const response = await authed('PUT', `${base}/${created.id}`, { name })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: created.id, name, ...emptyFields, eventCount: 1 })
  })

  it('update the sort column on rename', async () => {
    const created = await create(base, { name: unique('a') })
    await authed('PUT', `${base}/${created.id}`, { name: 'Érica ' + unique('') })
    const row = await env.DB.prepare(`select name_sort from ${table} where id = ?`).bind(created.id).first<{ name_sort: string }>()

    expect(row!.name_sort.startsWith('erica ')).toBe(true)
  })

  it('answer 404 when updating an unknown id', async () => {
    expect((await authed('PUT', `${base}/${MISSING_ID}`, { name: unique('X') })).status).toBe(404)
  })

  it('delete an unused record with 204', async () => {
    const created = await create(base, { name: unique('Temp') })

    expect((await authed('DELETE', `${base}/${created.id}`)).status).toBe(204)
    expect((await authed('GET', `${base}/${created.id}`)).status).toBe(404)
  })

  it('answer 404 when deleting an unknown id', async () => {
    expect((await authed('DELETE', `${base}/${MISSING_ID}`)).status).toBe(404)
  })

  it('answer 409 when deleting a record linked to an event', async () => {
    const created = await create(base, { name: unique('Em uso') })
    await link(created.id, 1)

    const response = await authed('DELETE', `${base}/${created.id}`)

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual(CONFLICT)
    expect((await authed('GET', `${base}/${created.id}`)).status).toBe(200)
  })
})

describe('HD validation', () => {
  const BASE = '/api/hds'

  it('reject a real capacity that is not positive', async () => {
    const response = await authed('POST', BASE, { name: unique('HD'), realCapacityGb: 0 })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'realCapacityGb: must be greater than 0' })
  })

  it('reject a real capacity above the nominal one', async () => {
    const response = await authed('POST', BASE, { name: unique('HD'), capacityGb: 1000, realCapacityGb: 1001 })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      status: 400,
      message: 'realCapacityWithinNominal: must not be greater than the nominal capacity',
    })
  })

  it('accept a real capacity equal to the nominal one, or without a nominal one', async () => {
    await create(BASE, { name: unique('HD'), capacityGb: 1000, realCapacityGb: 1000 })
    await create(BASE, { name: unique('HD'), realCapacityGb: 900 })
  })

  it('join every validation error in one message', async () => {
    const response = await authed('POST', BASE, { name: '', capacityGb: -5, realCapacityGb: -1 })

    expect(await response.json()).toEqual({
      status: 400,
      message:
        'name: must not be blank; realCapacityGb: must be greater than 0; realCapacityWithinNominal: must not be greater than the nominal capacity',
    })
  })

  it('apply the same validation on update', async () => {
    const created = await create(BASE, { name: unique('HD') })
    const response = await authed('PUT', `${BASE}/${created.id}`, { name: created.name, realCapacityGb: -1 })

    expect(response.status).toBe(400)
  })

  it.each([
    { status: 'active' },
    { status: 'BROKEN' },
    { acquisitionDate: '2024-02-30' },
    { acquisitionDate: '29/02/2024' },
    { capacityGb: 1.5 },
    { capacityGb: '100' },
    { usedSpaceGb: 2147483648 },
  ])('answer 400 for an invalid value (%j)', async (field) => {
    const response = await authed('POST', BASE, { name: unique('HD'), ...field })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'Malformed JSON request body' })
  })

  it.each(['ACTIVE', 'FULL', 'DEFECTIVE', 'ARCHIVED'])('accept the status %s', async (status) => {
    expect((await create(BASE, { name: unique('HD'), status })).status).toBe(status)
  })
})

describe('HDs near capacity', () => {
  const BASE = '/api/hds'

  it('list the HDs with at least 90% of the effective capacity used', async () => {
    const tag = unique('')
    const hds = {
      exactly90: { capacityGb: 1000, usedSpaceGb: 900 },
      below90: { capacityGb: 1000, usedSpaceGb: 899 },
      realCapacityCounts: { capacityGb: 1000, realCapacityGb: 900, usedSpaceGb: 810 },
      realCapacityBelow: { capacityGb: 1000, realCapacityGb: 900, usedSpaceGb: 809 },
      full: { capacityGb: 500, usedSpaceGb: 600 },
      noUsedSpace: { capacityGb: 1000 },
      noCapacity: { usedSpaceGb: 100 },
    }
    for (const [key, fields] of Object.entries(hds)) await create(BASE, { name: `${key}${tag}`, ...fields })
    const linked = await create(BASE, { name: `linked${tag}`, capacityGb: 100, usedSpaceGb: 95 })
    await linkHd(linked.id, 2)

    const ours = (await list(`${BASE}/near-capacity`)).filter((hd) => hd.name.endsWith(tag))

    expect(ours.map((hd) => hd.name)).toEqual([`exactly90${tag}`, `full${tag}`, `linked${tag}`, `realCapacityCounts${tag}`])
    expect(ours.find((hd) => hd.id === linked.id)).toEqual({ ...linked, eventCount: 2 })
  })

  it('require a token', async () => {
    expect((await call(`${BASE}/near-capacity`)).status).toBe(401)
  })
})
