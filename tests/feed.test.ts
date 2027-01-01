import test from 'node:test'
import assert from 'node:assert/strict'
import { publicFeedUrl, readFeed, requestFeed, trackedCodes } from '../src/feed.ts'
import { replay } from '../src/ledger.ts'
import type { Plan, Quote } from '../src/types.ts'

const now = Date.parse('2026-12-29T06:30:00.000Z')
const row = { code: '005930', price: 74000, at: '2026-12-29T15:30:00+09:00', delayed: false }
const codes = new Set([row.code])
const saved: Quote = { key: row.code, price: row.price, source: 'auto', at: now }
const previous = new Map([[row.code, saved]])

test('공개 HTTPS 주소만 사용하며 시세 요청에 계좌·종목·인증 정보를 붙이지 않는다', async () => {
  const url = 'https://prices.example/data.json'
  for (const input of ['http://prices.example/a', 'https://u:p@prices.example/a', url + '?token=key', url + '#secret', '/relative']) assert.throws(() => publicFeedUrl(input))
  const controller = new AbortController()
  const result = await requestFeed(url, controller.signal, async (input, options) => {
    assert.equal(input, url)
    assert.equal(options?.method, 'GET')
    assert.equal(options?.credentials, 'omit')
    assert.equal(options?.referrerPolicy, 'no-referrer')
    assert.equal(options?.redirect, 'error')
    assert.equal(options?.mode, 'cors')
    assert.equal(options?.signal, controller.signal)
    assert.equal(options?.body, undefined)
    assert.deepEqual(options?.headers, { Accept: 'application/json' })
    return Response.json({ quotes: [row] })
  })
  assert.deepEqual(result, { quotes: [row] })
  await assert.rejects(requestFeed(url, controller.signal, async () => new Response(null, { status: 503 })), /503/)
  await assert.rejects(requestFeed(url, controller.signal, async () => new Response('html')), /JSON/)
})

test('활성 계좌의 보유·관심 종목 코드만 중복 없이 조회한다', () => {
  const plan: Plan = { idea: '실적 개선 여부 확인', stop: 0, goal: 0, review: '', stages: [] }
  const at = { at: 1, recordedAt: 1 }
  const owner = { ...at, id: 'A', type: 'account', name: 'A', kind: 'broker', cash: 0 }
  const position = { ...at, id: 'P', type: 'open', accountId: 'A', mode: 'existing', name: 'stock', code: row.code, qty: 1, price: 1, fee: 0, plan }
  const book = replay([owner, { ...owner, id: 'B' }, position, { ...position, id: 'same-code', accountId: 'B' },
    { ...position, id: 'no-code', code: '', name: 'ETF' },
    { ...position, id: 'closed', code: '000002' }, { ...at, id: 'sell', type: 'sell', positionId: 'closed', qty: 1, price: 1, fee: 0, reason: 'sell' },
    { ...position, id: 'watch', mode: 'watch', code: '000003', price: 0, qty: 0 },
    { ...owner, id: 'C' }, { ...position, id: 'archived-watch', accountId: 'C', code: '000004', mode: 'watch', price: 0, qty: 0 },
    { ...at, id: 'archive', type: 'archive', accountId: 'C' }])
  assert.deepEqual(trackedCodes(book), new Set([row.code, '000003']))
})

test('시간대를 해석하고 지연 여부를 보존하며 필요한 종목만 갱신한다', () => {
  const { quotes, verified } = readFeed({ quotes: [row, { ...row, code: 'unused' }, null] }, codes, new Map(), now)
  assert.deepEqual(quotes, [saved])
  assert.deepEqual(verified, new Map([[row.code, now]]))
  const changed = readFeed({ quotes: [{ ...row, delayed: true, at: now }] }, codes, previous, now)
  assert.deepEqual(changed.quotes, [{ ...saved, source: 'delayed' }])
  assert.throws(() => readFeed({}, codes, previous, now), /quotes/)
})

test('같은 기준 시각을 재확인해도 새 가격 이력을 만들지 않는다', () => {
  const unchanged = readFeed({ quotes: [row] }, codes, previous, now + 60000)
  assert.deepEqual(unchanged.quotes, [])
  assert.deepEqual(unchanged.verified, new Map([[row.code, now]]))
  const manual = new Map([[row.code, { ...saved, source: 'manual' as const }]])
  assert.deepEqual(readFeed({ quotes: [row] }, codes, manual, now).quotes, [])
})

test('가격 누락·역행·미래·모호한 시간·중복 행을 현재 시세로 인정하지 않는다', () => {
  for (const quotes of [[], [row, row], [{ ...row, at: now + 1 }], [{ ...row, at: now - 1 }], [{ ...row, price: 0 }], [{ ...row, price: '74000' }],
    [{ ...row, price: row.price + 1 }], [{ ...row, at: '2026-02-30T00:00:00Z' }], [{ ...row, at: '2026-12-29T15:30:00' }], [{ ...row, delayed: 'false' }]]) {
    const result = readFeed({ quotes }, codes, previous, now)
    assert.equal(result.verified.size, 0)
    assert.equal(result.quotes.length, 0)
  }
})

test('전일 시세도 표시용으로 저장하고, 더 최근에 저장된 값이 있는 종목은 구분한다', () => {
  const yesterday = now - 86_400_000
  const payload = { quotes: [{ ...row, at: yesterday, delayed: true }] }
  const available = readFeed(payload, codes, new Map(), now)
  assert.deepEqual(available.quotes, [{ ...saved, at: yesterday, source: 'delayed' }])
  assert.equal(available.older, 0)
  const older = readFeed(payload, codes, previous, now)
  assert.deepEqual(older.quotes, [])
  assert.equal(older.older, 1)
})
