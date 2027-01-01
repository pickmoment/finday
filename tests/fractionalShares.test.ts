import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountItems } from '../src/accountItems.ts'
import { createBackup, parseBackup } from '../src/backup.ts'
import { replay } from '../src/ledger.ts'
import { monthlyAssets, performance } from '../src/metrics.ts'
import { valuation } from '../src/money.ts'
import { inputQuantity, parseQuantity } from '../src/quantity.ts'
import type { Action, Plan } from '../src/types.ts'

function entry<T extends Action>(id: string, action: T, month = 0) {
  const at = new Date(2026, month, 1).getTime()
  return { ...action, id, at, recordedAt: at }
}

const account = entry('broker', { type: 'account', kind: 'broker', name: '증권', cash: 10_000, currency: 'USD', rate: 1400 })
const plan: Plan = { idea: '분할 매수', stop: 80, goal: 135, review: '', stages: [] }
const existing = entry('stock', { type: 'open', accountId: account.id, name: '애플', code: 'AAPL', mode: 'existing', qty: 1, price: 101, fee: 0, plan })
const buy = entry('buy', { type: 'buy', positionId: existing.id, qty: 0.1, price: 105, fee: 1, reason: '추가 매수' }, 1)
const sell = entry('sell', { type: 'sell', positionId: existing.id, qty: 0.3, price: 115, fee: 1, reason: '부분 매도' }, 1)

test('정수주와 소수점 체결을 한 노트에 합산하고 부분 매도와 전량 매도를 정산한다', () => {
  const stage = { id: 'more', side: 'buy', price: 102, qty: 0.2, done: false } as const
  const first = { ...existing, plan: { ...plan, stages: [stage] } }
  const second = { ...buy, id: 'more', qty: stage.qty, price: stage.price, fee: 0, stageId: stage.id }
  const entries = [account, first, buy, second]
  const quote = entry('quote', { type: 'quotes', quotes: [{ key: 'USD:AAPL', price: 115, source: 'manual', at: buy.at }] }, 1)
  const holding = replay([...entries, quote])
  assert.deepEqual(holding.positions.map(p => [p.qty, p.cost, p.plan.stages[0].done]), [[1.3, 133, true]])
  assert.equal(accountItems(holding)[0].items.find(item => item.kind === 'holding')?.amount, 150)
  assert.equal(performance(holding).total, valuation(holding).total)
  assert.equal(monthlyAssets(holding).at(-1)?.total, valuation(holding).total)

  const partial = replay([...entries, quote, sell])
  assert.deepEqual(partial.positions.map(p => [p.qty, p.cost, p.realized]), [[1, 102, 3]])
  assert.equal(partial.accounts[0].cash, 10_002)
  assert.equal(monthlyAssets(partial).at(-1)?.realized, 42)
  assert.throws(() => replay([...entries, { ...sell, qty: 1.30000001 }]), /수량/)

  const closedEntries = [...entries, quote, sell, { ...sell, id: 'exit', qty: 1, price: 119, fee: 0 }]
  const restored = parseBackup(createBackup(closedEntries)).book
  assert.deepEqual(restored.positions.map(p => [p.status, p.qty, p.cost, p.realized]), [['closed', 0, 0, 20]])
  assert.equal(restored.accounts[0].cash, 10_121)
  assert.equal(monthlyAssets(restored).at(-1)?.total, valuation(restored).total)
})

test('소수점 체결의 수정과 계좌 통화 단위 정정은 원래 통화에서 반올림한 금액을 사용한다', () => {
  const broker = { ...account, currency: 'KRW' as const, rate: undefined }
  const first = { ...existing, code: '123456', mode: 'buy' as const, qty: 0.25, price: 103 }
  const sellPart = { ...sell, qty: 0.1, price: 137, fee: 0 }
  const edit = entry('edit', { type: 'editInvestment', ref: first.id, currency: 'KRW', trade: { qty: 0.35, price: 103, fee: 0 } }, 2)
  const change = entry('currency', { type: 'editAccount', accountId: broker.id, name: '증권', accountNumber: '', unitChange: { from: 'KRW', to: 'USD', rate: 1400 } }, 2)
  const original = replay([broker, first, sellPart, edit])
  const changed = replay([broker, first, sellPart, edit, change])
  assert.deepEqual(original.positions.map(p => [p.qty, p.cost, p.realized]), [[0.25, 26, 4]])
  assert.deepEqual(changed.positions.map(p => [p.qty, p.cost, p.realized]), [[0.25, 2600, 400]])
  assert.equal(changed.accounts[0].cash, original.accounts[0].cash * 100)
  assert.equal(monthlyAssets(changed).at(-1)?.total, valuation(changed).total)
})

test('소수점 아래 8자리까지 저장하고 가장 작은 보유 수량도 전량 매도할 수 있다', () => {
  const qty = parseQuantity('0.00000001')
  assert.equal(qty, 0.00000001)
  assert.equal(inputQuantity(qty), '0.00000001')
  assert.ok(Number.isNaN(parseQuantity('1.000000001')))
  assert.ok(Number.isNaN(parseQuantity('9007199254740991.1')))
  const first = { ...existing, mode: 'buy' as const, qty }
  const exit = { ...sell, qty, fee: 0 }
  const book = replay([account, first, exit])
  assert.deepEqual(book.positions.map(p => [p.status, p.qty, p.cost]), [['closed', 0, 0]])
  assert.equal(book.accounts[0].cash, account.cash)
})
