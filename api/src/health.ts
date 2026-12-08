import { Hono } from 'hono'
import type { AppEnv } from './env'

/** Verificação de saúde pública: só diz se a API alcança o banco, nada mais. */
export const healthRoutes = new Hono<AppEnv>()

healthRoutes.get('/', async (c) => {
  try {
    await c.env.DB.prepare('select 1').first()
    return c.json({ status: 'UP' })
  } catch (err) {
    console.warn('Health check: banco indisponível', err)
    return c.json({ status: 'DOWN' }, 503)
  }
})
