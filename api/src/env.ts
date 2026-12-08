import type { LoginAttempts } from './auth/login-attempts'

/** Bindings do Worker, declarados em wrangler.jsonc (segredos em .dev.vars ou `wrangler secret`). */
export type Bindings = {
  DB: D1Database
  LOGIN_ATTEMPTS: DurableObjectNamespace<LoginAttempts>
  /** Chave do JWT HS256. Segredo: nunca em arquivo versionado. */
  JWT_SECRET: string
}

/** Valores que o middleware de autenticação deixa para as rotas. */
export type Variables = {
  username: string
}

export type AppEnv = { Bindings: Bindings; Variables: Variables }
