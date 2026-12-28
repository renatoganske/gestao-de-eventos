/** Fuso do negócio: "hoje" e "este mês" seguem o horário de Brasília, como o Clock do Java. */
export const BUSINESS_TIME_ZONE = 'America/Sao_Paulo'

/** Data de hoje (`AAAA-MM-DD`) no fuso do negócio. */
export function today(now: Date = new Date()): string {
  // en-CA formata como AAAA-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** Primeiro e último dia (`AAAA-MM-DD`) do mês atual no fuso do negócio. */
export function currentMonth(now: Date = new Date()): { first: string; last: string } {
  const [year, month] = today(now).split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const prefix = `${year}-${String(month).padStart(2, '0')}`
  return { first: `${prefix}-01`, last: `${prefix}-${String(lastDay).padStart(2, '0')}` }
}
