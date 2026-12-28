import type { Context } from 'hono'
import { ApiError, readJson, validationError } from '../errors'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Id do caminho. O Java responde 400 a um id que não é UUID, mas no corpo padrão do
 * Spring; aqui o 400 sai no formato `{ status, message }` da API.
 */
export function pathId(c: Context): string {
  const id = c.req.param('id') ?? ''
  if (!UUID_PATTERN.test(id)) throw validationError([['id', 'must be a valid UUID']])
  return id.toLowerCase()
}

/** Filtro opcional na query string: ausente ou vazio vira `null`; precisa ser UUID. */
export function queryId(c: Context, name: string): string | null {
  const value = c.req.query(name)
  if (value === undefined || value === '') return null
  if (!UUID_PATTERN.test(value)) throw validationError([[name, 'must be a valid UUID']])
  return value.toLowerCase()
}

/** UUID opcional no corpo: ausente ou `null` vira `null`; outro valor precisa ser UUID. */
export function optionalUuid(body: Record<string, unknown>, field: string): string | null {
  const value = optionalString(body, field)
  if (value === null) return null
  if (!UUID_PATTERN.test(value)) throw malformed()
  return value.toLowerCase()
}

/** Lista opcional de UUIDs: ausente ou `null` vira lista vazia. */
export function uuidList(body: Record<string, unknown>, field: string): string[] {
  const value = body[field]
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw malformed()
  return value.map((item) => {
    if (typeof item !== 'string' || !UUID_PATTERN.test(item)) throw malformed()
    return item.toLowerCase()
  })
}

/** Corpo JSON que precisa ser um objeto; outra coisa é corpo malformado, como no Jackson. */
export async function readObject(c: Context): Promise<Record<string, unknown>> {
  const body = await readJson(c)
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'Malformed JSON request body')
  }
  return body as Record<string, unknown>
}

/** `@NotBlank String name`. Um valor que não é texto também é recusado (o Jackson o converteria). */
export function requiredName(body: Record<string, unknown>): string {
  const name = body.name
  if (isBlank(name)) throw validationError([['name', 'must not be blank']])
  return name as string
}

/** `@NotBlank`: ausente, não texto, vazio ou só espaços. */
export const isBlank = (value: unknown) => typeof value !== 'string' || value.trim() === ''

export const malformed = () => new ApiError(400, 'Malformed JSON request body')

/** Texto opcional: ausente ou `null` vira `null`; outro tipo é corpo malformado. */
export function optionalString(body: Record<string, unknown>, field: string): string | null {
  const value = body[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw malformed()
  return value
}

const INT_MIN = -2147483648
const INT_MAX = 2147483647

/** `Integer` opcional do Java: só inteiros de 32 bits; decimal ou texto é corpo malformado. */
export function optionalInteger(body: Record<string, unknown>, field: string): number | null {
  const value = body[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < INT_MIN || value > INT_MAX) throw malformed()
  return value
}

/** `Long` opcional do Java: inteiro dentro da faixa segura do JavaScript. */
export function optionalLong(body: Record<string, unknown>, field: string): number | null {
  const value = body[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw malformed()
  return value
}

/** `Double` opcional do Java: qualquer número finito. */
export function optionalNumber(body: Record<string, unknown>, field: string): number | null {
  const value = body[field]
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) throw malformed()
  return value
}

/** `LocalDate` opcional: texto `AAAA-MM-DD` de uma data que existe. */
export function optionalDate(body: Record<string, unknown>, field: string): string | null {
  const value = optionalString(body, field)
  if (value === null) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw malformed()
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw malformed()
  return value
}

/** Enum opcional do Java: o texto precisa ser um dos valores, com as mesmas maiúsculas. */
export function optionalEnum<T extends string>(body: Record<string, unknown>, field: string, values: readonly T[]): T | null {
  const value = optionalString(body, field)
  if (value === null) return null
  if (!(values as readonly string[]).includes(value)) throw malformed()
  return value as T
}

/** Campo `Boolean` opcional: ausente ou `null` vira `undefined`; outro tipo é corpo malformado. */
export function optionalBoolean(body: Record<string, unknown>, field: string): boolean | undefined {
  const value = body[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw malformed()
  return value
}

/** Mensagem do NotFoundException do Java. */
export const notFound = (resource: string, id: string) => new ApiError(404, `${resource} not found with id: ${id}`)

const CONFLICT_MESSAGE = 'Operation conflicts with existing data (duplicate value or record referenced by other data).'

/**
 * Executa uma escrita traduzindo violação de nome único ou de chave estrangeira para o
 * 409 do DataIntegrityViolationException do Java.
 */
export async function withConflictCheck<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/UNIQUE constraint failed|FOREIGN KEY constraint failed/.test(message)) {
      throw new ApiError(409, CONFLICT_MESSAGE)
    }
    throw err
  }
}
