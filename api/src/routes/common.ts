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
  if (typeof name !== 'string' || name.trim() === '') throw validationError([['name', 'must not be blank']])
  return name
}

/** Campo `Boolean` opcional: ausente ou `null` vira `undefined`; outro tipo é corpo malformado. */
export function optionalBoolean(body: Record<string, unknown>, field: string): boolean | undefined {
  const value = body[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw new ApiError(400, 'Malformed JSON request body')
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
