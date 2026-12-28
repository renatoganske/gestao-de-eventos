import { catalogRoutes, type CatalogField } from './catalog'
import { optionalDate, optionalEnum, optionalInteger, optionalString } from './common'

const text = (json: string, column = json): CatalogField => ({ json, column, parse: optionalString })
const integer = (json: string, column: string): CatalogField => ({ json, column, parse: optionalInteger })

/** CustomerController. Cliente inexistente responde 404 (no Java era 500, débito corrigido na reescrita). */
export const customerRoutes = catalogRoutes({
  table: 'tb_customer',
  resource: 'Customer',
  fields: [text('contact'), text('address'), text('notes')],
  eventCountSql: 'select count(*) from tb_event_customer r where r.customer_id = t.id',
})

/** EventVenueController. */
export const eventVenueRoutes = catalogRoutes({
  table: 'tb_event_venue',
  resource: 'EventVenue',
  fields: [text('address'), text('city'), text('state'), text('type')],
  eventCountSql: 'select count(*) from tb_event_event_venue r where r.event_venue_id = t.id',
})

export const HD_STATUSES = ['ACTIVE', 'FULL', 'DEFECTIVE', 'ARCHIVED'] as const

/**
 * HdCapacityPolicy do Java, no banco: espaço usado de pelo menos 90% da capacidade
 * real, ou da nominal quando não há real. Sem espaço usado ou sem capacidade, não entra.
 */
export const NEAR_CAPACITY_SQL = 't.used_space_gb >= coalesce(t.real_capacity_gb, t.capacity_gb) * 0.9'

/** HdController, incluindo `/near-capacity`. */
export const hdRoutes = catalogRoutes({
  table: 'tb_hd',
  resource: 'Hd',
  fields: [
    integer('capacityGb', 'capacity_gb'),
    integer('realCapacityGb', 'real_capacity_gb'),
    integer('usedSpaceGb', 'used_space_gb'),
    text('physicalLocation', 'physical_location'),
    text('serialNumber', 'serial_number'),
    { json: 'acquisitionDate', column: 'acquisition_date', parse: optionalDate },
    { json: 'status', column: 'status', parse: (body, field) => optionalEnum(body, field, HD_STATUSES) },
  ],
  eventCountSql: 'select count(*) from tb_event e where e.hd_id = t.id',
  // Bean Validation do CreateHdDto: @Positive e @AssertTrue isRealCapacityWithinNominal.
  validate: ({ capacityGb, realCapacityGb }) => {
    const errors: Array<[string, string]> = []
    const real = realCapacityGb as number | null
    const nominal = capacityGb as number | null
    if (real !== null && real <= 0) errors.push(['realCapacityGb', 'must be greater than 0'])
    if (real !== null && nominal !== null && real > nominal) {
      errors.push(['realCapacityWithinNominal', 'must not be greater than the nominal capacity'])
    }
    return errors
  },
  extraRoutes: (routes, select, toDto) => {
    routes.get('/near-capacity', async (c) => {
      const query = `${select} where ${NEAR_CAPACITY_SQL} order by t.name_sort, t.id`
      const { results } = await c.env.DB.prepare(query).all<Record<string, unknown>>()
      return c.json(results.map(toDto))
    })
  },
})
