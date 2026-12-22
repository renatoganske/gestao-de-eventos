import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { validationError } from '../errors'
import { toSortKey } from '../text'
import {
  isBlank,
  notFound,
  optionalString,
  optionalUuid,
  pathId,
  queryId,
  readObject,
  uuidList,
  withConflictCheck,
} from './common'

type ProfessionalRow = {
  id: string
  name: string
  type_id: string | null
  type_name: string | null
  contact: string | null
  other_info: string | null
  event_count: number
}
type TagRow = { professional_id: string; id: string; name: string }
type Named = { id: string; name: string }

/** Ordem sem acento (como `name_sort`), feita aqui porque `tb_professional` não tem a coluna. */
const byName = <T extends Named>(a: T, b: T) => {
  const left = toSortKey(a.name)
  const right = toSortKey(b.name)
  return left < right ? -1 : left > right ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

const SELECT_PROFESSIONALS = `
  select p.id, p.name, p.contact, p.other_info, pt.id as type_id, pt.name as type_name,
         (select count(*) from tb_event_professional ep where ep.professional_id = p.id) as event_count
  from tb_professional p
  left join tb_professional_type pt on pt.id = p.professional_type_id`

const SELECT_TAGS = `
  select ps.professional_id, st.id, st.name
  from tb_professional_specialty ps
  join tb_specialty_tag st on st.id = ps.specialty_tag_id
  join tb_professional p on p.id = ps.professional_id`

/**
 * Lê profissionais com tipo, especialidades e contagem de eventos num lote só, no
 * formato do ProfessionalDto do Java. `where` vale para as duas consultas (alias `p`).
 */
function loadStatements(db: D1Database, where: string, binds: unknown[]) {
  return [db.prepare(`${SELECT_PROFESSIONALS} ${where}`).bind(...binds), db.prepare(`${SELECT_TAGS} ${where}`).bind(...binds)]
}

function toDtos(professionals: ProfessionalRow[], tags: TagRow[]) {
  const tagsByProfessional = new Map<string, Named[]>()
  for (const tag of tags) {
    const list = tagsByProfessional.get(tag.professional_id) ?? []
    list.push({ id: tag.id, name: tag.name })
    tagsByProfessional.set(tag.professional_id, list)
  }
  return professionals
    .map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type_id === null ? null : { id: row.type_id, name: row.type_name },
      contact: row.contact,
      specialtyTags: (tagsByProfessional.get(row.id) ?? []).sort(byName),
      otherInfo: row.other_info,
      eventCount: row.event_count,
    }))
    .sort(byName)
}

async function load(db: D1Database, where: string, binds: unknown[]) {
  const [professionals, tags] = await db.batch<unknown>(loadStatements(db, where, binds))
  return toDtos(professionals.results as ProfessionalRow[], tags.results as TagRow[])
}

/** CreateProfessionalDto: tipos primeiro (como o Jackson), depois o @NotBlank do nome. */
function parseBody(body: Record<string, unknown>) {
  const values = {
    typeId: optionalUuid(body, 'typeId'),
    contact: optionalString(body, 'contact'),
    // Set no Java: o mesmo id repetido conta uma vez.
    specialtyTagIds: [...new Set(uuidList(body, 'specialtyTagIds'))],
    otherInfo: optionalString(body, 'otherInfo'),
  }
  if (isBlank(body.name)) throw validationError([['name', 'must not be blank']])
  return { name: body.name as string, ...values }
}

type ProfessionalInput = ReturnType<typeof parseBody>

/**
 * Confere, num lote só e na ordem do Java, o que precisa existir antes de gravar: o
 * próprio profissional (na edição), o tipo e cada especialidade.
 */
async function checkReferences(db: D1Database, input: ProfessionalInput, professionalId?: string) {
  const statements = [
    db.prepare('select count(*) as n from tb_professional where id = ?').bind(professionalId ?? ''),
    db.prepare('select count(*) as n from tb_professional_type where id = ?').bind(input.typeId ?? ''),
    db.prepare(`select id from tb_specialty_tag where id in (${input.specialtyTagIds.map(() => '?').join(', ') || "''"})`).bind(
      ...input.specialtyTagIds,
    ),
  ]
  const [professional, type, tags] = await db.batch<{ n: number; id: string }>(statements)
  if (professionalId !== undefined && professional.results[0].n === 0) throw notFound('Professional', professionalId)
  if (input.typeId !== null && type.results[0].n === 0) throw notFound('ProfessionalType', input.typeId)
  const found = new Set(tags.results.map((row) => row.id))
  const missing = input.specialtyTagIds.find((id) => !found.has(id))
  if (missing) throw notFound('SpecialtyTag', missing)
}

function tagInserts(db: D1Database, professionalId: string, tagIds: string[]) {
  return tagIds.map((tagId) =>
    db.prepare('insert into tb_professional_specialty (professional_id, specialty_tag_id) values (?, ?)').bind(professionalId, tagId),
  )
}

export const professionalRoutes = new Hono<AppEnv>()

professionalRoutes.get('/', async (c) => c.json(await load(c.env.DB, '', [])))

professionalRoutes.get('/options', async (c) => {
  const { results } = await c.env.DB.prepare('select id, name from tb_professional').all<Named>()
  return c.json(results.sort(byName))
})

professionalRoutes.get('/search', async (c) => {
  const typeId = queryId(c, 'typeId')
  const specialtyTagId = queryId(c, 'specialtyTagId')
  const where = `where (?1 is null or p.professional_type_id = ?1)
    and (?2 is null or exists (select 1 from tb_professional_specialty x where x.professional_id = p.id and x.specialty_tag_id = ?2))`
  return c.json(await load(c.env.DB, where, [typeId, specialtyTagId]))
})

professionalRoutes.get('/:id', async (c) => {
  const id = pathId(c)
  const [professional] = await load(c.env.DB, 'where p.id = ?', [id])
  if (!professional) throw notFound('Professional', id)
  return c.json(professional)
})

professionalRoutes.post('/', async (c) => {
  const input = parseBody(await readObject(c))
  await checkReferences(c.env.DB, input)
  const id = crypto.randomUUID()
  const db = c.env.DB
  // Um lote: grava o profissional, as especialidades e relê tudo.
  const results = await withConflictCheck(() =>
    db.batch<unknown>([
      db
        .prepare('insert into tb_professional (id, name, professional_type_id, contact, other_info) values (?, ?, ?, ?, ?)')
        .bind(id, input.name, input.typeId, input.contact, input.otherInfo),
      ...tagInserts(db, id, input.specialtyTagIds),
      ...loadStatements(db, 'where p.id = ?', [id]),
    ]),
  )
  const [professionals, tags] = results.slice(-2)
  return c.json(toDtos(professionals.results as ProfessionalRow[], tags.results as TagRow[])[0], 201)
})

professionalRoutes.put('/:id', async (c) => {
  const id = pathId(c)
  const input = parseBody(await readObject(c))
  await checkReferences(c.env.DB, input, id)
  const db = c.env.DB
  // Um lote: substitui os campos e as especialidades e relê tudo.
  const results = await withConflictCheck(() =>
    db.batch<unknown>([
      db
        .prepare('update tb_professional set name = ?, professional_type_id = ?, contact = ?, other_info = ? where id = ?')
        .bind(input.name, input.typeId, input.contact, input.otherInfo, id),
      db.prepare('delete from tb_professional_specialty where professional_id = ?').bind(id),
      ...tagInserts(db, id, input.specialtyTagIds),
      ...loadStatements(db, 'where p.id = ?', [id]),
    ]),
  )
  const [professionals, tags] = results.slice(-2)
  const [professional] = toDtos(professionals.results as ProfessionalRow[], tags.results as TagRow[])
  if (!professional) throw notFound('Professional', id)
  return c.json(professional)
})

professionalRoutes.delete('/:id', async (c) => {
  const id = pathId(c)
  const db = c.env.DB
  // O JPA apagava as especialidades sozinho; aqui vão no mesmo lote. Se o profissional
  // estiver num evento, a chave estrangeira desfaz o lote inteiro e responde 409.
  const [, deleted] = await withConflictCheck(() =>
    db.batch([
      db.prepare('delete from tb_professional_specialty where professional_id = ?').bind(id),
      db.prepare('delete from tb_professional where id = ?').bind(id),
    ]),
  )
  if (deleted.meta.changes === 0) throw notFound('Professional', id)
  return c.body(null, 204)
})
