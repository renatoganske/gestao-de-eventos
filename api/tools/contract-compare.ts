/**
 * Comparação das respostas do Java e do Worker (etapa 7). Sem rede: o script
 * `scripts/compare-contract.ts` faz as chamadas e usa estas funções.
 *
 * Números: o JSON do Java escreve `8500.0` e o do Worker `8500`; depois do `JSON.parse`
 * os dois são o mesmo número, então não há regra especial para isso.
 */

export type Outcome =
  /** Mesmo status e mesmo corpo, na mesma ordem. */
  | { kind: 'equal' }
  /**
   * Mesmo conteúdo, só a ordem de alguma lista muda (aprovado para acentos e listas sem ordem
   * no Java). `path` aponta o primeiro item fora de ordem, para conferir qual lista é.
   */
  | { kind: 'order'; path: string }
  /** Conteúdo diferente; `path` aponta o primeiro campo que diverge. */
  | { kind: 'different'; path: string; java: unknown; worker: unknown }

export type Response = { status: number; body: unknown }

export function compareResponses(java: Response, worker: Response): Outcome {
  if (java.status !== worker.status) return { kind: 'different', path: '(status)', java: java.status, worker: worker.status }
  if (firstDifference(java.body, worker.body) === null) return { kind: 'equal' }
  const difference = firstDifference(canonical(java.body), canonical(worker.body))
  if (difference === null) return { kind: 'order', path: misplaced(java.body, worker.body) }
  return { kind: 'different', ...difference }
}

type Difference = { path: string; java: unknown; worker: unknown }

/** Primeiro ponto em que os dois valores divergem, ou `null` se forem iguais. */
export function firstDifference(java: unknown, worker: unknown, path = '$'): Difference | null {
  if (Array.isArray(java) && Array.isArray(worker)) {
    for (let i = 0; i < Math.max(java.length, worker.length); i++) {
      if (i >= java.length || i >= worker.length) return { path: `${path}.length`, java: java.length, worker: worker.length }
      const difference = firstDifference(java[i], worker[i], `${path}[${i}]`)
      if (difference) return difference
    }
    return null
  }
  if (isObject(java) && isObject(worker)) {
    // Campo ausente de um lado conta como diferença (o Java manda os nulos).
    for (const key of [...new Set([...Object.keys(java), ...Object.keys(worker)])].sort()) {
      if (!(key in java) || !(key in worker)) {
        return { path: `${path}.${key}`, java: key in java ? java[key] : '(ausente)', worker: key in worker ? worker[key] : '(ausente)' }
      }
      const difference = firstDifference(java[key], worker[key], `${path}.${key}`)
      if (difference) return difference
    }
    return null
  }
  return Object.is(java, worker) || java === worker ? null : { path, java, worker }
}

/**
 * Para duas respostas com o mesmo conteúdo em outra ordem: o primeiro item fora do lugar.
 * Um item que só tem uma lista interna em outra ordem não conta como fora do lugar; a busca
 * desce até essa lista (`$.content[2].customers[0]`, e não `$.content[2]`).
 */
function misplaced(java: unknown, worker: unknown, path = '$'): string {
  const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
  if (Array.isArray(java) && Array.isArray(worker)) {
    for (let i = 0; i < java.length; i++) {
      if (!same(java[i], worker[i])) return `${path}[${i}]`
      if (firstDifference(java[i], worker[i]) !== null) return misplaced(java[i], worker[i], `${path}[${i}]`)
    }
  } else if (isObject(java) && isObject(worker)) {
    for (const key of Object.keys(java).sort()) {
      if (firstDifference(java[key], worker[key]) !== null) return misplaced(java[key], worker[key], `${path}.${key}`)
    }
  }
  return path
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** O mesmo valor com toda lista ordenada pelo seu conteúdo: duas listas com os mesmos itens ficam iguais. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .map(canonical)
      .map((item) => ({ item, key: JSON.stringify(item) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map(({ item }) => item)
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    )
  }
  return value
}
