import { createMiddleware } from 'hono/factory'
import { sign, verify } from 'hono/jwt'
import type { AppEnv } from '../env'
import { ApiError } from '../errors'

/** Validade do token: 24 horas, como `app.security.jwt.expiration-ms` no Java. */
export const TOKEN_TTL_SECONDS = 24 * 60 * 60

const ALGORITHM = 'HS256'

export async function createToken(username: string, secret: string, now = Date.now()): Promise<string> {
  const issuedAt = Math.floor(now / 1000)
  return sign({ sub: username, iat: issuedAt, exp: issuedAt + TOKEN_TTL_SECONDS }, secret, ALGORITHM)
}

/**
 * Exige `Authorization: Bearer <token>` válido. Sem token, ou com token inválido ou
 * vencido, responde 401 com a mesma mensagem do Spring Security.
 */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header('Authorization')
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined
  if (!token) throw authenticationRequired()

  let subject: unknown
  try {
    subject = (await verify(token, c.env.JWT_SECRET, ALGORITHM)).sub
  } catch {
    throw authenticationRequired()
  }
  if (typeof subject !== 'string' || subject === '') throw authenticationRequired()

  c.set('username', subject)
  await next()
})

const authenticationRequired = () => new ApiError(401, 'Authentication required')
