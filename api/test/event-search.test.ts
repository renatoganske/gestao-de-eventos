import { describe, expect, it } from 'vitest'
import { currentMonth, today } from '../src/time'
import { authed, call, unique } from './helpers'

type Named = { id: string; name: string }
type ListItem = {
  id: string
  eventCode: string | null
  type: { id: string; name: string; hasWeddingFields: boolean } | null
  name: string
  eventDate: string | null
  deliveryStatus: string | null
  hdId: string | null
  hdName: string | null
  venues: Array<{ venueId: string; venueName: string; role: string | null }>
  customers: Array<{ customerId: string; customerName: string; contracting: boolean }>
  professionalCount: number
}
type Page = { content: ListItem[]; page: number; size: number; totalElements: number; totalPages: number }

async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await authed('POST', path, body)
  expect(response.status).toBe(201)
  return response.json()
}

async function get<T>(path: string): Promise<T> {
  const response = await authed('GET', path)
  expect(response.status).toBe(200)
  return response.json()
}

const newCustomer = (name = unique('Cliente')) => post<Named>('/api/customers', { name })
const newVenue = (name = unique('Local')) => post<Named>('/api/event-venues', { name })
const newProfessional = () => post<Named>('/api/professionals', { name: unique('Pro') })
const newType = (name = unique('Tipo')) => post<Named>('/api/event-types', { name })
const newHd = (name = unique('HD')) => post<Named>('/api/hds', { name })

/**
 * Cada teste marca os seus eventos com um código único e busca por ele, para não ver
 * os eventos dos outros testes no mesmo banco.
 */
function scope() {
  const tag = unique('T').replace(/\s/g, '')
  return {
    tag,
    event: (code: string, body: Record<string, unknown> = {}) =>
      post<ListItem & { id: string }>('/api/events', { name: `Evento ${code}`, eventCode: `${tag}-${code}`, ...body }),
    search: async (query = '') => get<Page>(`/api/events/search?eventCode=${tag}${query}`),
    codes: async (query = '') =>
      (await get<Page>(`/api/events/search?eventCode=${tag}${query}`)).content.map((e) => e.eventCode!.slice(tag.length + 1)),
  }
}

describe('event search: shape and paging', () => {
  it('require a token', async () => {
    for (const path of ['/api/events/search', '/api/events/upcoming', '/api/dashboard/summary']) {
      expect((await call(path)).status).toBe(401)
    }
  })

  it('return a page of list items in the EventListItemDto shape', async () => {
    const { event, search } = scope()
    const [type, hd, venue, customer] = [await newType(), await newHd(), await newVenue(), await newCustomer()]
    const [p1, p2] = [await newProfessional(), await newProfessional()]
    const created = await event('A', {
      eventTypeId: type.id,
      eventDate: '2027-05-01',
      deliveryStatus: 'PENDING',
      hdId: hd.id,
      venues: [{ venueId: venue.id, role: 'Festa' }],
      customers: [{ customerId: customer.id, contracting: true }],
      professionals: [{ professionalId: p1.id }, { professionalId: p2.id }],
    })

    expect(await search()).toEqual({
      content: [
        {
          id: created.id,
          eventCode: created.eventCode,
          type: { id: type.id, name: type.name, hasWeddingFields: false },
          name: 'Evento A',
          eventDate: '2027-05-01',
          deliveryStatus: 'PENDING',
          hdId: hd.id,
          hdName: hd.name,
          venues: [{ venueId: venue.id, venueName: venue.name, role: 'Festa' }],
          customers: [{ customerId: customer.id, customerName: customer.name, contracting: true }],
          professionalCount: 2,
        },
      ],
      page: 0,
      size: 50,
      totalElements: 1,
      totalPages: 1,
    })
  })

  it('page the results and count the total', async () => {
    const { event, search, codes } = scope()
    for (const [code, date] of [['A', '2027-01-05'], ['B', '2027-01-04'], ['C', '2027-01-03'], ['D', '2027-01-02'], ['E', '2027-01-01']]) {
      await event(code, { eventDate: date })
    }

    expect(await codes('&size=2')).toEqual(['A', 'B'])
    expect(await codes('&size=2&page=2')).toEqual(['E'])
    const third = await search('&size=2&page=3')
    expect(third).toMatchObject({ content: [], page: 3, size: 2, totalElements: 5, totalPages: 3 })
  })

  it.each([
    ['&page=-1', 'Invalid page -1: pages start at 0.'],
    ['&size=0', 'Invalid size 0: use 1 to 500 events per page.'],
    ['&size=501', 'Invalid size 501: use 1 to 500 events per page.'],
    ['&sort=name', "Invalid sort 'name': use <key>,<asc|desc> with key one of code, customer, venues, type, date, hd, status."],
    ['&sort=date,up', "Invalid sort 'date,up': use <key>,<asc|desc> with key one of code, customer, venues, type, date, hd, status."],
    ['&sort=date,asc,x', "Invalid sort 'date,asc,x': use <key>,<asc|desc> with key one of code, customer, venues, type, date, hd, status."],
    ['&page=abc', 'page: must be an integer'],
    ['&from=2027-13-01', 'from: must be a valid date (yyyy-MM-dd)'],
    ['&deliveryStatus=LOST', 'deliveryStatus: must be one of PENDING, DELIVERED, ARCHIVED'],
    ['&daytimeWedding=maybe', 'daytimeWedding: must be true or false'],
    ['&hdId=abc', 'hdId: must be a valid UUID'],
  ])('answer 400 for %s', async (query, message) => {
    const response = await authed('GET', `/api/events/search?x=1${query}`)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message })
  })
})

describe('event search: filters', () => {
  it('filter by type, HD and delivery status', async () => {
    const { event, codes } = scope()
    const [type, hd] = [await newType(), await newHd()]
    await event('A', { eventTypeId: type.id, hdId: hd.id, deliveryStatus: 'PENDING' })
    await event('B', { eventTypeId: type.id, deliveryStatus: 'DELIVERED' })
    await event('C', { hdId: hd.id, deliveryStatus: 'PENDING' })

    expect(await codes(`&eventTypeId=${type.id}&sort=code`)).toEqual(['A', 'B'])
    expect(await codes(`&hdId=${hd.id}&sort=code`)).toEqual(['A', 'C'])
    expect(await codes('&deliveryStatus=PENDING&sort=code')).toEqual(['A', 'C'])
    expect(await codes(`&eventTypeId=${type.id}&deliveryStatus=PENDING`)).toEqual(['A'])
  })

  it('filter by any linked venue, professional or customer', async () => {
    const { event, codes } = scope()
    const [v1, v2, pro, cus] = [await newVenue(), await newVenue(), await newProfessional(), await newCustomer()]
    await event('A', { venues: [{ venueId: v1.id }, { venueId: v2.id }], professionals: [{ professionalId: pro.id }] })
    await event('B', { venues: [{ venueId: v2.id }], customers: [{ customerId: cus.id }] })
    await event('C')

    expect(await codes(`&venueId=${v2.id}&sort=code`)).toEqual(['A', 'B'])
    expect(await codes(`&professionalId=${pro.id}`)).toEqual(['A'])
    expect(await codes(`&customerId=${cus.id}`)).toEqual(['B'])
  })

  it('filter by period, inclusive, leaving undated events out', async () => {
    const { event, codes } = scope()
    await event('A', { eventDate: '2027-01-01' })
    await event('B', { eventDate: '2027-01-15' })
    await event('C', { eventDate: '2027-01-31' })
    await event('D')

    expect(await codes('&from=2027-01-15&sort=code')).toEqual(['B', 'C'])
    expect(await codes('&to=2027-01-15&sort=code')).toEqual(['A', 'B'])
    expect(await codes('&from=2027-01-01&to=2027-01-31&sort=code')).toEqual(['A', 'B', 'C'])
    expect(await codes('&sort=code')).toEqual(['A', 'B', 'C', 'D'])
  })

  it('match the wedding flags only when they are set', async () => {
    const { event, codes } = scope()
    await event('A', { daytimeWedding: true, outdoorWedding: false })
    await event('B', { daytimeWedding: false, outdoorWedding: false })
    await event('C')

    expect(await codes('&daytimeWedding=true')).toEqual(['A'])
    expect(await codes('&daytimeWedding=no')).toEqual(['B'])
    expect(await codes('&outdoorWedding=0&sort=code')).toEqual(['A', 'B'])
  })

  it('match the customer name partially, ignoring case, on any customer', async () => {
    const { event, codes } = scope()
    const name = unique('Silva')
    const [joao, maria] = [await newCustomer(`JOÃO ${name}`), await newCustomer(`Maria ${unique('')}`)]
    await event('A', { customers: [{ customerId: maria.id, contracting: true }, { customerId: joao.id }] })
    await event('B', { customers: [{ customerId: maria.id }] })

    expect(await codes(`&customerName=${encodeURIComponent(`joão ${name}`.toLowerCase())}`)).toEqual(['A'])
    expect(await codes('&customerName=joao')).toEqual([])
  })

  it('match q against the event code or any customer name', async () => {
    const { tag, event } = scope()
    const marker = unique('Zq').replace(/\s/g, '')
    const customer = await newCustomer(`Cliente ${marker}`)
    await event('A', { customers: [{ customerId: customer.id }] })
    await post('/api/events', { name: 'B', eventCode: `${marker}-B` })
    await event('C')

    const page = await get<Page>(`/api/events/search?q=${marker.toLowerCase()}&sort=code`)

    expect(page.content.map((e) => e.eventCode).sort()).toEqual([`${marker}-B`, `${tag}-A`].sort())
  })

  it('treat % and _ typed by the user literally', async () => {
    const { tag, event } = scope()
    await event('50%_OFF')
    await event('50xxOFF')

    const matches = async (fragment: string) =>
      (await get<Page>(`/api/events/search?eventCode=${tag}&q=${encodeURIComponent(fragment)}`)).content.length

    expect(await matches('50%_')).toBe(1)
    expect(await matches('0_O')).toBe(0)
  })

  it('ignore a blank text filter', async () => {
    const { event, search } = scope()
    await event('A')

    expect((await search('&q=%20%20&customerName=%20')).totalElements).toBe(1)
  })
})

describe('event search: sorting', () => {
  it('sort by date descending by default, undated last, then by code', async () => {
    const { event, codes } = scope()
    await event('B', { eventDate: '2027-01-01' })
    await event('A', { eventDate: '2027-01-01' })
    await event('C', { eventDate: '2028-01-01' })
    await event('D')

    expect(await codes()).toEqual(['C', 'A', 'B', 'D'])
    expect(await codes('&sort=date,asc')).toEqual(['A', 'B', 'C', 'D'])
  })

  it('sort by code ignoring accents, in both directions', async () => {
    const { event, codes } = scope()
    await event('b')
    await event('Á')
    await event('c')

    expect(await codes('&sort=code')).toEqual(['Á', 'b', 'c'])
    expect(await codes('&sort=CODE,DESC')).toEqual(['c', 'b', 'Á'])
  })

  it.each([
    ['type', (name: string) => newType(name).then((t) => ({ eventTypeId: t.id }))],
    ['hd', (name: string) => newHd(name).then((h) => ({ hdId: h.id }))],
    ['venues', (name: string) => newVenue(name).then((v) => ({ venues: [{ venueId: v.id }] }))],
  ] as const)('sort by %s name, empty last in both directions', async (key, link) => {
    const { event, codes } = scope()
    const prefix = unique('')
    await event('A', await link(`b${prefix}`))
    await event('B', await link(`Á${prefix}`))
    await event('C')

    expect(await codes(`&sort=${key},asc`)).toEqual(['B', 'A', 'C'])
    expect(await codes(`&sort=${key},desc`)).toEqual(['A', 'B', 'C'])
  })

  it('sort by status, empty last', async () => {
    const { event, codes } = scope()
    await event('A', { deliveryStatus: 'PENDING' })
    await event('B', { deliveryStatus: 'ARCHIVED' })
    await event('C', { deliveryStatus: 'DELIVERED' })
    await event('D')

    expect(await codes('&sort=status')).toEqual(['B', 'C', 'A', 'D'])
    expect(await codes('&sort=status,desc')).toEqual(['A', 'C', 'B', 'D'])
  })

  it('sort by the contracting customer, or the first customer by name', async () => {
    const { event, codes } = scope()
    const prefix = unique('')
    const [ana, bia, caio] = [await newCustomer(`ana${prefix}`), await newCustomer(`Bia${prefix}`), await newCustomer(`caio${prefix}`)]
    // Contratante Caio, apesar de Ana vir antes por nome.
    await event('A', { customers: [{ customerId: ana.id }, { customerId: caio.id, contracting: true }] })
    // Sem contratante: conta o primeiro por nome, Bia.
    await event('B', { customers: [{ customerId: caio.id }, { customerId: bia.id }] })
    await event('C')

    expect(await codes('&sort=customer')).toEqual(['B', 'A', 'C'])
    expect(await codes('&sort=customer,desc')).toEqual(['A', 'B', 'C'])
  })
})

describe('upcoming events', () => {
  it('list events from today on, soonest first, without undated or past ones', async () => {
    const { tag, event } = scope()
    await event('LATER', { eventDate: '2999-12-31' })
    await event('TODAY', { eventDate: today() })
    await event('PAST', { eventDate: '2000-01-01' })
    await event('NONE')

    const upcoming = await get<ListItem[]>('/api/events/upcoming?limit=50')
    const ours = upcoming.filter((e) => e.eventCode?.startsWith(tag)).map((e) => e.eventCode!.slice(tag.length + 1))

    expect(ours[0]).toBe('TODAY')
    expect(ours).not.toContain('PAST')
    expect(ours).not.toContain('NONE')
    expect(upcoming.map((e) => e.eventDate!)).toEqual([...upcoming.map((e) => e.eventDate!)].sort())
  })

  it('return five events by default', async () => {
    const { event } = scope()
    for (let i = 0; i < 6; i++) await event(`U${i}`, { eventDate: today() })

    expect(await get<ListItem[]>('/api/events/upcoming')).toHaveLength(5)
  })

  it.each([0, 51])('answer 400 for limit %i', async (limit) => {
    const response = await authed('GET', `/api/events/upcoming?limit=${limit}`)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: `Invalid limit ${limit}: use 1 to 50 events.` })
  })
})

describe('dashboard summary', () => {
  type Summary = { eventsThisMonth: number; pendingDeliveries: number; hdsNearCapacity: number }

  it('count this month, pending deliveries and HDs near capacity', async () => {
    const before = await get<Summary>('/api/dashboard/summary')
    const { first, last } = currentMonth()
    const { event } = scope()
    await event('FIRST', { eventDate: first, deliveryStatus: 'PENDING' })
    await event('LAST', { eventDate: last, deliveryStatus: 'DELIVERED' })
    await event('OUT', { eventDate: '2000-01-01', deliveryStatus: 'PENDING' })
    await post('/api/hds', { name: unique('HD'), capacityGb: 100, usedSpaceGb: 95 })
    await post('/api/hds', { name: unique('HD'), capacityGb: 100, usedSpaceGb: 10 })

    const after = await get<Summary>('/api/dashboard/summary')

    expect(after).toEqual({
      eventsThisMonth: before.eventsThisMonth + 2,
      pendingDeliveries: before.pendingDeliveries + 2,
      hdsNearCapacity: before.hdsNearCapacity + 1,
    })
  })
})

describe('business time zone', () => {
  it('use São Paulo time for today and this month', () => {
    // 02:00 UTC de 1º de janeiro ainda é 31 de dezembro em São Paulo (UTC-3).
    const now = new Date('2027-01-01T02:00:00Z')

    expect(today(now)).toBe('2026-12-31')
    expect(currentMonth(now)).toEqual({ first: '2026-12-01', last: '2026-12-31' })
    expect(currentMonth(new Date('2028-02-10T12:00:00Z'))).toEqual({ first: '2028-02-01', last: '2028-02-29' })
  })
})
