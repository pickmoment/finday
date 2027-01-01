import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBackup, parseBackup } from '../src/backup.ts'
import { keyFor, replay } from '../src/ledger.ts'
import { monthlyAssets } from '../src/metrics.ts'
import { valuation } from '../src/money.ts'
import type { Action, Entry } from '../src/types.ts'

function entry<T extends Action>(id: string, action: T, month = 0) {
  const at = new Date(2026, month, 1).getTime()
  return { ...action, id, at, recordedAt: at }
}

const account = entry('a', { type: 'account', kind: 'broker', name: '증권', cash: 50000 })
const plan = { idea: '분할 매수', stop: 500, goal: 2000, review: '', stages: [] }
const buy = entry('p', { type: 'open', accountId: 'a', name: '종목', code: '', mode: 'buy', qty: 10, price: 1000, fee: 0, plan })
const hold = entry('hold', { type: 'hold', positionId: 'p', reason: '관망' })
const sell = entry('sell', { type: 'sell', positionId: 'p', qty: 4, price: 1500, fee: 10, reason: '부분 익절' }, 1)
const quote = entry('q', { type: 'quotes', quotes: [{ key: keyFor('', '종목'), price: 1500, source: 'manual', at: sell.at }] }, 1)
const revise = entry('rev', { type: 'editInvestment', ref: 'p', currency: 'KRW', trade: { qty: 12, price: 1100, fee: 12 } }, 2)

test('매매와 판단 수정은 원본과 거래일을 보존하고 예수금, 보유 수량, 실현손익과 분석을 다시 계산한다', () => {
  const original: Entry[] = [account, buy, hold, sell, quote]
  const note = entry('memo', { type: 'editInvestment', ref: 'hold', currency: 'KRW', reason: '시세 갱신까지 관망' }, 2)
  const log = [...original, revise, note]
  const book = replay(log)
  const [position] = book.positions
  assert.equal(book.accounts[0].cash, 42778)
  assert.deepEqual([position.qty, position.cost, position.realized], [8, 8808, 1586])
  assert.equal(position.events[0].at, buy.at)
  assert.equal(position.events[0].investmentEditedAt, revise.at)
  assert.match(JSON.stringify(position.events[1]), /시세 갱신까지 관망/)
  assert.deepEqual(monthlyAssets(book).map(row => row.realized), [0, 1586])
  assert.equal(monthlyAssets(book).at(-1)?.total, valuation(book).total)
  assert.equal(buy.qty, 10)
  assert.equal(JSON.parse(createBackup(log)).version, 6)
  assert.deepEqual(parseBackup(createBackup(log)).book, book)
})

test('이후 매도 수량과 잔액이 맞지 않거나 보관한 계좌인 수정은 거절한다', () => {
  const invalid = { ...revise, trade: { qty: 3, price: 1100, fee: 0 } }
  assert.throws(() => replay([account, buy, sell, invalid]), /수량/)
  const laterDeposit = entry('deposit', { type: 'deposit', accountId: 'a', amount: 100000, reason: '' }, 1)
  assert.throws(() => replay([{ ...account, cash: 11000 }, buy, laterDeposit, revise]), /부족/)
  const exit = { ...sell, qty: 10 }
  const withdraw = entry('withdraw', { type: 'withdraw', accountId: 'a', amount: 54990, reason: '' }, 1)
  const archive = entry('archive', { type: 'archive', accountId: 'a' }, 1)
  assert.throws(() => replay([account, buy, exit, withdraw, archive, revise]), /보관/)
  assert.throws(() => replay([account, buy, { ...revise, ref: revise.id }]), /수정/)
})

test('외화 체결 수정은 실제 결제액을 저장하고 이후 계좌 통화 정정에도 같은 숫자를 유지한다', () => {
  const foreign = { ...buy, currency: 'USD', rate: 1400, settlement: 140000, plan: { ...plan, stop: 700, goal: 2000 } } as const
  const revision = entry('foreign-revise', { type: 'editInvestment', ref: 'p', currency: 'USD',
    trade: { qty: 10, price: 1200, fee: 0, settlement: 168500, settlementCurrency: 'KRW' } }, 1)
  const change = entry('change', { type: 'editAccount', accountId: 'a', name: '증권', accountNumber: '',
    unitChange: { from: 'KRW', to: 'EUR', rate: 1500 } }, 2)
  const initial = { ...account, cash: 200000 }
  assert.equal(replay([initial, foreign, revision]).accounts[0].cash, 31500)
  const book = replay([initial, foreign, revision, change])
  assert.equal(book.accounts[0].cash, 3150000)
  assert.equal(book.positions[0].avg, 1200)
  assert.throws(() => replay([initial, foreign, { ...revision, trade: { qty: 10, price: 1200, fee: 0 } }]), /결제 통화/)
})
