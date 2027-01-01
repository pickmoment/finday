import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveRate } from '../src/exchangeRates.ts'

test('달러 환율을 비우면 공개 최신 기준 환율을 가져오고 직접 입력한 환율은 우선한다', async () => {
  const requests: string[] = []
  const fetcher: typeof fetch = async (url, init) => {
    requests.push(String(url))
    assert.equal(init?.credentials, 'omit')
    return Response.json([
      { base: 'USD', quote: 'KRW', date: '2027-01-02', rate: 2000 },
      { base: 'USD', quote: 'KRW', date: '2026-12-31', rate: 1453.17290003 },
      { base: 'USD', quote: 'KRW', date: '2026-12-30', rate: 1440 },
    ])
  }
  assert.equal(await resolveRate('USD', '1400.5', fetcher), 1400.5)
  assert.deepEqual(requests, [])
  assert.equal(await resolveRate('USD', '', fetcher, Date.UTC(2027, 0, 1)), 1453.1729)
  assert.deepEqual(requests, ['https://api.frankfurter.dev/v2/rates?base=USD&quotes=KRW&from=2026-12-25&to=2027-01-01'])
  await assert.rejects(resolveRate('JPY', '', fetcher), /환율/)
})

test('조회 실패나 잘못된 응답에 대해 수동 입력을 안내한다', async () => {
  await assert.rejects(resolveRate('USD', '', async () => Response.json([{ base: 'USD', quote: 'KRW', rate: 0 }])), /직접 입력/)
  await assert.rejects(resolveRate('USD', '', async () => { throw Error('offline') }), /직접 입력/)
})
