import { describe, expect, it } from 'vitest'
import { buildExport, EXPORT_TABLES } from '../tools/export-json'
import type { TableRows } from '../tools/neon-to-d1'

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`

function sample(): TableRows[] {
  const rows: Record<string, Record<string, unknown>[]> = {
    tb_event_type: [{ id: id(1), name: 'Casamento', has_wedding_fields: true }],
    tb_professional_type: [{ id: id(2), name: 'Fotógrafo' }],
    tb_specialty_tag: [{ id: id(3), name: 'Drone' }],
    tb_customer: [
      { id: id(4), name: 'Ávila', contact: null, address: null, notes: 'linha 1\nlinha 2' },
      { id: id(5), name: 'Bruna', contact: '(00) 0000', address: null, notes: null },
      { id: id(14), name: 'Sem Evento', contact: null, address: null, notes: null },
    ],
    tb_hd: [{ id: id(6), name: 'HD 1', capacity_gb: 1000, acquisition_date: '2021-03-04', status: 'ACTIVE' }],
    tb_event_venue: [{ id: id(7), name: 'Igreja', city: 'Blumenau' }],
    tb_professional: [{ id: id(8), name: 'Carlos', professional_type_id: id(2) }],
    tb_professional_specialty: [{ professional_id: id(8), specialty_tag_id: id(3) }],
    tb_event: [
      { id: id(9), name: 'Sem data' },
      {
        id: id(10),
        name: 'Completo',
        event_type_id: id(1),
        hd_id: id(6),
        event_date: '2024-02-29',
        daytime_wedding: false,
        guest_count: '150',
        amount: 8500,
      },
    ],
    tb_event_customer: [
      { event_id: id(10), customer_id: id(4), contracting: false },
      { event_id: id(10), customer_id: id(5), contracting: true },
    ],
    tb_event_event_venue: [{ event_id: id(10), event_venue_id: id(7), role: 'Cerimônia' }],
    tb_event_professional: [{ event_id: id(10), professional_id: id(8), role_in_event: 'Principal' }],
  }
  return EXPORT_TABLES.map((table) => ({ table, rows: rows[table.name] }))
}

describe('exportação em JSON', () => {
  const result = buildExport(sample(), '2026-01-01T00:00:00.000Z')

  it('não lê nem exporta usuários', () => {
    expect(EXPORT_TABLES.map((t) => t.name)).not.toContain('tb_app_user')
    expect(JSON.stringify(result)).not.toMatch(/password|username/i)
  })

  it('monta o evento com tipo, HD e vínculos, o contratante primeiro', () => {
    expect(result.events[0]).toMatchObject({
      id: id(10),
      eventDate: '2024-02-29',
      daytimeWedding: false,
      guestCount: 150,
      amount: 8500,
      type: { id: id(1), name: 'Casamento' },
      hd: { id: id(6), name: 'HD 1' },
      customers: [
        { id: id(5), name: 'Bruna', contracting: true },
        { id: id(4), name: 'Ávila', contracting: false },
      ],
      venues: [{ id: id(7), name: 'Igreja', role: 'Cerimônia' }],
      professionals: [{ id: id(8), name: 'Carlos', role: 'Principal' }],
    })
    expect(result.events[0]).not.toHaveProperty('hdId')
  })

  it('mantém o evento sem vínculos, depois dos datados', () => {
    expect(result.events[1]).toMatchObject({ id: id(9), eventDate: null, type: null, hd: null, customers: [] })
  })

  it('lista todos os cadastros, inclusive sem evento, em ordem sem acento', () => {
    expect(result.customers.map((c) => c.name)).toEqual(['Ávila', 'Bruna', 'Sem Evento'])
    expect(result.customers[0].notes).toBe('linha 1\nlinha 2')
    expect(result.professionals[0]).toMatchObject({
      type: { id: id(2), name: 'Fotógrafo' },
      specialties: [{ id: id(3), name: 'Drone' }],
    })
    expect(result.hds[0]).toMatchObject({ capacityGb: 1000, acquisitionDate: '2021-03-04', usedSpaceGb: null })
  })

  it('para com erro se um vínculo aponta para um registro que não foi lido', () => {
    const data = sample().map((d) => (d.table.name === 'tb_hd' ? { ...d, rows: [] } : d))
    expect(() => buildExport(data, '')).toThrow(`HD ${id(6)} não encontrado`)
  })
})
