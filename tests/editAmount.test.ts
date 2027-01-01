import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBackup, parseBackup } from '../src/backup.ts'
import { replay } from '../src/ledger.ts'
import { monthlyAssets } from '../src/metrics.ts'
import { valuation } from '../src/money.ts'
import type { Action, Currency, Entry } from '../src/types.ts'

function entry(id: string, action: Action, month = 0): Entry {
  const at = new Date(2026, month, 1).getTime()
  return { id, at, recordedAt: at, ...action }
}
const bank = entry('a', { type: 'account', name: '은행', kind: 'cash', cash: 500000,
  additional: [{ currency: 'USD', cash: 10000, rate: 1400 }] })
const broker = entry('b', { type: 'account', name: '증권', kind: 'broker', cash: 0 })
const add = entry('usd', { type: 'addCurrency', accountId: 'b', currency: 'USD', cash: 2000 })
const deposit = entry('dep', { type: 'deposit', accountId: 'a', currency: 'USD', amount: 500, reason: '' })
const withdraw = entry('out', { type: 'withdraw', accountId: 'a', currency: 'USD', amount: 1000, reason: '' }, 1)
const transfer = entry('send', { type: 'transfer', accountId: 'a', to: 'b', amount: 200000, reason: '' })
const fx = entry('fx', { type: 'transfer', accountId: 'a', to: 'a', toCurrency: 'USD', amount: 140000, received: 9900, reason: '' })
const edit = (ref: string, amount: number, currency: Currency = 'KRW', id = 'edit-' + ref) =>
  entry(id, { type: 'editAmount', ref, amount, currency }, 2)
const change = entry('change', { type: 'editAccount', name: '변경', accountNumber: '', accountId: 'a',
  unitChange: { from: 'KRW', to: 'EUR', rate: 1500 } }, 3)

test('개설 금액과 추가 통화, 입출금 수정은 원본을 보존하고 해당 시점부터 월별 합계를 재계산한다', () => {
  const original = [bank, broker, add, deposit, withdraw]
  const log = [...original, edit('a', 400000), edit('a', 20000, 'USD', 'initial-usd'), edit('usd', 2500, 'USD'),
    edit('dep', 100, 'USD'), edit('dep', 200, 'USD', 'again'), edit('out', 500, 'USD')]
  const book = replay(log)
  assert.deepEqual([...book.accounts[0].balances], [['KRW',400000],['USD',19700]])
  assert.equal(book.accounts[1].balances.get('USD'), 2500)
  assert.equal(book.movements.length, 6)
  assert.equal(book.movements.filter(m => m.editedAt !== undefined).length, 5)
  assert.deepEqual(monthlyAssets(book).map(m => [m.initial,m.net,m.total]), [[715000,2800,717800],[0,-7000,710800]])
  assert.equal(valuation(book).total, 710800)
  assert.equal(replay(original).accounts[0].balances.get('USD'), 9500)
  assert.deepEqual(parseBackup(createBackup(log)).book, book)
})

test('이체 금액을 수정하면 양 계좌를 함께 갱신하고 환전은 실제 입금액까지 반영한다', () => {
  const revised = entry('revise', { type: 'editAmount', ref: 'fx', amount: 70000, currency: 'KRW', toCurrency: 'USD', received: 5000 }, 2)
  const log = [bank, broker, transfer, fx, edit('send', 250000), revised]
  const book = replay(log)
  assert.deepEqual([...book.accounts[0].balances], [['KRW',180000],['USD',15000]])
  assert.equal(book.accounts[1].cash, 250000)
  assert.equal(monthlyAssets(book)[0].transferDifference, 0)
  const afterChange = replay([...log, change])
  assert.deepEqual([...afterChange.accounts[0].balances], [['EUR',18000000],['USD',15000]])
  assert.equal(afterChange.accounts[1].cash, 250000)
  const next = entry('again', { type: 'editAmount', ref: 'send', currency: 'EUR', amount: 25000050, toCurrency: 'KRW', received: 200000 }, 4)
  assert.equal(replay([...log, change, next]).accounts[0].cash, 17999950)
  assert.throws(() => replay([bank, fx, edit('fx', 50000)]), /통화/)
  assert.throws(() => replay([bank, broker, transfer, { ...revised, ref: 'send', toCurrency: 'KRW' }]), /입금 금액/)
})

test('조정 목표액을 수정한 뒤 정정하면 바뀐 차액만 되돌린다', () => {
  const adjust = entry('adjust', { type: 'adjust', accountId: 'a', currency: 'USD', amount: 11000, reason: '대조' })
  const reverse = entry('reverse', { type: 'reverse', accountId: 'a', ref: 'adjust', amount: 0, reason: '취소' }, 3)
  const log = [bank, adjust, withdraw, edit('adjust', 12500, 'USD')]
  assert.equal(replay(log).accounts[0].balances.get('USD'), 11500)
  assert.equal(replay([...log, reverse]).accounts[0].balances.get('USD'), 9000)
  assert.throws(() => replay([...log, reverse, edit('adjust', 100, 'USD','late')]), /수정/)
  assert.throws(() => replay([...log, reverse, edit('reverse', 100, 'USD')]), /수정/)
})

test('초기 금액을 수정해 나중의 조정 목표액과 같아져도 이후 거래를 보존한다', () => {
  const adjustment = entry('adjust', { type: 'adjust', accountId: 'a', currency: 'USD', amount: 12000, reason: '은행 대조' })
  const book = replay([bank, adjustment, withdraw, edit('a', 12000, 'USD')])
  assert.equal(book.accounts[0].balances.get('USD'), 11000)
  assert.equal(book.movements[0].editedAt, undefined)
  assert.ok(book.movements[1].editedAt)
  assert.equal(monthlyAssets(book)[0].adjustment, 0)
})

test('수정 후 중간 잔액 부족, 잘못된 통화·참조·금액, 보관된 계좌의 수정을 거부한다', () => {
  const later = entry('later', { type:'deposit', accountId:'a', currency:'USD', amount:5000, reason:'' }, 2)
  assert.throws(() => replay([bank, withdraw, later, edit('a', 999, 'USD')]), /부족/)
  assert.throws(() => replay([bank, deposit, edit('dep', 100)]), /통화/)
  assert.throws(() => replay([bank, deposit, edit('dep', 0, 'USD')]), /0보다/)
  assert.throws(() => replay([bank, edit('a', -1)]), /정수/)
  assert.throws(() => replay([edit('a', 1), bank]), /찾을 수/)
  assert.throws(() => replay([broker, entry('archive', {type:'archive',accountId:'b'}), edit('b', 1)]), /보관/)
})
