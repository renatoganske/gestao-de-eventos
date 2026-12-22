import { toSortKey } from '../text'

/**
 * Partes comuns ao EventDto (CRUD) e ao EventListItemDto (busca): leitura dos locais e
 * clientes de um evento e a ordem em que saem na resposta.
 */

export type VenueRow = { event_id: string; venue_id: string; venue_name: string; role: string | null }
export type CustomerRow = { event_id: string; customer_id: string; customer_name: string; contracting: number }

/** Locais dos eventos; complete com `where`/`in` sobre `l.event_id`. */
export const SELECT_VENUES = `
  select l.event_id, v.id as venue_id, v.name as venue_name, l.role
  from tb_event_event_venue l join tb_event_venue v on v.id = l.event_venue_id`

/** Clientes dos eventos; complete com `where`/`in` sobre `l.event_id`. */
export const SELECT_CUSTOMERS = `
  select l.event_id, c.id as customer_id, c.name as customer_name, l.contracting
  from tb_event_customer l join tb_customer c on c.id = l.customer_id`

/** Ordem sem acento; empate pelo id, para a ordem não depender do banco. */
export const compareBy =
  <T>(name: (item: T) => string, id: (item: T) => string) =>
  (a: T, b: T) => {
    const [left, right] = [toSortKey(name(a)), toSortKey(name(b))]
    if (left !== right) return left < right ? -1 : 1
    return id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0
  }

export function groupBy<T extends { event_id: string }>(rows: T[]) {
  const groups = new Map<string, T[]>()
  for (const row of rows) groups.set(row.event_id, [...(groups.get(row.event_id) ?? []), row])
  return groups
}

/** EventVenueSummaryDto, por nome do local. */
export const venueDtos = (rows: VenueRow[]) =>
  [...rows]
    .sort(compareBy((v) => v.venue_name, (v) => v.venue_id))
    .map((v) => ({ venueId: v.venue_id, venueName: v.venue_name, role: v.role }))

/** EventCustomerSummaryDto, contratante primeiro (como no Java) e os demais por nome. */
export const customerDtos = (rows: CustomerRow[]) =>
  [...rows]
    .sort((a, b) => b.contracting - a.contracting || compareBy<CustomerRow>((c) => c.customer_name, (c) => c.customer_id)(a, b))
    .map((c) => ({ customerId: c.customer_id, customerName: c.customer_name, contracting: c.contracting === 1 }))

/** EventTypeDto a partir das colunas `type_*` da consulta. */
export const typeDto = (row: { type_id: string | null; type_name: string | null; type_has_wedding_fields: number | null }) =>
  row.type_id === null ? null : { id: row.type_id, name: row.type_name, hasWeddingFields: row.type_has_wedding_fields === 1 }
