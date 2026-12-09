import { env } from 'cloudflare:workers'
import { sign } from 'hono/jwt'
import { describe, expect, it } from 'vitest'
import { createToken } from '../src/auth/jwt'
import { call } from './helpers'

const AUTH_REQUIRED = { status: 401, message: 'Authentication required' }
const withToken = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } })

describe('protected routes', () => {
  it('answer 401 without a token', async () => {
    const response = await call('/api/customers')

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual(AUTH_REQUIRED)
  })

  it('answer 401 when the header is not a Bearer token', async () => {
    const response = await call('/api/customers', { headers: { Authorization: 'Basic YWRtaW46YWRtaW4=' } })

    expect(response.status).toBe(401)
  })

  it('answer 401 for a token that is not a JWT', async () => {
    const response = await call('/api/customers', withToken('not-a-jwt'))

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual(AUTH_REQUIRED)
  })

  it('answer 401 for a token signed with another secret', async () => {
    const token = await createToken('admin', 'another-secret-0123456789-abcdefghij')

    expect((await call('/api/customers', withToken(token))).status).toBe(401)
  })

  it('answer 401 for an expired token', async () => {
    const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000
    const token = await createToken('admin', env.JWT_SECRET, twoDaysAgo)

    expect((await call('/api/customers', withToken(token))).status).toBe(401)
  })

  it('answer 401 for a token without a subject', async () => {
    const token = await sign({ exp: Math.floor(Date.now() / 1000) + 60 }, env.JWT_SECRET, 'HS256')

    expect((await call('/api/customers', withToken(token))).status).toBe(401)
  })

  it('let a valid token through', async () => {
    const token = await createToken('admin', env.JWT_SECRET)

    expect((await call('/api/customers', withToken(token))).status).toBe(200)
  })

  it('answer 404 with the API body for an unknown route, after the token check', async () => {
    const token = await createToken('admin', env.JWT_SECRET)

    const response = await call('/api/does-not-exist', withToken(token))

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: 'Not found' })
  })

  it('keep GET on the login path protected (only POST is open)', async () => {
    expect((await call('/api/auth/login')).status).toBe(401)
  })
})

describe('/api/health', () => {
  it('answers UP without a token', async () => {
    const response = await call('/api/health')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'UP' })
  })

  it('answers HEAD without a token and without a body', async () => {
    const response = await call('/api/health', { method: 'HEAD' })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
  })

  it('answers 503 DOWN when the database fails', async () => {
    const brokenDb = {
      prepare: () => ({ first: () => Promise.reject(new Error('D1 unavailable')) }),
    } as unknown as D1Database

    const response = await call('/api/health', {}, { ...env, DB: brokenDb })

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ status: 'DOWN' })
  })
})

describe('unknown paths outside /api', () => {
  it('answer 404 in the API error format', async () => {
    const response = await call('/nothing-here')

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ status: 404, message: 'Not found' })
  })
})
