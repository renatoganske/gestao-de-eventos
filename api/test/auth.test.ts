import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { decode } from 'hono/jwt'
import { describe, expect, it } from 'vitest'
import { TOKEN_TTL_SECONDS } from '../src/auth/jwt'
import { LOCKOUT_MS, MAX_ATTEMPTS, loginAttemptsFor } from '../src/auth/login-attempts'
import { call, createUser, login } from './helpers'

const PASSWORD = 'correct-horse'

async function failLogin(username: string, times: number) {
  for (let i = 0; i < times; i++) {
    expect((await login(username, 'wrong')).status).toBe(401)
  }
}

describe('POST /api/auth/login', () => {
  it('returns a 24-hour token for the user when the credentials are right', async () => {
    const username = await createUser(PASSWORD)

    const response = await login(username, PASSWORD)

    expect(response.status).toBe(200)
    const { token } = await response.json<{ token: string }>()
    const { payload } = decode(token)
    expect(payload.sub).toBe(username)
    expect(Number(payload.exp) - Number(payload.iat)).toBe(TOKEN_TTL_SECONDS)
  })

  it('answers 401 with the Java message when the password is wrong', async () => {
    const username = await createUser(PASSWORD)

    const response = await login(username, 'wrong')

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ status: 401, message: 'Invalid credentials' })
  })

  it('answers the same 401 for a user that does not exist', async () => {
    const response = await login('nobody-here', PASSWORD)

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ status: 401, message: 'Invalid credentials' })
  })

  it('treats the username as case-sensitive, like the Java lookup', async () => {
    const username = await createUser(PASSWORD)

    expect((await login(username.toUpperCase(), PASSWORD)).status).toBe(401)
  })

  it('answers 400 listing every blank field', async () => {
    const response = await call('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '  ' }),
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      status: 400,
      message: 'username: must not be blank; password: must not be blank',
    })
  })

  it('answers 400 for a malformed body', async () => {
    const response = await call('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ status: 400, message: 'Malformed JSON request body' })
  })
})

describe('login lockout', () => {
  it('blocks the user after 5 failures, even with the right password', async () => {
    const username = await createUser(PASSWORD)
    await failLogin(username, MAX_ATTEMPTS)

    const response = await login(username, PASSWORD)

    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({
      status: 429,
      message: 'Too many failed login attempts. Try again in a few minutes.',
    })
  })

  it('counts failures across letter case, so changing the case does not bypass the lock', async () => {
    const username = await createUser(PASSWORD)
    await failLogin(username.toUpperCase(), MAX_ATTEMPTS)

    expect((await login(username, PASSWORD)).status).toBe(429)
  })

  it('does not block before the fifth failure', async () => {
    const username = await createUser(PASSWORD)
    await failLogin(username, MAX_ATTEMPTS - 1)

    expect((await login(username, PASSWORD)).status).toBe(200)
  })

  it('resets the count after a successful login', async () => {
    const username = await createUser(PASSWORD)
    await failLogin(username, MAX_ATTEMPTS - 1)
    expect((await login(username, PASSWORD)).status).toBe(200)
    await failLogin(username, MAX_ATTEMPTS - 1)

    expect((await login(username, PASSWORD)).status).toBe(200)
  })

  it('unblocks when the alarm at the end of the window fires', async () => {
    const username = await createUser(PASSWORD)
    await failLogin(username, MAX_ATTEMPTS)

    expect(await runDurableObjectAlarm(loginAttemptsFor(env.LOGIN_ATTEMPTS, username))).toBe(true)

    expect((await login(username, PASSWORD)).status).toBe(200)
  })

  it('unblocks once the window has passed, even if the alarm has not fired yet', async () => {
    const username = await createUser(PASSWORD)
    await failLogin(username, MAX_ATTEMPTS)

    await runInDurableObject(loginAttemptsFor(env.LOGIN_ATTEMPTS, username), async (_instance, state) => {
      const attempt = await state.storage.get<{ count: number; windowStart: number }>('attempt')
      await state.storage.put('attempt', { ...attempt, windowStart: Date.now() - LOCKOUT_MS - 1 })
    })

    expect((await login(username, PASSWORD)).status).toBe(200)
  })
})
