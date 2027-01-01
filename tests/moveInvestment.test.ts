import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBackup, parseBackup } from '../src/backup.ts'
import { replay } from '../src/ledger.ts'
import { monthlyAssets } from '../src/metrics.ts'
import type { Action } from '../src/types.ts'

function entry<A extends Action>(id: string, action: A, month = 0) {
  const at = new Date(2026, month, 1).getTime()
  return { ...action, id, at, recordedAt: at }
}

const source = entry('source', { type: 'account', kind: 'broker', name: '처음 계좌', cash: 1000 })
const target = entry('target', { type: 'account', kind: 'broker', name: '새 계좌', cash: 1000 })
const plan = { idea: '분할 매수', stop: 50, goal: 200, review: '', stages: [] }
const buy = entry('stock', { type: 'open', mode: 'buy', accountId: source.id, name: '종목', code: '123456', qty: 2, price: 100, fee: 0, plan }, 1)
const sell = entry('sell', { type: 'sell', positionId: buy.id, qty: 2, price: 175, fee: 0, reason: '전량 매도' }, 3)
const move = entry('move', { type: 'moveInvestment', positionId: buy.id, fromAccountId: source.id, accountId: target.id }, 4)

test('계좌 변경은 체결을 새 계좌의 거래일 순서에 넣고 원본 날짜와 시세를 보존한다', () => {
  const withdrawal = entry('withdrawal', { type: 'withdraw', accountId: target.id, amount: 600, reason: '출금' }, 2)
  const quote = entry('quote', { type: 'quotes', quotes: [{ key: buy.code, price: 130, source: 'manual', at: buy.at }] }, 1)
  const log = [source, buy, quote, target, withdrawal, sell, move]
  const { book, entries } = parseBackup(createBackup(log))
  assert.deepEqual(entries, log)
  assert.equal(JSON.parse(createBackup(log)).version, 8)
  assert.deepEqual(book.accounts.map(account => account.cash), [1000, 550])
  assert.deepEqual(book.movements.filter(movement => movement.accountId === target.id).map(movement => movement.event.id), [target.id, buy.id, withdrawal.id, sell.id])
  assert.deepEqual(book.positions.map(position => [position.accountId, position.status, position.realized, position.events[0].at]), [[target.id, 'closed', 150, buy.at]])
  assert.equal(book.quotes.get(buy.code)?.price, 130)
  assert.equal(monthlyAssets(book).at(-1)?.total, 1550)
})

test('거래 통화와 결제 통화를 유지하고 계좌 변경 뒤 기존 체결 수정과 신규 매수를 처리한다', () => {
  const first = { ...source, cash: 100_000, additional: [{ currency: 'USD', cash: 10_000, rate: 1400 }] } as const
  const second = entry('target', { type: 'account', kind: 'broker', name: '새 계좌', currency: 'USD', cash: 10000, additional: [{ currency: 'KRW', cash: 50000 }] })
  const foreign = { ...buy, code: 'AAPL', currency: 'USD', price: 1000, qty: 1, settlement: 14000, plan: { ...plan, goal: 2000 } } as const
  const add = entry('add', { type: 'buy', positionId: buy.id, qty: 1, price: 1200, fee: 0, reason: '추가 매수' }, 5)
  const edit = entry('edit', { type: 'editInvestment', ref: buy.id, currency: 'USD', trade: { qty: 1, price: 1050, fee: 0, settlement: 14500, settlementCurrency: 'KRW' } }, 6)
  const book = replay([first, second, foreign, move, add, edit])
  assert.deepEqual([...book.accounts[1].balances], [['USD', 8800], ['KRW', 35500]])
  assert.equal(book.accounts[0].cash, 100_000)
  assert.deepEqual(book.positions.map(position => [position.currency, position.qty, position.cost]), [['USD', 2, 2250]])
})

test('계좌 변경은 잔액 부족, 늦은 계좌 개설, 같은 종목의 중복을 저장하지 않는다', () => {
  const lowBalance = { ...target, cash: 150 }
  assert.throws(() => replay([source, lowBalance, buy, move]), /잔액이 부족/)
  const late = { ...target, at: sell.at, recordedAt: sell.at }
  assert.throws(() => replay([source, buy, late, move]), /기록 시작일/)
  const duplicate = { ...buy, id: 'duplicate', accountId: target.id }
  assert.throws(() => replay([source, target, buy, duplicate, move]), /이미 등록된 종목/)
})

test('원래 계좌의 이후 통화 정정은 옮긴 노트에 적용하지 않고 새 계좌들의 결제 이력만 이어서 반영한다', () => {
  const third = entry('third', { type: 'account', kind: 'broker', name: '세 번째 계좌', currency: 'USD', rate: 1400, cash: 50_000 })
  const oldCorrection = entry('old-currency', { type: 'editAccount', accountId: source.id, name: source.name, accountNumber: '', unitChange: { from: 'KRW', to: 'JPY', rate: 10 } }, 5)
  const targetCorrection = entry('target-currency', { type: 'editAccount', accountId: target.id, name: target.name, accountNumber: '', unitChange: { from: 'KRW', to: 'USD' } }, 6)
  const moveAgain = entry('move-again', { type: 'moveInvestment', positionId: buy.id, fromAccountId: target.id, accountId: third.id }, 7)
  const quote = entry('quote', { type: 'quotes', quotes: [{ key: buy.code, price: 125, source: 'manual', at: buy.at }] }, 1)
  const book = replay([source, target, third, buy, quote, move, oldCorrection, targetCorrection, moveAgain])
  assert.deepEqual(book.accounts.map(account => [account.currency, account.cash]), [['JPY', 1000], ['USD', 100_000], ['USD', 30_000]])
  assert.deepEqual(book.positions.map(position => [position.accountId, position.currency, position.cost]), [[third.id, 'KRW', 200]])
  assert.equal(book.quotes.get(buy.code)?.price, 125)
})
