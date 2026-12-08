import { DurableObject } from 'cloudflare:workers'

/** Mesmos valores do backend Java (ADR-0017): 5 falhas bloqueiam o usuário por 15 minutos. */
export const MAX_ATTEMPTS = 5
export const LOCKOUT_MS = 15 * 60 * 1000

type Attempt = { count: number; windowStart: number }

const KEY = 'attempt'

/**
 * Contador de logins falhos de um usuário: uma instância por nome de usuário em
 * minúsculas (ver loginAttemptsFor). Substitui o LoginRateLimiter em memória do Java;
 * aqui o estado sobrevive a reinícios do Worker.
 *
 * A janela começa na primeira falha. O alarme apaga o registro quando ela termina, o
 * que também evita acumular instâncias de usuários inventados por quem tenta adivinhar.
 */
export class LoginAttempts extends DurableObject {
  async isBlocked(): Promise<boolean> {
    const attempt = await this.current()
    return attempt !== undefined && attempt.count >= MAX_ATTEMPTS
  }

  async onFailure(): Promise<void> {
    const attempt = await this.current()
    if (attempt) {
      await this.ctx.storage.put<Attempt>(KEY, { ...attempt, count: attempt.count + 1 })
      return
    }
    const windowStart = Date.now()
    await this.ctx.storage.put<Attempt>(KEY, { count: 1, windowStart })
    await this.ctx.storage.setAlarm(windowStart + LOCKOUT_MS)
  }

  async onSuccess(): Promise<void> {
    await this.ctx.storage.deleteAll()
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll()
  }

  /** Registro da janela atual; uma janela vencida conta como inexistente, mesmo antes do alarme. */
  private async current(): Promise<Attempt | undefined> {
    const attempt = await this.ctx.storage.get<Attempt>(KEY)
    if (attempt && Date.now() >= attempt.windowStart + LOCKOUT_MS) {
      await this.ctx.storage.deleteAll()
      return undefined
    }
    return attempt
  }
}

export function loginAttemptsFor(namespace: DurableObjectNamespace<LoginAttempts>, username: string) {
  return namespace.getByName(username.toLowerCase())
}
