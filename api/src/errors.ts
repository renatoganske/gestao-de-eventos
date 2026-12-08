import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

/** Corpo de erro da API, igual ao ApiErrorDto do backend Java: `{ status, message }`. */
export type ApiErrorBody = { status: number; message: string }

/** Erro de domínio com status HTTP; o handler global transforma em ApiErrorBody. */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
  ) {
    super(message)
  }
}

export const errorBody = (status: number, message: string): ApiErrorBody => ({ status, message })

export function handleError(err: Error, c: Context): Response {
  if (err instanceof ApiError) {
    return c.json(errorBody(err.status, err.message), err.status)
  }
  console.error('Erro inesperado', err)
  return c.json(errorBody(500, 'Internal server error'), 500)
}

export function handleNotFound(c: Context): Response {
  return c.json(errorBody(404, 'Not found'), 404)
}

/**
 * Lê o corpo JSON da requisição. Corpo ausente ou malformado responde 400, como o
 * HttpMessageNotReadableException do Spring.
 */
export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    throw new ApiError(400, 'Malformed JSON request body')
  }
}

/**
 * Falha de validação no formato do Java (`campo: mensagem`, separados por "; "),
 * que o frontend mostra ao usuário.
 */
export function validationError(fieldErrors: Array<[field: string, message: string]>): ApiError {
  return new ApiError(400, fieldErrors.map(([field, message]) => `${field}: ${message}`).join('; '))
}
