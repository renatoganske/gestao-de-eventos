import { describe, expect, it } from 'vitest'
import { compareResponses } from '../tools/contract-compare'

const ok = (body: unknown) => ({ status: 200, body })

describe('contract comparison', () => {
  it('treat 8500.0 from Java and 8500 from the Worker as equal', () => {
    expect(compareResponses(ok(JSON.parse('{"amount":8500.0}')), ok(JSON.parse('{"amount":8500}')))).toEqual({ kind: 'equal' })
  })

  it('ignore the order of object keys', () => {
    expect(compareResponses(ok({ a: 1, b: [1, 2] }), ok({ b: [1, 2], a: 1 }))).toEqual({ kind: 'equal' })
  })

  it('report lists with the same items in another order as an order difference', () => {
    const java = ok([{ id: 'b', tags: ['x', 'y'] }, { id: 'a', tags: [] }])
    const worker = ok([{ id: 'a', tags: [] }, { id: 'b', tags: ['y', 'x'] }])

    expect(compareResponses(java, worker)).toEqual({ kind: 'order', path: '$[0]' })
  })

  it('point at the inner list when only a nested list changes order', () => {
    const java = ok({ content: [{ id: 'a', customers: [] }, { id: 'b', customers: [{ n: 'Zé' }, { n: 'Álvaro' }] }] })
    const worker = ok({ content: [{ id: 'a', customers: [] }, { id: 'b', customers: [{ n: 'Álvaro' }, { n: 'Zé' }] }] })

    expect(compareResponses(java, worker)).toEqual({ kind: 'order', path: '$.content[1].customers[0]' })
  })

  it('point at the first field that differs', () => {
    const java = ok({ content: [{ id: 'a', name: 'Ana' }], totalElements: 1 })
    const worker = ok({ content: [{ id: 'a', name: 'Ana ' }], totalElements: 1 })

    expect(compareResponses(java, worker)).toEqual({ kind: 'different', path: '$.content[0].name', java: 'Ana', worker: 'Ana ' })
  })

  it('treat a missing field as different from null', () => {
    expect(compareResponses(ok({ id: 'a', notes: null }), ok({ id: 'a' }))).toEqual({
      kind: 'different',
      path: '$.notes',
      java: null,
      worker: '(ausente)',
    })
  })

  it('report a different list size', () => {
    expect(compareResponses(ok([1, 2]), ok([1]))).toMatchObject({ kind: 'different', path: '$.length', java: 2, worker: 1 })
  })

  it('report a different status before looking at the body', () => {
    expect(compareResponses({ status: 500, body: {} }, { status: 404, body: {} })).toEqual({
      kind: 'different',
      path: '(status)',
      java: 500,
      worker: 404,
    })
  })

  it('tell true from 1 and "1" from 1', () => {
    expect(compareResponses(ok({ a: true }), ok({ a: 1 })).kind).toBe('different')
    expect(compareResponses(ok({ a: '1' }), ok({ a: 1 })).kind).toBe('different')
  })
})
