import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replay } from '../src/ledger.ts'
import { isForeignTicker, isStockCode, normalizeStockCode } from '../src/stockCode.ts'

test('미국 티커를 대문자로 맞추고 점과 하이픈을 허용한다', () => {
  for (const [input, expected] of [[' aapl ', 'AAPL'], ['ｓｐｙ', 'SPY'], ['brk.b', 'BRK.B'], ['brk-b', 'BRK-B']]) {
    const code = normalizeStockCode(input)
    assert.equal(code, expected)
    assert.equal(isStockCode(code, 'USD'), true)
    assert.equal(isForeignTicker(code), true)
  }
  assert.equal(isStockCode('A B', 'USD'), false)
})

test('국내 코드의 앞자리 0과 영문·숫자 형식을 보존하고 숫자만 입력하면 통화를 추정하지 않는다', () => {
  assert.equal(normalizeStockCode('005930'), '005930')
  assert.equal(isStockCode(normalizeStockCode('0012k0'), 'KRW'), true)
  for (const code of ['005930', '0012K0', '00593', '']) assert.equal(isForeignTicker(code), false)
})

test('원화 증권 계좌에 미국 티커의 달러 소수점 거래를 원화 결제액으로 저장한다', () => {
  const time = { at: 1, recordedAt: 1 }
  const account = { ...time, id: 'broker', type: 'account', name: '증권', kind: 'broker', cash: 100_000 }
  const purchase = {
    ...time, id: 'stock', type: 'open', mode: 'buy', accountId: account.id,
    name: 'Apple', code: normalizeStockCode('aapl'), currency: 'USD', rate: 1400,
    qty: 0.125, price: 10_050, fee: 0, settlement: 17_584,
    plan: { idea: '분할 매수', stop: 8000, goal: 12_000, review: '', stages: [] },
  }
  const book = replay([account, purchase])
  assert.equal(book.positions[0].key, 'USD:AAPL')
  assert.equal(book.positions[0].cost, 1256)
  assert.equal(book.accounts[0].cash, 82_416)
})
