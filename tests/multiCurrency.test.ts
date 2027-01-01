import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBackup, parseBackup } from '../src/backup.ts'
import { replay } from '../src/ledger.ts'
import { valuation } from '../src/money.ts'
import { monthlyAssets, performance } from '../src/metrics.ts'
import type { Action, Entry } from '../src/types.ts'

function event<T extends Action>(id: string, action: T, at = 1) {
  return { ...action, id, at, recordedAt: at }
}
const broker = event('a', { type: 'account', name: '증권', kind: 'broker', cash: 200000 })
const usd = event('usd', { type: 'addCurrency', accountId: 'a', currency: 'USD', cash: 15025, rate: 1400 })
const bank = event('b', { type: 'account', name: '은행', kind: 'cash', cash: 0,
  additional: [{ currency: 'USD', cash: 0 }, { currency: 'JPY', cash: 1000, rate: 9.3 }] })
const exchange = event('exchange', { type: 'transfer', accountId: 'a', to: 'a', toCurrency: 'USD', amount: 140000, received: 9999, reason: '' })
const send = event('send', { type: 'transfer', accountId: 'a', to: 'b', currency: 'USD', toCurrency: 'USD', amount: 5024, reason: '' })
const adjust = event('adj', { type: 'adjust', accountId: 'a', currency: 'USD', amount: 15000, reason: '대조' })
const reverse = event('rev', { type: 'reverse', accountId: 'a', ref: 'adj', amount: 0, reason: '정정' })
const correct = event('edit', { type: 'editAccount', accountId: 'a', name: '증권', accountNumber: '',
  unitChange: { from: 'KRW', to: 'EUR', rate: 1500 } })
const buy = event('p', { type: 'open', accountId: 'a', mode: 'buy', currency: 'USD', settlementCurrency: 'USD',
  name: '해외', code: 'ABC', qty: 2, price: 5000, fee: 25,
  plan: { idea: '분할', review: '', stop: 4000, goal: 6000, stages: [] } })
const sell = event('sell', { type: 'sell', positionId: 'p', qty: 1, price: 6000, fee: 5, reason: '익절', settlementCurrency: 'USD' })

test('복수 시작 잔액과 추가 통화, 환전, 같은 통화 이체를 원화 합계와 백업에 반영한다', () => {
  const log: Entry[] = [broker, usd, bank, exchange, send]
  const book = replay(log)
  assert.deepEqual([...book.accounts[0].balances], [['KRW', 60000], ['USD', 20000]])
  assert.deepEqual([...book.accounts[1].balances], [['KRW', 0], ['USD', 5024], ['JPY', 1000]])
  assert.equal(valuation(book).cash, 419636)
  assert.equal(performance(book).total, 419636)
  const [row] = monthlyAssets(book)
  assert.equal(row.initial, 419650)
  assert.equal(row.net, 0)
  assert.equal(row.transferDifference, -14)
  assert.equal(row.total, 419636)
  const backup = createBackup(log)
  assert.equal(JSON.parse(backup).version, 5)
  assert.deepEqual(parseBackup(backup).book, book)
  assert.equal(JSON.parse(createBackup([broker])).version, 2)
})

test('입출금과 정정이 해당 통화에만 적용되며 기본 단위 변경에도 추가 통화를 유지한다', () => {
  const log = [broker, usd, adjust,
    event('dep', { type: 'deposit', accountId: 'a', currency: 'USD', amount: 123, reason: '' }),
    event('out', { type: 'withdraw', accountId: 'a', currency: 'USD', amount: 23, reason: '' }),
    exchange, correct, reverse]
  const book = replay(log)
  assert.deepEqual([...book.accounts[0].balances], [['EUR', 6000000], ['USD', 25124]])
  assert.equal(book.movements.at(-1)?.currency, 'USD')
  const [row] = monthlyAssets(book)
  assert.equal(row.adjustment, 0)
  assert.equal(row.net, 1400)
  assert.equal(row.total, valuation(book).total)
  assert.throws(() => replay([broker, usd, adjust, { ...reverse, currency: 'KRW' }]), /통화/)
  assert.throws(() => replay([broker, usd, { ...correct, unitChange: { from: 'KRW', to: 'USD' } }]), /통화/)
})

test('거래마다 예수금 통화를 선택해도 과거 결제액과 종목 손익은 유지된다', () => {
  const log = [broker, usd, buy, sell,
    event('more', { type: 'buy', positionId: 'p', qty: 1, price: 5000, fee: 0, reason: '추가', settlement: 70100 }),
    event('rate', { type: 'rate', currency: 'USD', rate: 1500 })]
  const book = replay(log)
  assert.deepEqual([...book.accounts[0].balances], [['KRW', 129900], ['USD', 10995]])
  assert.equal(book.positions[0].realized, 982)
  const [row] = monthlyAssets(book)
  assert.equal(row.settlementDifference, 4900)
  assert.equal(row.total, valuation(book).total)
  const domestic = { ...buy, currency: undefined, code: '123456', settlement: 720 }
  const corrected = replay([broker, usd, domestic, correct])
  assert.equal(corrected.positions[0].avg, 501250)
  assert.equal(corrected.accounts[0].balances.get('USD'), 14305)
  assert.equal(monthlyAssets(corrected)[0].total, valuation(corrected).total)
  const old = { ...buy, settlementCurrency: undefined, settlement: 140350, rate: 1400 }
  const later = replay([broker, old, { ...usd, rate: undefined }, sell])
  assert.deepEqual([...later.accounts[0].balances], [['KRW', 59650], ['USD', 21020]])
})

test('등록되지 않은 통화, 중복, 잔액 부족, 잘못된 환전과 잔액이 남은 계좌 보관을 거부한다', () => {
  assert.throws(() => replay([broker, { ...usd, rate: undefined }]), /환율/)
  assert.throws(() => replay([broker, usd, { ...usd, id: 'dup', rate: undefined }]), /이미/)
  assert.throws(() => replay([{ ...broker, additional: [{ currency: 'KRW', cash: 1 }] }]), /이미/)
  assert.throws(() => replay([broker, exchange]), /통화/)
  assert.throws(() => replay([broker, usd, { ...exchange, received: undefined }]), /입금/)
  assert.throws(() => replay([broker, usd, { ...exchange, currency: 'USD' }]), /서로 다른/)
  assert.throws(() => replay([broker, usd, bank, { ...send, received: 1000 }]), /입금/)
  assert.throws(() => replay([broker, usd, { ...send, to: 'a', toCurrency: 'EUR' }]), /통화/)
  assert.throws(() => replay([broker, usd, { ...buy, settlementCurrency: 'EUR', settlement: 10 }]), /통화/)
  assert.throws(() => replay([broker, usd, { ...buy, qty: 4 }]), /USD 잔액/)
  assert.throws(() => replay([{ ...broker, cash: 0 }, usd, event('ar', { type: 'archive', accountId: 'a' })]), /잔액/)
})
