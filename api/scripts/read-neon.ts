// Leitura do Neon usada pela cópia para o D1 e pela exportação em JSON.
import pg from 'pg'
import { selectSql, type Table, type TableRows } from '../tools/neon-to-d1.ts'

/** Lê as tabelas numa transação só de leitura, para todas saírem do mesmo instante. */
export async function readNeon(connectionString: string, tables: Table[]): Promise<TableRows[]> {
  pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value) // date como 'AAAA-MM-DD', sem fuso
  const client = new pg.Client({ connectionString })
  await client.connect()
  const data: TableRows[] = []
  try {
    await client.query('begin transaction isolation level repeatable read read only')
    for (const table of tables) {
      const { rows } = await client.query(selectSql(table))
      data.push({ table, rows })
    }
    await client.query('commit')
  } finally {
    await client.end()
  }
  return data
}
