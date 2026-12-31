/**
 * Monta o JSON de exportação a partir das linhas do Neon. Sem rede nem arquivo: o script
 * `scripts/export-json.ts` lê o banco e grava o resultado.
 */
import { toSortKey } from '../src/text.ts'
import { convertRow, TABLES, type TableRows } from './neon-to-d1.ts'

/** Usuários e hashes de senha nunca são lidos nem exportados. */
export const EXPORT_TABLES = TABLES.filter((t) => t.name !== 'tb_app_user')

type Value = string | number | boolean | null
type Row = Record<string, Value>

const camel = (name: string) => name.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase())

const byName = (a: { name: Value }, b: { name: Value }) =>
  toSortKey(String(a.name)).localeCompare(toSortKey(String(b.name)))

export function buildExport(data: TableRows[], exportedAt: string) {
  /** Linhas da tabela com os tipos conferidos e as chaves em camelCase. */
  const rowsOf = (name: string): Row[] => {
    const source = data.find((d) => d.table.name === name)
    if (!source) throw new Error(`tabela ${name} não foi lida`)
    const { table, rows } = source
    return rows.map((row, index) => {
      const values = convertRow(table, row, index)
      return Object.fromEntries(
        table.columns.map((column, i) => {
          const value = column.kind === 'bool' && values[i] !== null ? values[i] === 1 : values[i]
          return [camel(column.name), value]
        }),
      )
    })
  }

  const index = (rows: Row[]) => new Map(rows.map((row) => [row.id, row]))
  /** Referência quebrada é erro: melhor parar do que exportar um dado incompleto. */
  const find = (map: Map<Value, Row>, id: Value, what: string): Row => {
    const row = map.get(id)
    if (!row) throw new Error(`${what} ${id} não encontrado`)
    return row
  }
  const named = (map: Map<Value, Row>, id: Value, what: string) =>
    id === null ? null : { id, name: find(map, id, what).name }

  const eventTypes = rowsOf('tb_event_type').sort(byName as (a: Row, b: Row) => number)
  const professionalTypes = rowsOf('tb_professional_type')
  const specialties = rowsOf('tb_specialty_tag')
  const customers = rowsOf('tb_customer')
  const hds = rowsOf('tb_hd')
  const venues = rowsOf('tb_event_venue')
  const professionals = rowsOf('tb_professional')

  const typeById = index(eventTypes)
  const proTypeById = index(professionalTypes)
  const specialtyById = index(specialties)
  const customerById = index(customers)
  const hdById = index(hds)
  const venueById = index(venues)
  const professionalById = index(professionals)

  const eventCustomers = rowsOf('tb_event_customer')
  const eventVenues = rowsOf('tb_event_event_venue')
  const eventProfessionals = rowsOf('tb_event_professional')
  const professionalSpecialties = rowsOf('tb_professional_specialty')

  const events = rowsOf('tb_event').map(({ eventTypeId, hdId, ...event }) => ({
    ...event,
    type: named(typeById, eventTypeId, 'tipo de evento'),
    hd: named(hdById, hdId, 'HD'),
    customers: eventCustomers
      .filter((link) => link.eventId === event.id)
      .map((link) => ({
        id: link.customerId,
        name: find(customerById, link.customerId, 'cliente').name,
        contracting: link.contracting,
      }))
      .sort((a, b) => Number(b.contracting) - Number(a.contracting) || byName(a, b)),
    venues: eventVenues
      .filter((link) => link.eventId === event.id)
      .map((link) => ({
        id: link.eventVenueId,
        name: find(venueById, link.eventVenueId, 'local').name,
        role: link.role,
      }))
      .sort(byName),
    professionals: eventProfessionals
      .filter((link) => link.eventId === event.id)
      .map((link) => ({
        id: link.professionalId,
        name: find(professionalById, link.professionalId, 'profissional').name,
        role: link.roleInEvent,
      }))
      .sort(byName),
  }))

  // Mais recentes primeiro; eventos sem data ficam no fim.
  const date = (event: object) => String((event as Row).eventDate ?? '')
  events.sort((a, b) => date(b).localeCompare(date(a)))

  const sorted = (rows: Row[]) => [...rows].sort(byName as (a: Row, b: Row) => number)

  return {
    exportedAt,
    events,
    customers: sorted(customers),
    venues: sorted(venues),
    professionals: sorted(professionals).map(({ professionalTypeId, ...professional }) => ({
      ...professional,
      type: named(proTypeById, professionalTypeId, 'tipo de profissional'),
      specialties: professionalSpecialties
        .filter((link) => link.professionalId === professional.id)
        .map((link) => ({
          id: link.specialtyTagId,
          name: find(specialtyById, link.specialtyTagId, 'especialidade').name,
        }))
        .sort(byName),
    })),
    hds: sorted(hds),
    eventTypes,
    professionalTypes: sorted(professionalTypes),
    specialties: sorted(specialties),
  }
}
