/**
 * Conversão das linhas do Postgres (Neon) para o D1 (etapa 7, ADR-0034). Sem rede nem
 * arquivo: o script `scripts/copy-from-neon.ts` lê o Neon e grava o SQL; os testes rodam
 * esta conversão com linhas de exemplo.
 */
import { toSearchKey, toSortKey } from '../src/text.ts'

type Kind = 'uuid' | 'text' | 'date' | 'bool' | 'int' | 'real'
type Column = { name: string; kind: Kind; required?: boolean }
/** Coluna de texto que gera `<nome>_norm` e `<nome>_sort` no D1. */
type Derived = { from: string; norm: string; sort: string }
export type Table = { name: string; columns: Column[]; derived?: Derived[] }

const id = (name = 'id'): Column => ({ name, kind: 'uuid', required: true })
const text = (name: string, required = false): Column => ({ name, kind: 'text', required })
const named: Derived[] = [{ from: 'name', norm: 'name_norm', sort: 'name_sort' }]

/** As 13 tabelas, na ordem das chaves estrangeiras (quem é referenciado vem antes). */
export const TABLES: Table[] = [
  {
    name: 'tb_event_type',
    columns: [id(), text('name', true), { name: 'has_wedding_fields', kind: 'bool', required: true }],
    derived: named,
  },
  { name: 'tb_professional_type', columns: [id(), text('name', true)] },
  { name: 'tb_specialty_tag', columns: [id(), text('name', true)] },
  { name: 'tb_customer', columns: [id(), text('name', true), text('contact'), text('address'), text('notes')], derived: named },
  {
    name: 'tb_hd',
    columns: [
      id(),
      text('name', true),
      { name: 'capacity_gb', kind: 'int' },
      { name: 'real_capacity_gb', kind: 'int' },
      { name: 'used_space_gb', kind: 'int' },
      text('physical_location'),
      text('serial_number'),
      { name: 'acquisition_date', kind: 'date' },
      text('status'),
    ],
    derived: named,
  },
  {
    name: 'tb_event_venue',
    columns: [id(), text('name', true), text('address'), text('city'), text('state'), text('type')],
    derived: named,
  },
  {
    name: 'tb_professional',
    columns: [id(), text('name', true), { name: 'professional_type_id', kind: 'uuid' }, text('contact'), text('other_info')],
  },
  { name: 'tb_professional_specialty', columns: [id('professional_id'), id('specialty_tag_id')] },
  {
    name: 'tb_event',
    columns: [
      id(),
      text('event_code'),
      { name: 'event_type_id', kind: 'uuid' },
      text('name', true),
      { name: 'event_date', kind: 'date' },
      { name: 'daytime_wedding', kind: 'bool' },
      { name: 'outdoor_wedding', kind: 'bool' },
      { name: 'guest_count', kind: 'int' },
      text('description'),
      { name: 'amount', kind: 'real' },
      { name: 'size_gb', kind: 'int' },
      text('delivery_status'),
      { name: 'hd_id', kind: 'uuid' },
    ],
    derived: [{ from: 'event_code', norm: 'event_code_norm', sort: 'event_code_sort' }],
  },
  {
    name: 'tb_event_customer',
    columns: [id('event_id'), id('customer_id'), { name: 'contracting', kind: 'bool', required: true }],
  },
  { name: 'tb_event_event_venue', columns: [id('event_id'), id('event_venue_id'), text('role')] },
  { name: 'tb_event_professional', columns: [id('event_id'), id('professional_id'), text('role_in_event')] },
  { name: 'tb_app_user', columns: [id(), text('username', true), text('password_hash', true)] },
]

/** Consulta de leitura de uma tabela no Postgres, só com as colunas que o D1 tem. */
export const selectSql = (table: Table) =>
  `select ${table.columns.map((c) => c.name).join(', ')} from ${table.name} order by ${table.columns
    .filter((c) => c.kind === 'uuid' && c.required)
    .map((c) => c.name)
    .join(', ')}`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

export type SqlValue = string | number | null

/**
 * Converte um valor do driver `pg` para o tipo do D1. O script configura o `pg` para
 * devolver `date` como texto (`AAAA-MM-DD`), sem passar por fuso horário.
 * Erro aponta tabela, coluna e o id da linha, nunca o valor (pode ser dado de cliente).
 */
function convert(value: unknown, column: Column, where: () => string): SqlValue {
  const fail = (reason: string) => new Error(`${where()}, coluna ${column.name}: ${reason}`)
  if (value === null || value === undefined) {
    if (column.required) throw fail('valor obrigatório ausente')
    return null
  }
  switch (column.kind) {
    case 'uuid': {
      const uuid = String(value).toLowerCase()
      if (!UUID.test(uuid)) throw fail('não é um UUID')
      return uuid
    }
    case 'text':
      if (typeof value !== 'string') throw fail('não é texto')
      return value
    case 'date':
      if (typeof value !== 'string' || !DATE.test(value)) throw fail('não é uma data AAAA-MM-DD')
      return value
    case 'bool':
      if (typeof value !== 'boolean') throw fail('não é booleano')
      return value ? 1 : 0
    case 'int': {
      // bigint (guest_count) chega como texto no `pg`.
      const number = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value
      if (typeof number !== 'number' || !Number.isSafeInteger(number)) throw fail('não é um inteiro')
      return number
    }
    case 'real':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw fail('não é um número')
      return value
  }
}

/** Linha do D1: as colunas convertidas e as derivadas (`*_norm`, `*_sort`), na ordem de `d1Columns`. */
export function convertRow(table: Table, row: Record<string, unknown>, index: number): SqlValue[] {
  const where = () => `${table.name}, linha ${index + 1}${typeof row.id === 'string' ? ` (id ${row.id})` : ''}`
  const values = table.columns.map((column) => convert(row[column.name], column, where))
  for (const derived of table.derived ?? []) {
    const source = values[table.columns.findIndex((c) => c.name === derived.from)]
    values.push(source === null ? null : toSearchKey(String(source)), source === null ? null : toSortKey(String(source)))
  }
  return values
}

export const d1Columns = (table: Table) => [
  ...table.columns.map((c) => c.name),
  ...(table.derived ?? []).flatMap((d) => [d.norm, d.sort]),
]

/** Literal SQL do SQLite. */
export function sqlLiteral(value: SqlValue): string {
  if (value === null) return 'null'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('número inválido')
    return String(value)
  }
  return `'${value.replaceAll("'", "''")}'`
}

export type TableRows = { table: Table; rows: Record<string, unknown>[] }

/**
 * Comandos SQL da cópia, um por linha do banco (um erro aponta a linha). Com `replace`,
 * começa apagando o que houver no D1, na ordem inversa das chaves estrangeiras.
 */
export function buildCopyStatements(data: TableRows[], options: { replace: boolean }): string[] {
  const statements: string[] = []
  if (options.replace) {
    for (const { table } of [...data].reverse()) statements.push(`delete from ${table.name};`)
  }
  for (const { table, rows } of data) {
    const columns = d1Columns(table).join(', ')
    rows.forEach((row, index) => {
      const values = convertRow(table, row, index).map(sqlLiteral).join(', ')
      statements.push(`insert into ${table.name} (${columns}) values (${values});`)
    })
  }
  return statements
}

/** O arquivo `.sql` aplicado com `wrangler d1 execute --file`. */
export const buildCopySql = (data: TableRows[], options: { replace: boolean }) =>
  `${buildCopyStatements(data, options).join('\n')}\n`

/** Consulta que devolve a contagem de cada tabela numa linha só (`{tb_x: n, ...}`). */
export const countSql = () => `select ${TABLES.map((t) => `(select count(*) from ${t.name}) as ${t.name}`).join(', ')}`
