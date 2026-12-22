import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { currentMonth } from '../time'
import { NEAR_CAPACITY_SQL } from './catalogs'

export const dashboardRoutes = new Hono<AppEnv>()

/**
 * DashboardSummaryDto: eventos com data no mês atual (fuso do negócio), entregas pendentes
 * e HDs quase cheios (mesma regra de /api/hds/near-capacity). Três contagens num lote só.
 */
dashboardRoutes.get('/summary', async (c) => {
  const db = c.env.DB
  const month = currentMonth()
  const [thisMonth, pending, nearCapacity] = await db.batch<{ n: number }>([
    db.prepare('select count(*) as n from tb_event where event_date between ? and ?').bind(month.first, month.last),
    db.prepare("select count(*) as n from tb_event where delivery_status = 'PENDING'"),
    db.prepare(`select count(*) as n from tb_hd t where ${NEAR_CAPACITY_SQL}`),
  ])
  return c.json({
    eventsThisMonth: thisMonth.results[0].n,
    pendingDeliveries: pending.results[0].n,
    hdsNearCapacity: nearCapacity.results[0].n,
  })
})
