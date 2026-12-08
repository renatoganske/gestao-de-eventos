import bcrypt from 'bcryptjs'
import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { ApiError, readJson, validationError } from '../errors'
import { createToken } from './jwt'
import { loginAttemptsFor } from './login-attempts'

/**
 * Hash de uma senha aleatória descartada. Quando o usuário não existe, a senha é
 * conferida contra ele mesmo assim, para a resposta levar o mesmo tempo e não revelar
 * quais usuários existem (o DaoAuthenticationProvider do Spring faz o mesmo).
 */
const DUMMY_HASH = '$2b$10$x.V5IROYlnohRJRS4CccVusWy0aNV.GQ4fudqtcRjMOh1cr4WIWtC'

type LoginRequest = { username: string; password: string }

/** Mesma validação do LoginRequestDto (@NotBlank nos dois campos). */
export function parseLoginRequest(body: unknown): LoginRequest {
  const value = (body ?? {}) as Record<string, unknown>
  const errors: Array<[string, string]> = []
  for (const field of ['username', 'password'] as const) {
    const fieldValue = value[field]
    if (typeof fieldValue !== 'string' || fieldValue.trim() === '') errors.push([field, 'must not be blank'])
  }
  if (errors.length > 0) throw validationError(errors)
  return { username: value.username as string, password: value.password as string }
}

export const authRoutes = new Hono<AppEnv>()

authRoutes.post('/login', async (c) => {
  const { username, password } = parseLoginRequest(await readJson(c))
  const attempts = loginAttemptsFor(c.env.LOGIN_ATTEMPTS, username)

  const [blocked, user] = await Promise.all([
    attempts.isBlocked(),
    c.env.DB.prepare('select username, password_hash from tb_app_user where username = ?')
      .bind(username)
      .first<{ username: string; password_hash: string }>(),
  ])
  if (blocked) throw new ApiError(429, 'Too many failed login attempts. Try again in a few minutes.')

  const passwordMatches = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH)
  if (!user || !passwordMatches) {
    await attempts.onFailure()
    throw new ApiError(401, 'Invalid credentials')
  }

  await attempts.onSuccess()
  return c.json({ token: await createToken(user.username, c.env.JWT_SECRET) })
})
