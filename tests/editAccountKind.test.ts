import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBackup, parseBackup } from '../src/backup.ts'
import { replay } from '../src/ledger.ts'
import { monthlyAssets } from '../src/metrics.ts'
import type { Account, Action } from '../src/types.ts'

function entry<T extends Action>(id: string, action: T, at: number) {
  return { ...action, id, at, recordedAt: at }
}

function changeKind(id: string, accountId: string, kind: Account['kind'], at: number) {
  return entry(id, { type: 'editAccount', accountId, name: accountId, accountNumber: '', kind }, at)
}

const cash = entry('cash', { type: 'account', kind: 'cash', name: '현금', cash: 1000,
  additional: [{ currency: 'USD', cash: 500, rate: 1400 }] }, 1)
const broker = entry('broker', { type: 'account', kind: 'broker', name: '증권', cash: 1000 }, 1)
const plan = { idea: '매수', stop: 50, goal: 200, review: '', stages: [] }
const buy = entry('buy', { type: 'open', mode: 'buy', accountId: broker.id,
  name: '주식', code: '123456', qty: 1, price: 100, fee: 0, plan }, 2)
const toBroker = changeKind('to-broker', cash.id, 'broker', 4)
const toCash = changeKind('to-cash', cash.id, 'cash', 5)

test('계좌 종류를 양방향으로 바꾸고 복원해도 계좌 식별자, 통화별 잔액과 입출금·이체 내역이 이어진다', () => {
  const transfer = entry('transfer', { type: 'transfer', accountId: cash.id, to: broker.id, amount: 150, reason: '이체' }, 2)
  const deposit = entry('deposit', { type: 'deposit', accountId: cash.id, currency: 'USD', amount: 25, reason: '입금' }, 3)
  const original = [cash, broker, transfer, deposit]
  const before = replay(original)
  assert.equal(replay([...original, toBroker]).accounts[0].kind, 'broker')
  const backup = createBackup([...original, toBroker, toCash])
  const { book } = parseBackup(backup)
  assert.equal(JSON.parse(backup).version, 9)
  assert.equal(book.accounts[0].kind, 'cash')
  assert.equal(book.accounts[0].id, cash.id)
  assert.deepEqual([...book.accounts[0].balances], [['KRW', 850], ['USD', 525]])
  assert.deepEqual(book.movements, before.movements)
  assert.deepEqual(monthlyAssets(book), monthlyAssets(before))
})

test('현금 계좌에서 종목을 등록하려면 증권 계좌로 변경해야 하며 투자 노트가 남으면 현금 계좌로 바꿀 수 없다', () => {
  const opening = { ...buy, accountId: cash.id }
  assert.throws(() => replay([cash, opening, toBroker]), /증권 계좌에만/)
  const backdatedBuy = { ...opening, recordedAt: toBroker.recordedAt }
  const log = [cash, toBroker, backdatedBuy]
  assert.equal(replay(log).accounts[0].cash, 900)
  assert.throws(() => replay([...log, toCash]), /투자 노트/)
  const sell = entry('sell', { type: 'sell', positionId: buy.id, qty: 1, price: 150, fee: 0, reason: '매도' }, 4)
  assert.throws(() => replay([...log, sell, toCash]), /투자 노트/)
  const deletion = entry('delete', { type: 'deleteInvestment', positionId: buy.id }, 4)
  assert.equal(replay([...log, deletion, toCash]).accounts[0].cash, 1000)
})

test('변경한 증권 계좌로 과거 매매를 옮기고 기존 계좌를 현금 계좌로 바꿀 수 있다', () => {
  const move = entry('move', { type: 'moveInvestment', positionId: buy.id, fromAccountId: broker.id, accountId: cash.id }, 5)
  assert.throws(() => replay([cash, broker, buy, move]), /증권 계좌/)
  const convertSource = changeKind('source-to-cash', broker.id, 'cash', 6)
  const { book } = parseBackup(createBackup([cash, broker, buy, toBroker, move, convertSource]))
  assert.deepEqual(book.accounts.map(a => [a.kind, a.cash]), [['broker', 900], ['cash', 1000]])
  assert.equal(book.positions[0].accountId, cash.id)
  assert.equal(book.positions[0].events[0].at, buy.at)
})
