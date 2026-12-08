import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'

// Aplica as migrations no D1 local antes dos testes (as ja aplicadas sao puladas).
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
