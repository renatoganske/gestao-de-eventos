import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { authed, call, unique } from './helpers'

const BASE = '/api/professionals'
const MISSING_ID = '00000000-0000-4000-8000-000000000000'

type Named = { id: string; name: string }
type Professional = {
  id: string
  name: string
  type: Named | null
  contact: string | null
  specialtyTags: Named[]
  otherInfo: string | null
  eventCount: number
}

async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await authed('POST', path, body)
  expect(response.status).toBe(201)
  return response.json()
}

const newType = () => post<Named>('/api/professional-types', { name: unique('Tipo') })
const newTag = (name = unique('Tag')) => post<Named>('/api/specialty-tags', { name })
const create = (body: Record<string, unknown>) => post<Professional>(BASE, body)

async function get<T>(path: string): Promise<T> {
  const response = await authed('GET', path)
  expect(response.status).toBe(200)
  return response.json()
}

async function linkToEvents(professionalId: string, count: number) {
  const events = Array.from({ length: count }, () => crypto.randomUUID())
  await env.DB.batch([
    ...events.map((id) => env.DB.prepare('insert into tb_event (id, name) values (?, ?)').bind(id, 'Evento')),
    ...events.map((id) =>
      env.DB.prepare('insert into tb_event_professional (event_id, professional_id) values (?, ?)').bind(id, professionalId),
    ),
  ])
}

describe('professionals', () => {
  it('require a token', async () => {
    for (const path of [BASE, `${BASE}/options`, `${BASE}/search`]) expect((await call(path)).status).toBe(401)
  })

  it('create with type and specialties, sorted by name, and eventCount 0', async () => {
    const type = await newType()
    const zoom = await newTag(`Zoom ${unique('')}`)
    const aereo = await newTag(`Aéreo ${unique('')}`)
    const name = unique('Ana')

    const created = await create({
      name,
      typeId: type.id,
      contact: '(11) 9999',
      specialtyTagIds: [zoom.id, aereo.id],
      otherInfo: 'Tem drone',
    })

    expect(created).toEqual({
      id: expect.any(String),
      name,
      type,
      contact: '(11) 9999',
      specialtyTags: [aereo, zoom],
      otherInfo: 'Tem drone',
      eventCount: 0,
    })
  })

  it('create with only the name', async () => {
    const name = unique('Bruno')

    expect(await create({ name })).toEqual({
      id: expect.any(String),
      name,
      type: null,
      contact: null,
      specialtyTags: [],
      otherInfo: null,
      eventCount: 0,
    })
  })

  it('count a repeated specialty id once', async () => {
    const tag = await newTag()

    expect((await create({ name: unique('C'), specialtyTagIds: [tag.id, tag.id.toUpperCase()] })).specialtyTags).toEqual([tag])
  })

  it('answer 404 for an unknown type', async () => {
    const response = await authed('POST', BASE, { name: unique('D'), typeId: MISSING_ID })

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `ProfessionalType not found with id: ${MISSING_ID}` })
  })

  it('answer 404 for an unknown specialty, without saving anything', async () => {
    const tag = await newTag()
    const name = unique('E')
    const response = await authed('POST', BASE, { name, specialtyTagIds: [tag.id, MISSING_ID] })

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `SpecialtyTag not found with id: ${MISSING_ID}` })
    expect((await get<Professional[]>(BASE)).some((p) => p.name === name)).toBe(false)
  })

  it.each([{}, { name: ' ' }])('answer 400 for a blank name (%j)', async (body) => {
    const response = await authed('POST', BASE, body)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'name: must not be blank' })
  })

  it.each([{ typeId: 'abc' }, { specialtyTagIds: 'x' }, { specialtyTagIds: ['abc'] }, { contact: 5 }])(
    'answer 400 for a value of the wrong type (%j)',
    async (field) => {
      const response = await authed('POST', BASE, { name: unique('F'), ...field })

      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ status: 400, message: 'Malformed JSON request body' })
    },
  )

  it('get by id with the event count', async () => {
    const created = await create({ name: unique('G') })
    await linkToEvents(created.id, 2)

    expect(await get(`${BASE}/${created.id}`)).toEqual({ ...created, eventCount: 2 })
  })

  it('answer 404 for an unknown id', async () => {
    const response = await authed('GET', `${BASE}/${MISSING_ID}`)

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `Professional not found with id: ${MISSING_ID}` })
  })

  it('list with type, specialties and counts, ordered ignoring accents', async () => {
    const tag = unique('')
    const type = await newType()
    const specialty = await newTag()
    const zeca = await create({ name: `zeca${tag}`, typeId: type.id, specialtyTagIds: [specialty.id] })
    await create({ name: `Álvaro${tag}` })
    await create({ name: `alberto${tag}` })
    await linkToEvents(zeca.id, 1)

    const ours = (await get<Professional[]>(BASE)).filter((p) => p.name.endsWith(tag))

    expect(ours.map((p) => p.name)).toEqual([`alberto${tag}`, `Álvaro${tag}`, `zeca${tag}`])
    expect(ours[2]).toEqual({ ...zeca, eventCount: 1 })
  })

  it('list options as id and name, ordered ignoring accents', async () => {
    const tag = unique('')
    const beta = await create({ name: `beta${tag}`, contact: 'x' })
    const alvaro = await create({ name: `Álvaro${tag}` })

    const ours = (await get<Named[]>(`${BASE}/options`)).filter((p) => p.name.endsWith(tag))

    expect(ours).toEqual([
      { id: alvaro.id, name: alvaro.name },
      { id: beta.id, name: beta.name },
    ])
  })

  it('replace every field and the specialties on update', async () => {
    const [oldType, newTypeValue] = [await newType(), await newType()]
    const [keep, drop, add] = [await newTag(), await newTag(), await newTag()]
    const created = await create({ name: unique('H'), typeId: oldType.id, contact: 'old', specialtyTagIds: [keep.id, drop.id] })
    await linkToEvents(created.id, 1)
    const name = unique('H novo')

    const response = await authed('PUT', `${BASE}/${created.id}`, {
      name,
      typeId: newTypeValue.id,
      specialtyTagIds: [keep.id, add.id],
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: created.id,
      name,
      type: newTypeValue,
      contact: null,
      specialtyTags: [keep, add].sort((a, b) => (a.name < b.name ? -1 : 1)),
      otherInfo: null,
      eventCount: 1,
    })
  })

  it('remove every specialty and the type when the update omits them', async () => {
    const created = await create({ name: unique('I'), typeId: (await newType()).id, specialtyTagIds: [(await newTag()).id] })

    const response = await authed('PUT', `${BASE}/${created.id}`, { name: created.name, specialtyTagIds: [] })

    expect(await response.json()).toMatchObject({ type: null, specialtyTags: [] })
  })

  it('answer 404 when updating an unknown id', async () => {
    const response = await authed('PUT', `${BASE}/${MISSING_ID}`, { name: unique('J') })

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `Professional not found with id: ${MISSING_ID}` })
  })

  it('keep the current specialties when the update points to an unknown one', async () => {
    const tag = await newTag()
    const created = await create({ name: unique('K'), specialtyTagIds: [tag.id] })

    const response = await authed('PUT', `${BASE}/${created.id}`, { name: created.name, specialtyTagIds: [MISSING_ID] })

    expect(response.status).toBe(404)
    expect((await get<Professional>(`${BASE}/${created.id}`)).specialtyTags).toEqual([tag])
  })

  it('delete the professional and their specialty links with 204', async () => {
    const tag = await newTag()
    const created = await create({ name: unique('L'), specialtyTagIds: [tag.id] })

    expect((await authed('DELETE', `${BASE}/${created.id}`)).status).toBe(204)
    expect((await authed('GET', `${BASE}/${created.id}`)).status).toBe(404)
    const links = await env.DB.prepare('select count(*) as n from tb_professional_specialty where professional_id = ?')
      .bind(created.id)
      .first<{ n: number }>()
    expect(links!.n).toBe(0)
    // A especialidade ficou livre e já pode ser excluída.
    expect((await authed('DELETE', `/api/specialty-tags/${tag.id}`)).status).toBe(204)
  })

  it('answer 404 when deleting an unknown id', async () => {
    expect((await authed('DELETE', `${BASE}/${MISSING_ID}`)).status).toBe(404)
  })

  it('answer 409 when deleting a professional linked to an event, keeping the specialties', async () => {
    const tag = await newTag()
    const created = await create({ name: unique('M'), specialtyTagIds: [tag.id] })
    await linkToEvents(created.id, 1)

    const response = await authed('DELETE', `${BASE}/${created.id}`)

    expect(response.status).toBe(409)
    expect((await get<Professional>(`${BASE}/${created.id}`)).specialtyTags).toEqual([tag])
  })
})

describe('professional search', () => {
  async function scenario() {
    const tag = unique('')
    const [photo, video] = [await newType(), await newType()]
    const [drone, studio] = [await newTag(), await newTag()]
    const a = await create({ name: `a${tag}`, typeId: photo.id, specialtyTagIds: [drone.id] })
    const b = await create({ name: `b${tag}`, typeId: photo.id, specialtyTagIds: [studio.id] })
    const c = await create({ name: `c${tag}`, typeId: video.id, specialtyTagIds: [drone.id, studio.id] })
    const d = await create({ name: `d${tag}` })
    const search = async (query: string) =>
      (await get<Professional[]>(`${BASE}/search${query}`)).filter((p) => p.name.endsWith(tag)).map((p) => p.name[0])
    return { photo, video, drone, studio, a, b, c, d, search }
  }

  it('return everyone without filters', async () => {
    const { search } = await scenario()

    expect(await search('')).toEqual(['a', 'b', 'c', 'd'])
  })

  it('filter by type', async () => {
    const { search, photo } = await scenario()

    expect(await search(`?typeId=${photo.id}`)).toEqual(['a', 'b'])
  })

  it('filter by specialty, returning every specialty of the match', async () => {
    const { search, drone, c } = await scenario()

    expect(await search(`?specialtyTagId=${drone.id}`)).toEqual(['a', 'c'])
    const found = (await get<Professional[]>(`${BASE}/search?specialtyTagId=${drone.id}`)).find((p) => p.id === c.id)
    expect(found!.specialtyTags).toHaveLength(2)
  })

  it('combine both filters', async () => {
    const { search, video, drone, photo, studio } = await scenario()

    expect(await search(`?typeId=${video.id}&specialtyTagId=${drone.id}`)).toEqual(['c'])
    expect(await search(`?typeId=${photo.id}&specialtyTagId=${studio.id}`)).toEqual(['b'])
  })

  it('return an empty list for an unknown id', async () => {
    expect(await get(`${BASE}/search?typeId=${MISSING_ID}`)).toEqual([])
  })

  it('answer 400 for a filter that is not a UUID', async () => {
    const response = await authed('GET', `${BASE}/search?specialtyTagId=abc`)

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'specialtyTagId: must be a valid UUID' })
  })
})
