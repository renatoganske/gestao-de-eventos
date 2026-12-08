// API do gestao-de-eventos em Cloudflare Workers (plano em docs/plano-reescrita-typescript.md,
// decisão na ADR-0034). O backend Java continua em produção até a virada.
import { app } from './app'

export { LoginAttempts } from './auth/login-attempts'

export default app
