import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { authed, call, unique } from './helpers'

const MISSING_ID = '00000000-0000-4000-8000-000000000000'

type Named = { id: string; name: string }

/** Grava `count` profissionais usando o registro, do jeito que cada recurso é usado. */
type UseIt = (id: string, count: number) => Promise<void>

const useAsProfessionalType: UseIt = async (id, count) => {
  const insert = env.DB.prepare('insert into tb_professional (id, name, professional_type_id) values (?, ?, ?)')
  await env.DB.batch(Array.from({ length: count }, (_, i) => insert.bind(crypto.randomUUID(), `Pro ${i}`, id)))
}

const useAsSpecialtyTag: UseIt = async (id, count) => {
  const professionalIds = Array.from({ length: count }, () => crypto.randomUUID())
  await env.DB.batch([
    ...professionalIds.map((pid) => env.DB.prepare('insert into tb_professional (id, name) values (?, ?)').bind(pid, 'Pro')),
    ...professionalIds.map((pid) =>
      env.DB.prepare('insert into tb_professional_specialty (professional_id, specialty_tag_id) values (?, ?)').bind(pid, id),
    ),
  ])
}

describe.each([
  {
    base: '/api/professional-types',
    resource: 'ProfessionalType',
    useIt: useAsProfessionalType,
    inUse: 'Professional type is in use by 2 professional(s) and cannot be deleted.',
  },
  {
    base: '/api/specialty-tags',
    resource: 'SpecialtyTag',
    useIt: useAsSpecialtyTag,
    inUse: 'Specialty tag is in use by 2 professional(s) and cannot be deleted.',
  },
])('$base', ({ base, resource, useIt, inUse }) => {
  async function create(name: string): Promise<Named> {
    const response = await authed('POST', base, { name })
    expect(response.status).toBe(201)
    return response.json()
  }

  it('require a token', async () => {
    expect((await call(base)).status).toBe(401)
  })

  it('create and return the record with 201', async () => {
    const name = unique('Fotógrafo')

    expect(await create(name)).toEqual({ id: expect.any(String), name })
  })

  it('list records ordered by name', async () => {
    const tag = unique('')
    for (const name of [`c${tag}`, `a${tag}`, `b${tag}`]) await create(name)

    const list: Named[] = await (await authed('GET', base)).json()

    expect(list.filter((item) => item.name.endsWith(tag)).map((item) => item.name)).toEqual([`a${tag}`, `b${tag}`, `c${tag}`])
  })

  it('get a record by id', async () => {
    const created = await create(unique('Drone'))

    expect(await (await authed('GET', `${base}/${created.id}`)).json()).toEqual(created)
  })

  it('answer 404 for an unknown id', async () => {
    const response = await authed('GET', `${base}/${MISSING_ID}`)

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: `${resource} not found with id: ${MISSING_ID}` })
  })

  it('answer 400 for a blank name', async () => {
    const response = await authed('POST', base, { name: ' ' })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'name: must not be blank' })
  })

  it('answer 409 for a duplicate name', async () => {
    const name = unique('Dup')
    await create(name)

    expect((await authed('POST', base, { name })).status).toBe(409)
  })

  it('update the name', async () => {
    const created = await create(unique('Old'))
    const name = unique('New')
    const response = await authed('PUT', `${base}/${created.id}`, { name })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: created.id, name })
  })

  it('answer 404 when updating an unknown id', async () => {
    expect((await authed('PUT', `${base}/${MISSING_ID}`, { name: unique('X') })).status).toBe(404)
  })

  it('answer 400 when updating with a blank name', async () => {
    const created = await create(unique('Keep'))

    expect((await authed('PUT', `${base}/${created.id}`, { name: '' })).status).toBe(400)
  })

  it('delete an unused record with 204', async () => {
    const created = await create(unique('Temp'))

    expect((await authed('DELETE', `${base}/${created.id}`)).status).toBe(204)
    expect((await authed('GET', `${base}/${created.id}`)).status).toBe(404)
  })

  it('answer 404 when deleting an unknown id', async () => {
    expect((await authed('DELETE', `${base}/${MISSING_ID}`)).status).toBe(404)
  })

  it('answer 409 when deleting a record in use', async () => {
    const created = await create(unique('Used'))
    await useIt(created.id, 2)

    const response = await authed('DELETE', `${base}/${created.id}`)

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ status: 409, message: inUse })
  })
})
