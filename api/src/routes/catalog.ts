import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { validationError } from '../errors'
import { toSearchKey, toSortKey } from '../text'
import { isBlank, notFound, pathId, readObject, withConflictCheck } from './common'

type Row = Record<string, unknown>
type Body = Record<string, unknown>

/** Um campo do DTO: nome no JSON, coluna no banco e leitura do valor do corpo. */
export type CatalogField = {
  json: string
  column: string
  /** Lê o valor do corpo; tipo errado lança o 400 de corpo malformado. */
  parse: (body: Body, field: string) => unknown
}

export type CatalogConfig = {
  /** Tabela com `id`, `name`, `name_norm`, `name_sort` e os campos abaixo. */
  table: string
  /** Nome do recurso na mensagem de 404 do Java (ex.: "EventVenue"). */
  resource: string
  /** Campos além de `id` e `name`, na ordem do DTO do Java. */
  fields: CatalogField[]
  /** Subconsulta que conta os eventos do registro `t` (vira `eventCount`). */
  eventCountSql: string
  /** Validações além do nome (Bean Validation do DTO), no formato `[campo, mensagem]`. */
  validate?: (values: Record<string, unknown>) => Array<[string, string]>
  /** Rotas fixas (ex.: `/near-capacity`) registradas antes de `/:id`. */
  extraRoutes?: (routes: Hono<AppEnv>, select: string, toDto: (row: Row) => Row) => void
}

/**
 * CRUD dos cadastros com nome e contagem de eventos (clientes, locais e HDs), com as
 * mesmas respostas dos controllers Java:
 * - `eventCount` em toda resposta, contado no próprio banco;
 * - editar substitui todos os campos (`null` apaga);
 * - excluir registro ligado a evento cai na chave estrangeira e responde 409, como o
 *   DataIntegrityViolationException do Java;
 * - listas e `/options` ordenadas pelo nome sem acento (`name_sort`).
 */
export function catalogRoutes(config: CatalogConfig) {
  const { table, resource, fields } = config
  const columns = ['id', 'name', ...fields.map((field) => field.column)]
  const select = `select ${columns.map((column) => `t.${column}`).join(', ')}, (${config.eventCountSql}) as event_count from ${table} t`

  const toDto = (row: Row): Row => ({
    id: row.id,
    name: row.name,
    ...Object.fromEntries(fields.map((field) => [field.json, row[field.column]])),
    eventCount: row.event_count,
  })

  /** Lê o corpo como o Jackson (tipos primeiro) e depois valida como o Bean Validation. */
  function parseBody(body: Body) {
    const values = Object.fromEntries(fields.map((field) => [field.json, field.parse(body, field.json)]))
    const errors: Array<[string, string]> = []
    if (isBlank(body.name)) errors.push(['name', 'must not be blank'])
    errors.push(...(config.validate?.(values) ?? []))
    if (errors.length > 0) throw validationError(errors)
    const name = body.name as string
    return [name, toSearchKey(name), toSortKey(name), ...fields.map((field) => values[field.json])]
  }

  const routes = new Hono<AppEnv>()

  routes.get('/', async (c) => {
    const { results } = await c.env.DB.prepare(`${select} order by t.name_sort, t.id`).all<Row>()
    return c.json(results.map(toDto))
  })

  routes.get('/options', async (c) => {
    const { results } = await c.env.DB.prepare(`select id, name from ${table} order by name_sort, id`).all()
    return c.json(results)
  })

  config.extraRoutes?.(routes, select, toDto)

  routes.get('/:id', async (c) => {
    const id = pathId(c)
    const row = await c.env.DB.prepare(`${select} where t.id = ?`).bind(id).first<Row>()
    if (!row) throw notFound(resource, id)
    return c.json(toDto(row))
  })

  routes.post('/', async (c) => {
    const values = parseBody(await readObject(c))
    const id = crypto.randomUUID()
    const insertColumns = ['id', 'name', 'name_norm', 'name_sort', ...fields.map((field) => field.column)]
    await c.env.DB.prepare(`insert into ${table} (${insertColumns.join(', ')}) values (${insertColumns.map(() => '?').join(', ')})`)
      .bind(id, ...values)
      .run()
    // Recém-criado não tem eventos, como no Java (toResponseDto(0)).
    const [name, , , ...rest] = values
    return c.json(toDto({ id, name, ...Object.fromEntries(fields.map((field, i) => [field.column, rest[i]])), event_count: 0 }), 201)
  })

  routes.put('/:id', async (c) => {
    const id = pathId(c)
    const values = parseBody(await readObject(c))
    const setColumns = ['name', 'name_norm', 'name_sort', ...fields.map((field) => field.column)]
    // Um lote só: grava e relê com a contagem de eventos.
    const [, read] = await withConflictCheck(() =>
      c.env.DB.batch<Row>([
        c.env.DB.prepare(`update ${table} set ${setColumns.map((column) => `${column} = ?`).join(', ')} where id = ?`).bind(...values, id),
        c.env.DB.prepare(`${select} where t.id = ?`).bind(id),
      ]),
    )
    const row = read.results[0]
    if (!row) throw notFound(resource, id)
    return c.json(toDto(row))
  })

  routes.delete('/:id', async (c) => {
    const id = pathId(c)
    const result = await withConflictCheck(() => c.env.DB.prepare(`delete from ${table} where id = ?`).bind(id).run())
    if (result.meta.changes === 0) throw notFound(resource, id)
    return c.body(null, 204)
  })

  return routes
}
