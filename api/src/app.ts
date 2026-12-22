import { Hono } from 'hono'
import { requireAuth } from './auth/jwt'
import { authRoutes } from './auth/routes'
import type { AppEnv } from './env'
import { handleError, handleNotFound } from './errors'
import { healthRoutes } from './health'
import { customerRoutes, eventVenueRoutes, hdRoutes } from './routes/catalogs'
import { dashboardRoutes } from './routes/dashboard'
import { eventRoutes } from './routes/events'
import { eventTypeRoutes } from './routes/event-types'
import { professionalRoutes } from './routes/professionals'
import { professionalTypeRoutes, specialtyTagRoutes } from './routes/named-resource'

/** Rotas abertas; todo o resto em /api exige token (como o SecurityConfig do Java). */
const PUBLIC_ROUTES = [
  { method: 'POST', path: '/api/auth/login' },
  { method: 'GET', path: '/api/health' },
  { method: 'HEAD', path: '/api/health' },
]

const isPublic = (method: string, path: string) =>
  PUBLIC_ROUTES.some((route) => route.method === method && route.path === path)

export const app = new Hono<AppEnv>()

app.use('/api/*', async (c, next) => {
  if (isPublic(c.req.method, c.req.path)) return next()
  return requireAuth(c, next)
})

app.route('/api/auth', authRoutes)
app.route('/api/health', healthRoutes)
app.route('/api/event-types', eventTypeRoutes)
app.route('/api/professional-types', professionalTypeRoutes)
app.route('/api/specialty-tags', specialtyTagRoutes)
app.route('/api/customers', customerRoutes)
app.route('/api/event-venues', eventVenueRoutes)
app.route('/api/hds', hdRoutes)
app.route('/api/professionals', professionalRoutes)
app.route('/api/events', eventRoutes)
app.route('/api/dashboard', dashboardRoutes)

app.onError(handleError)
app.notFound(handleNotFound)
