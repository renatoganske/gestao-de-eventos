import bcrypt from 'bcryptjs'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { buildCopySql, buildCopyStatements, convertRow, countSql, selectSql, TABLES, type TableRows } from '../tools/neon-to-d1'
import { authed, login, unique } from './helpers'

const table = (name: string) => TABLES.find((t) => t.name === name)!

/** UUIDs novos a cada teste: o banco de teste é compartilhado com os outros arquivos. */
const uuid = () => crypto.randomUUID()

/** Linhas como o driver `pg` entrega: uuid em texto, date em texto, bigint em texto, booleanos. */
function sampleData() {
  const ids = {
    type: uuid(),
    proType: uuid(),
    tag: uuid(),
    customer: uuid(),
    customer2: uuid(),
    hd: uuid(),
    venue: uuid(),
    professional: uuid(),
    event: uuid(),
    bare: uuid(),
    user: uuid(),
  }
  const tag = unique('Copia').replace(/\s/g, '')
  const rows: Record<string, Record<string, unknown>[]> = {
    tb_event_type: [{ id: ids.type.toUpperCase(), name: `Casamento ${tag}`, has_wedding_fields: true }],
    tb_professional_type: [{ id: ids.proType, name: `Assistente ${tag}` }],
    tb_specialty_tag: [{ id: ids.tag, name: `Drone ${tag}` }],
    tb_customer: [
      { id: ids.customer, name: `JOÃO D'Ávila ${tag}`, contact: '(47) 9999', address: null, notes: 'linha 1\nlinha 2' },
      { id: ids.customer2, name: `Ana ${tag}`, contact: null, address: null, notes: null },
    ],
    tb_hd: [
      {
        id: ids.hd,
        name: `HD Á ${tag}`,
        capacity_gb: 1000,
        real_capacity_gb: 931,
        used_space_gb: 900,
        physical_location: null,
        serial_number: 'SN1',
        acquisition_date: '2021-03-04',
        status: 'ACTIVE',
      },
    ],
    tb_event_venue: [{ id: ids.venue, name: `Igreja ${tag}`, address: null, city: 'Blumenau', state: 'SC', type: null }],
    tb_professional: [{ id: ids.professional, name: `Pro ${tag}`, professional_type_id: ids.proType, contact: null, other_info: null }],
    tb_professional_specialty: [{ professional_id: ids.professional, specialty_tag_id: ids.tag }],
    tb_event: [
      {
        id: ids.event,
        event_code: `ÉV-${tag}`,
        event_type_id: ids.type,
        name: 'Casamento',
        event_date: '2024-02-29',
        daytime_wedding: true,
        outdoor_wedding: false,
        guest_count: '180',
        description: null,
        amount: 8500,
        size_gb: 120,
        delivery_status: 'DELIVERED',
        hd_id: ids.hd,
      },
      {
        id: ids.bare,
        event_code: null,
        event_type_id: null,
        name: 'Sem nada',
        event_date: null,
        daytime_wedding: null,
        outdoor_wedding: null,
        guest_count: null,
        description: null,
        amount: 1234.5,
        size_gb: null,
        delivery_status: null,
        hd_id: null,
      },
    ],
    tb_event_customer: [
      { event_id: ids.event, customer_id: ids.customer, contracting: false },
      { event_id: ids.event, customer_id: ids.customer2, contracting: true },
    ],
    tb_event_event_venue: [{ event_id: ids.event, event_venue_id: ids.venue, role: 'Cerimônia' }],
    tb_event_professional: [{ event_id: ids.event, professional_id: ids.professional, role_in_event: '2º fotógrafo' }],
    tb_app_user: [{ id: ids.user, username: `user-${tag}`, password_hash: bcrypt.hashSync('senha-da-copia', 4) }],
  }
  const data: TableRows[] = TABLES.map((t) => ({ table: t, rows: rows[t.name] }))
  return { ids, tag, data }
}

async function applyCopy(data: TableRows[]) {
  const statements = buildCopyStatements(data, { replace: false })
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)))
}

describe('copy from Neon to D1', () => {
  it('cover the 13 tables in foreign key order', () => {
    expect(TABLES.map((t) => t.name)).toEqual([
      'tb_event_type',
      'tb_professional_type',
      'tb_specialty_tag',
      'tb_customer',
      'tb_hd',
      'tb_event_venue',
      'tb_professional',
      'tb_professional_specialty',
      'tb_event',
      'tb_event_customer',
      'tb_event_event_venue',
      'tb_event_professional',
      'tb_app_user',
    ])
    expect(selectSql(table('tb_event_customer'))).toBe(
      'select event_id, customer_id, contracting from tb_event_customer order by event_id, customer_id',
    )
  })

  it('write every D1 column, so the copy matches the schema', async () => {
    for (const t of TABLES) {
      const { results } = await env.DB.prepare(`select name from pragma_table_info('${t.name}')`).all<{ name: string }>()
      const written = buildCopyStatements([{ table: t, rows: [] }], { replace: false })
      expect(written).toEqual([])
      const columns = [...t.columns.map((c) => c.name), ...(t.derived ?? []).flatMap((d) => [d.norm, d.sort])]
      expect(columns.sort()).toEqual(results.map((r) => r.name).sort())
    }
  })

  it('serve the copied event through the API exactly as stored', async () => {
    const { ids, tag, data } = sampleData()
    await applyCopy(data)

    const response = await authed('GET', `/api/events/${ids.event}`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: ids.event,
      eventCode: `ÉV-${tag}`,
      type: { id: ids.type, name: `Casamento ${tag}`, hasWeddingFields: true },
      name: 'Casamento',
      eventDate: '2024-02-29',
      daytimeWedding: true,
      outdoorWedding: false,
      guestCount: 180,
      description: null,
      amount: 8500,
      sizeGb: 120,
      deliveryStatus: 'DELIVERED',
      hdId: ids.hd,
      venues: [{ venueId: ids.venue, venueName: `Igreja ${tag}`, role: 'Cerimônia' }],
      customers: [
        { customerId: ids.customer2, customerName: `Ana ${tag}`, contracting: true },
        { customerId: ids.customer, customerName: `JOÃO D'Ávila ${tag}`, contracting: false },
      ],
      eventProfessionals: [
        {
          eventId: ids.event,
          eventCode: `ÉV-${tag}`,
          eventName: 'Casamento',
          professionalId: ids.professional,
          professionalName: `Pro ${tag}`,
          roleInEvent: '2º fotógrafo',
        },
      ],
    })
  })

  it('keep nulls, quotes, line breaks and fractional amounts', async () => {
    const { ids, data } = sampleData()
    await applyCopy(data)

    const bare = (await (await authed('GET', `/api/events/${ids.bare}`)).json()) as Record<string, unknown>
    const customer = (await (await authed('GET', `/api/customers/${ids.customer}`)).json()) as Record<string, unknown>

    expect(bare).toMatchObject({ eventCode: null, type: null, eventDate: null, daytimeWedding: null, guestCount: null, amount: 1234.5, hdId: null })
    expect(customer).toMatchObject({ notes: 'linha 1\nlinha 2', address: null, eventCount: 1 })
  })

  it('fill the search and sort columns, so search and accents work on copied data', async () => {
    const { tag, data } = sampleData()
    await applyCopy(data)

    const byName = (await (await authed('GET', `/api/events/search?customerName=${encodeURIComponent(`joão d'ávila ${tag}`)}`)).json()) as {
      totalElements: number
    }
    const byCode = (await (await authed('GET', `/api/events/search?eventCode=${encodeURIComponent(`év-${tag}`)}`)).json()) as {
      totalElements: number
    }
    const row = await env.DB.prepare('select name_sort from tb_hd where name = ?').bind(`HD Á ${tag}`).first<{ name_sort: string }>()

    expect(byName.totalElements).toBe(1)
    expect(byCode.totalElements).toBe(1)
    expect(row?.name_sort).toBe(`hd a ${tag}`.toLowerCase())
  })

  it('copy the login user with its password hash', async () => {
    const { tag, data } = sampleData()
    await applyCopy(data)

    expect((await login(`user-${tag}`, 'senha-da-copia')).status).toBe(200)
  })

  it('count every table in one query', async () => {
    const counts = await env.DB.prepare(countSql()).first<Record<string, number>>()

    expect(Object.keys(counts!)).toEqual(TABLES.map((t) => t.name))
  })

  it('delete in reverse foreign key order before inserting, with replace', () => {
    const { data } = sampleData()

    const sql = buildCopySql(data, { replace: true }).split('\n')

    expect(sql.slice(0, 3)).toEqual(['delete from tb_app_user;', 'delete from tb_event_professional;', 'delete from tb_event_event_venue;'])
    expect(sql[12]).toBe('delete from tb_event_type;')
    expect(sql[13]).toMatch(/^insert into tb_event_type /)
    expect(buildCopySql(data, { replace: false })).not.toContain('delete from')
  })

  it.each([
    ['tb_hd', { acquisition_date: '04/03/2021' }, 'acquisition_date: não é uma data AAAA-MM-DD'],
    ['tb_event', { guest_count: '1.5' }, 'guest_count: não é um inteiro'],
    ['tb_event', { daytime_wedding: 'yes' }, 'daytime_wedding: não é booleano'],
    ['tb_customer', { name: null }, 'name: valor obrigatório ausente'],
    ['tb_event', { hd_id: 'abc' }, 'hd_id: não é um UUID'],
  ])('refuse a %s row with %o, naming the column but not the value', (name, patch, message) => {
    const { data } = sampleData()
    const row = { ...data.find((d) => d.table.name === name)!.rows[0], ...patch }

    expect(() => convertRow(table(name), row, 0)).toThrow(message)
    try {
      convertRow(table(name), row, 0)
    } catch (error) {
      expect((error as Error).message).toMatch(new RegExp(`^${name}, linha 1 \\(id [0-9a-f-]+\\), coluna`))
    }
  })
})
