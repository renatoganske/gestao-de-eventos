import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { authed, call, unique } from './helpers'

const BASE = '/api/events'
const MISSING_ID = '00000000-0000-4000-8000-000000000000'

type Named = { id: string; name: string }
type EventDto = {
  id: string
  eventCode: string | null
  type: { id: string; name: string; hasWeddingFields: boolean } | null
  name: string
  eventDate: string | null
  daytimeWedding: boolean | null
  outdoorWedding: boolean | null
  guestCount: number | null
  description: string | null
  amount: number | null
  sizeGb: number | null
  deliveryStatus: string | null
  hdId: string | null
  venues: Array<{ venueId: string; venueName: string; role: string | null }>
  customers: Array<{ customerId: string; customerName: string; contracting: boolean }>
  eventProfessionals: Array<{
    eventId: string
    eventCode: string | null
    eventName: string
    professionalId: string
    professionalName: string
    roleInEvent: string | null
  }>
}

async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await authed('POST', path, body)
  expect(response.status).toBe(201)
  return response.json()
}

const newCustomer = (name = unique('Cliente')) => post<Named>('/api/customers', { name })
const newVenue = (name = unique('Local')) => post<Named>('/api/event-venues', { name })
const newProfessional = (name = unique('Pro')) => post<Named>('/api/professionals', { name })
const newType = () => post<Named & { hasWeddingFields: boolean }>('/api/event-types', { name: unique('Tipo'), hasWeddingFields: true })
const newHd = (usedSpaceGb: number | null = 100) => post<Named>('/api/hds', { name: unique('HD'), capacityGb: 2000, usedSpaceGb })
const create = (body: Record<string, unknown>) => post<EventDto>(BASE, { name: unique('Evento'), ...body })

async function get<T>(path: string): Promise<T> {
  const response = await authed('GET', path)
  expect(response.status).toBe(200)
  return response.json()
}

const usedSpace = async (hdId: string) => (await get<{ usedSpaceGb: number | null }>(`/api/hds/${hdId}`)).usedSpaceGb
const put = (id: string, body: Record<string, unknown>) => authed('PUT', `${BASE}/${id}`, body)

describe('events: create and read', () => {
  it('require a token', async () => {
    expect((await call(BASE)).status).toBe(401)
    expect((await call(`${BASE}/${MISSING_ID}`)).status).toBe(401)
  })

  it('create an event with every field and link, in the EventDto shape', async () => {
    const [type, hd] = [await newType(), await newHd()]
    const [ceremony, reception] = [await newVenue(`Zé Igreja ${unique('')}`), await newVenue(`Ápice Salão ${unique('')}`)]
    const [ana, bia] = [await newCustomer(`Bia ${unique('')}`), await newCustomer(`Ana ${unique('')}`)]
    const [photo, video] = [await newProfessional(`Ícaro ${unique('')}`), await newProfessional(`Hugo ${unique('')}`)]

    const created = await post<EventDto>(BASE, {
      eventCode: 'CAS-001',
      eventTypeId: type.id,
      name: 'Casamento Ana e Bia',
      eventDate: '2027-03-20',
      daytimeWedding: true,
      outdoorWedding: false,
      guestCount: 150,
      description: 'Sítio',
      amount: 8500.5,
      sizeGb: 120,
      deliveryStatus: 'PENDING',
      hdId: hd.id,
      venues: [
        { venueId: ceremony.id, role: 'Cerimônia' },
        { venueId: reception.id, role: 'Recepção' },
      ],
      customers: [{ customerId: ana.id }, { customerId: bia.id, contracting: true }],
      professionals: [
        { professionalId: photo.id, roleInEvent: 'Fotógrafo' },
        { professionalId: video.id, roleInEvent: 'Vídeo' },
      ],
    })

    expect(created).toEqual({
      id: expect.any(String),
      eventCode: 'CAS-001',
      type,
      name: 'Casamento Ana e Bia',
      eventDate: '2027-03-20',
      daytimeWedding: true,
      outdoorWedding: false,
      guestCount: 150,
      description: 'Sítio',
      amount: 8500.5,
      sizeGb: 120,
      deliveryStatus: 'PENDING',
      hdId: hd.id,
      // Locais por nome, sem acento.
      venues: [
        { venueId: reception.id, venueName: reception.name, role: 'Recepção' },
        { venueId: ceremony.id, venueName: ceremony.name, role: 'Cerimônia' },
      ],
      // Contratante primeiro.
      customers: [
        { customerId: bia.id, customerName: bia.name, contracting: true },
        { customerId: ana.id, customerName: ana.name, contracting: false },
      ],
      // Profissionais por nome, sem acento.
      eventProfessionals: [
        { eventId: created.id, eventCode: 'CAS-001', eventName: 'Casamento Ana e Bia', professionalId: video.id, professionalName: video.name, roleInEvent: 'Vídeo' },
        { eventId: created.id, eventCode: 'CAS-001', eventName: 'Casamento Ana e Bia', professionalId: photo.id, professionalName: photo.name, roleInEvent: 'Fotógrafo' },
      ],
    })
    expect(await get(`${BASE}/${created.id}`)).toEqual(created)
  })

  it('create an event with only the name, everything else null or empty', async () => {
    const name = unique('Só nome')

    expect(await post(BASE, { name })).toEqual({
      id: expect.any(String),
      eventCode: null,
      type: null,
      name,
      eventDate: null,
      daytimeWedding: null,
      outdoorWedding: null,
      guestCount: null,
      description: null,
      amount: null,
      sizeGb: null,
      deliveryStatus: null,
      hdId: null,
      venues: [],
      customers: [],
      eventProfessionals: [],
    })
  })

  it('fill the search and sort columns of the event code', async () => {
    const created = await create({ eventCode: 'ÁB-12' })
    const row = await env.DB.prepare('select event_code_norm, event_code_sort from tb_event where id = ?')
      .bind(created.id)
      .first()

    expect(row).toEqual({ event_code_norm: 'áb-12', event_code_sort: 'ab-12' })
  })

  it('keep the last entry of a repeated venue or professional', async () => {
    const [venue, professional] = [await newVenue(), await newProfessional()]

    const created = await create({
      venues: [
        { venueId: venue.id, role: 'first' },
        { venueId: venue.id, role: 'last' },
      ],
      professionals: [
        { professionalId: professional.id, roleInEvent: 'first' },
        { professionalId: professional.id, roleInEvent: 'last' },
      ],
    })

    expect(created.venues).toEqual([{ venueId: venue.id, venueName: venue.name, role: 'last' }])
    expect(created.eventProfessionals.map((p) => p.roleInEvent)).toEqual(['last'])
  })

  it('keep a repeated customer once, as contracting if any entry says so', async () => {
    const customer = await newCustomer()

    const created = await create({
      customers: [{ customerId: customer.id, contracting: true }, { customerId: customer.id }],
    })

    expect(created.customers).toEqual([{ customerId: customer.id, customerName: customer.name, contracting: true }])
  })

  it('answer 404 for an unknown id', async () => {
    const response = await authed('GET', `${BASE}/${MISSING_ID}`)

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `Event not found with id: ${MISSING_ID}` })
  })

  it('list every event, newest first and undated last', async () => {
    const tag = unique('')
    await create({ name: `old${tag}`, eventDate: '2020-01-01' })
    await create({ name: `none${tag}` })
    await create({ name: `new${tag}`, eventDate: '2030-01-01' })

    const ours = (await get<EventDto[]>(BASE)).filter((e) => e.name.endsWith(tag)).map((e) => e.name)

    expect(ours).toEqual([`new${tag}`, `old${tag}`, `none${tag}`])
  })
})

describe('events: validation', () => {
  it.each([{}, { name: '' }])('answer 400 for a blank name (%j)', async (body) => {
    const response = await authed('POST', BASE, body)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'name: must not be blank' })
  })

  it('answer 400 for a link without its id, naming the position', async () => {
    const venue = await newVenue()
    const response = await authed('POST', BASE, {
      name: unique('E'),
      venues: [{ venueId: venue.id }, { role: 'x' }],
      customers: [{ contracting: true }],
      professionals: [{ roleInEvent: 'x' }],
    })

    expect(await response.json()).toEqual({
      status: 400,
      message:
        'venues[1].venueId: must not be null; customers[0].customerId: must not be null; professionals[0].professionalId: must not be null',
    })
  })

  it('answer 400 for more than one contracting customer', async () => {
    const [a, b] = [await newCustomer(), await newCustomer()]
    const response = await authed('POST', BASE, {
      name: unique('E'),
      customers: [
        { customerId: a.id, contracting: true },
        { customerId: b.id, contracting: true },
      ],
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      status: 400,
      message: 'atMostOneContractingCustomer: at most one customer can be marked as contracting',
    })
  })

  it.each([
    { guestCount: 1.5 },
    { amount: '10' },
    { sizeGb: 2147483648 },
    { deliveryStatus: 'LOST' },
    { eventDate: '2027-02-30' },
    { daytimeWedding: 'yes' },
    { hdId: 'abc' },
    { venues: {} },
    { customers: [null] },
    { professionals: [{ professionalId: 7 }] },
  ])('answer 400 for a value of the wrong type (%j)', async (field) => {
    const response = await authed('POST', BASE, { name: unique('E'), ...field })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'Malformed JSON request body' })
  })

  it.each([
    ['eventTypeId', 'EventType'],
    ['hdId', 'Hd'],
  ])('answer 404 for an unknown %s', async (field, resource) => {
    const response = await authed('POST', BASE, { name: unique('E'), [field]: MISSING_ID })

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `${resource} not found with id: ${MISSING_ID}` })
  })

  it.each([
    ['venues', 'venueId', 'EventVenue'],
    ['customers', 'customerId', 'Customer'],
    ['professionals', 'professionalId', 'Professional'],
  ])('answer 404 for an unknown link in %s, saving nothing', async (field, idField, resource) => {
    const name = unique('Nada gravado')
    const response = await authed('POST', BASE, { name, [field]: [{ [idField]: MISSING_ID }] })

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `${resource} not found with id: ${MISSING_ID}` })
    expect((await get<EventDto[]>(BASE)).some((e) => e.name === name)).toBe(false)
  })

  it('check the type before the HD, as the Java service does', async () => {
    const response = await authed('POST', BASE, { name: unique('E'), eventTypeId: MISSING_ID, hdId: MISSING_ID })

    expect(((await response.json()) as { message: string }).message).toBe(`EventType not found with id: ${MISSING_ID}`)
  })
})

describe('events: update', () => {
  it('replace every field', async () => {
    const created = await create({ eventCode: 'OLD', description: 'old', amount: 10, daytimeWedding: true })
    const name = unique('Novo')

    const response = await put(created.id, { name, eventCode: 'NEW' })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      id: created.id,
      name,
      eventCode: 'NEW',
      description: null,
      amount: null,
      daytimeWedding: null,
    })
  })

  it('keep every link when the lists are null', async () => {
    const [venue, customer, professional] = [await newVenue(), await newCustomer(), await newProfessional()]
    const created = await create({
      venues: [{ venueId: venue.id }],
      customers: [{ customerId: customer.id, contracting: true }],
      professionals: [{ professionalId: professional.id }],
    })

    const updated: EventDto = await (await put(created.id, { name: created.name, venues: null })).json()

    expect(updated.venues).toEqual(created.venues)
    expect(updated.customers).toEqual(created.customers)
    expect(updated.eventProfessionals).toEqual(created.eventProfessionals)
  })

  it('remove every link when the lists are empty', async () => {
    const created = await create({
      venues: [{ venueId: (await newVenue()).id }],
      customers: [{ customerId: (await newCustomer()).id }],
      professionals: [{ professionalId: (await newProfessional()).id }],
    })

    const updated: EventDto = await (await put(created.id, { name: created.name, venues: [], customers: [], professionals: [] })).json()

    expect([updated.venues, updated.customers, updated.eventProfessionals]).toEqual([[], [], []])
  })

  it('replace the links with the new lists', async () => {
    const [oldVenue, newVenueValue] = [await newVenue(), await newVenue()]
    const [first, second] = [await newCustomer(), await newCustomer()]
    const created = await create({
      venues: [{ venueId: oldVenue.id }],
      customers: [{ customerId: first.id, contracting: true }],
    })

    const updated: EventDto = await (
      await put(created.id, {
        name: created.name,
        venues: [{ venueId: newVenueValue.id, role: 'Festa' }],
        customers: [{ customerId: first.id }, { customerId: second.id, contracting: true }],
      })
    ).json()

    expect(updated.venues).toEqual([{ venueId: newVenueValue.id, venueName: newVenueValue.name, role: 'Festa' }])
    expect(updated.customers).toEqual([
      { customerId: second.id, customerName: second.name, contracting: true },
      { customerId: first.id, customerName: first.name, contracting: false },
    ])
  })

  it('answer 404 for an unknown event', async () => {
    const response = await put(MISSING_ID, { name: unique('E') })

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `Event not found with id: ${MISSING_ID}` })
  })

  it('leave the event untouched when a link is unknown', async () => {
    const venue = await newVenue()
    const created = await create({ eventCode: 'KEEP', venues: [{ venueId: venue.id }] })

    const response = await put(created.id, { name: 'changed', venues: [{ venueId: MISSING_ID }] })

    expect(response.status).toBe(404)
    expect(await get(`${BASE}/${created.id}`)).toEqual(created)
  })
})

describe('events: HD used space', () => {
  it('add the size to the HD on create', async () => {
    const hd = await newHd(100)
    await create({ hdId: hd.id, sizeGb: 50 })

    expect(await usedSpace(hd.id)).toBe(150)
  })

  it('count an HD without used space as zero', async () => {
    const hd = await newHd(null)
    await create({ hdId: hd.id, sizeGb: 40 })

    expect(await usedSpace(hd.id)).toBe(40)
  })

  it('leave the HD alone when the event has no size or size zero', async () => {
    const hd = await newHd(null)
    await create({ hdId: hd.id })
    await create({ hdId: hd.id, sizeGb: 0 })

    expect(await usedSpace(hd.id)).toBeNull()
  })

  it('apply the size difference on update', async () => {
    const hd = await newHd(100)
    const event = await create({ hdId: hd.id, sizeGb: 50 })

    await put(event.id, { name: event.name, hdId: hd.id, sizeGb: 80 })

    expect(await usedSpace(hd.id)).toBe(180)
  })

  it('move the size when the event changes HD', async () => {
    const [from, to] = [await newHd(100), await newHd(10)]
    const event = await create({ hdId: from.id, sizeGb: 50 })

    await put(event.id, { name: event.name, hdId: to.id, sizeGb: 60 })

    expect([await usedSpace(from.id), await usedSpace(to.id)]).toEqual([100, 70])
  })

  it('give the size back when the event loses its HD', async () => {
    const hd = await newHd(100)
    const event = await create({ hdId: hd.id, sizeGb: 50 })

    await put(event.id, { name: event.name })

    expect(await usedSpace(hd.id)).toBe(100)
  })

  it('leave the HD untouched when the update fails', async () => {
    const hd = await newHd(100)
    const event = await create({ hdId: hd.id, sizeGb: 50 })

    await put(event.id, { name: event.name, hdId: hd.id, sizeGb: 80, customers: [{ customerId: MISSING_ID }] })

    expect(await usedSpace(hd.id)).toBe(150)
  })
})

describe('events: delete', () => {
  it('delete the event and its links with 204, giving the size back to the HD', async () => {
    const hd = await newHd(100)
    const [venue, customer, professional] = [await newVenue(), await newCustomer(), await newProfessional()]
    const event = await create({
      hdId: hd.id,
      sizeGb: 30,
      venues: [{ venueId: venue.id }],
      customers: [{ customerId: customer.id }],
      professionals: [{ professionalId: professional.id }],
    })

    expect((await authed('DELETE', `${BASE}/${event.id}`)).status).toBe(204)

    expect((await authed('GET', `${BASE}/${event.id}`)).status).toBe(404)
    expect(await usedSpace(hd.id)).toBe(100)
    // Os cadastros ficaram livres e já podem ser excluídos.
    for (const path of [`/api/event-venues/${venue.id}`, `/api/customers/${customer.id}`, `/api/professionals/${professional.id}`]) {
      expect((await authed('DELETE', path)).status).toBe(204)
    }
  })

  it('answer 404 for an unknown event', async () => {
    const response = await authed('DELETE', `${BASE}/${MISSING_ID}`)

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `Event not found with id: ${MISSING_ID}` })
  })
})
