import bcrypt from 'bcryptjs'
import { env } from 'cloudflare:workers'
import { app } from '../src/app'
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

let sequence = 0

/** Cria um usuário com nome único, para um teste não herdar tentativas de outro. */
export async function createUser(password: string): Promise<string> {
  const username = `user${Date.now()}x${sequence++}`
  // Custo 4 só para o teste ser rápido; o login aceita qualquer custo gravado no hash.
  await env.DB.prepare('insert into tb_app_user (id, username, password_hash) values (?, ?, ?)')
    .bind(crypto.randomUUID(), username, bcrypt.hashSync(password, 4))
    .run()
  return username
}
