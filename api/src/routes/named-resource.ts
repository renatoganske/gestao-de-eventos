import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { ApiError } from '../errors'
import { notFound, pathId, readObject, requiredName, withConflictCheck } from './common'

type NamedRow = { id: string; name: string }

type NamedResourceConfig = {
  /** Tabela com só `id` e `name`. */
  table: string
  /** Nome do recurso na mensagem de 404 do Java (ex.: "ProfessionalType"). */
  resource: string
  /** Conta quem usa o registro; maior que zero impede a exclusão. */
  usageQuery: string
  /** Mensagem de 409 do Java para registro em uso. */
  inUseMessage: (count: number) => string
}

/**
 * CRUD dos cadastros que só têm nome (tipos de profissional e especialidades), com as
 * mesmas respostas dos controllers Java. A lista sai ordenada por nome; o Java não
 * definia ordem e o frontend ordena na tabela.
 */
export function namedResourceRoutes(config: NamedResourceConfig) {
  const { table, resource } = config
  const routes = new Hono<AppEnv>()

  routes.get('/', async (c) => {
    const { results } = await c.env.DB.prepare(`select id, name from ${table} order by name, id`).all<NamedRow>()
    return c.json(results)
  })

  routes.get('/:id', async (c) => {
    const id = pathId(c)
    const row = await c.env.DB.prepare(`select id, name from ${table} where id = ?`).bind(id).first<NamedRow>()
    if (!row) throw notFound(resource, id)
    return c.json(row)
  })

  routes.post('/', async (c) => {
    const name = requiredName(await readObject(c))
    const row = await withConflictCheck(() =>
      c.env.DB.prepare(`insert into ${table} (id, name) values (?, ?) returning id, name`)
        .bind(crypto.randomUUID(), name)
        .first<NamedRow>(),
    )
    return c.json(row!, 201)
  })

  routes.put('/:id', async (c) => {
    const id = pathId(c)
    const name = requiredName(await readObject(c))
    const row = await withConflictCheck(() =>
      c.env.DB.prepare(`update ${table} set name = ? where id = ? returning id, name`).bind(name, id).first<NamedRow>(),
    )
    if (!row) throw notFound(resource, id)
    return c.json(row)
  })

  routes.delete('/:id', async (c) => {
    const id = pathId(c)
    const [found, usage] = await c.env.DB.batch<{ n: number }>([
      c.env.DB.prepare(`select count(*) as n from ${table} where id = ?`).bind(id),
      c.env.DB.prepare(config.usageQuery).bind(id),
    ])
    if (found.results[0].n === 0) throw notFound(resource, id)
    const usageCount = usage.results[0].n
    if (usageCount > 0) throw new ApiError(409, config.inUseMessage(usageCount))
    await withConflictCheck(() => c.env.DB.prepare(`delete from ${table} where id = ?`).bind(id).run())
    return c.body(null, 204)
  })

  return routes
}

export const professionalTypeRoutes = namedResourceRoutes({
  table: 'tb_professional_type',
  resource: 'ProfessionalType',
  usageQuery: 'select count(*) as n from tb_professional where professional_type_id = ?',
  inUseMessage: (n) => `Professional type is in use by ${n} professional(s) and cannot be deleted.`,
})

export const specialtyTagRoutes = namedResourceRoutes({
  table: 'tb_specialty_tag',
  resource: 'SpecialtyTag',
  usageQuery: 'select count(*) as n from tb_professional_specialty where specialty_tag_id = ?',
  inUseMessage: (n) => `Specialty tag is in use by ${n} professional(s) and cannot be deleted.`,
})
