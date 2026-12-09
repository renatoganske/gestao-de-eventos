import bcrypt from 'bcryptjs'
import { env } from 'cloudflare:workers'
import { app } from '../src/app'
import { createToken } from '../src/auth/jwt'
import type { Bindings } from '../src/env'

/** Chama a API dentro do runtime dos Workers, com os bindings de teste (ou outros). */
export function call(path: string, init: RequestInit = {}, bindings: Bindings = env) {
  return app.request(path, init, bindings)
}

export function login(username: string, password: string) {
  return call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
}

/** Chama uma rota protegida já com token válido; `body` vai como JSON (string vai crua). */
export async function authed(method: string, path: string, body?: unknown) {
  const token = await createToken('admin', env.JWT_SECRET)
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  return call(path, { method, headers, body: payload })
}

let sequence = 0

/** Texto único por teste, para os testes não colidirem em nomes únicos do banco. */
export const unique = (prefix: string) => `${prefix} ${Date.now()}-${sequence++}`

/** Cria um usuário com nome único, para um teste não herdar tentativas de outro. */
export async function createUser(password: string): Promise<string> {
  const username = `user${Date.now()}x${sequence++}`
  // Custo 4 só para o teste ser rápido; o login aceita qualquer custo gravado no hash.
  await env.DB.prepare('insert into tb_app_user (id, username, password_hash) values (?, ?, ?)')
    .bind(crypto.randomUUID(), username, bcrypt.hashSync(password, 4))
    .run()
  return username
}
