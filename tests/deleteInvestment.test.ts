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

const account = entry('broker', { type: 'account', kind: 'broker', name: '증권', cash: 1000 })
const plan = { idea: '분할 매수', stop: 50, goal: 200, review: '', stages: [] }
const stock = entry('stock', { type: 'open', mode: 'buy', accountId: account.id, name: '종목', code: '123456', qty: 2, price: 100, fee: 0, plan })
const sale = entry('sale', { type: 'sell', positionId: stock.id, qty: 2, price: 150, fee: 0, reason: '매도' }, 1)
const deletion = entry('delete', { type: 'deleteInvestment', positionId: stock.id }, 3)

test('투자 노트를 삭제하면 계획, 매매, 수정 내역과 시세를 장부에서 빼고 예수금을 다시 계산한다', () => {
  const edit = entry('edit', { type: 'editInvestment', ref: sale.id, currency: 'KRW', reason: '전량 매도' }, 2)
  const prices = entry('quote', { type: 'quotes', quotes: [{ key: stock.code, price: 115, source: 'manual', at: stock.at }] })
  const before = [account, stock, prices, sale, edit]
  assert.equal(replay(before).accounts[0].cash, 1100)

  const exported = createBackup([...before, deletion])
  const { book, entries } = parseBackup(exported)
  assert.equal(JSON.parse(exported).version, 7)
  assert.deepEqual(entries, [...before, deletion])
  assert.deepEqual(book.positions, [])
  assert.deepEqual(book.journal.map(e => e.id), [account.id])
  assert.equal(book.quotes.size, 0)
  assert.equal(book.accounts[0].cash, 1000)
  assert.deepEqual(monthlyAssets(book).map(row => [row.total, row.realized]), [[1000, 0]])
  assert.doesNotThrow(() => replay([...entries, { ...stock, id: 'again', at: deletion.at, recordedAt: deletion.at }]))
})

test('다른 노트가 사용하는 기존 환율과 공유 시세는 삭제 후에도 사용할 수 있다', () => {
  const first = { ...stock, mode: 'existing' as const, currency: 'USD' as const, code: 'AAPL', rate: 1400 }
  const price = { key: 'USD:AAPL', price: 125, source: 'manual' as const, at: first.at }
  const quote = entry('quote', { type: 'quotes', quotes: [price] })
  const other = { ...account, id: 'other' }
  const second = { ...first, id: 'second', accountId: other.id, at: sale.at, recordedAt: sale.recordedAt, rate: undefined }
  const book = replay([account, first, quote, other, second, deletion])
  assert.deepEqual(book.positions.map(position => position.id), [second.id])
  assert.deepEqual(book.quotes.get(price.key), price)
  assert.equal(book.rates.get('USD')?.rate, 1400)
})

test('삭제로 나중 거래의 잔액이 부족해지거나 삭제된 노트에 기록하는 경우를 거부한다', () => {
  const withdrawal = entry('withdraw', { type: 'withdraw', accountId: account.id, amount: 1050, reason: '출금' }, 2)
  assert.doesNotThrow(() => replay([account, stock, sale, withdrawal]))
  assert.throws(() => replay([account, stock, sale, withdrawal, deletion]), /잔액이 부족/)
  assert.throws(() => replay([account, stock, deletion, { ...deletion, id: 'repeat' }]), /찾을 수 없/)
  const buy = entry('late', { type: 'buy', positionId: stock.id, qty: 1, price: 100, fee: 0, reason: '추가' }, 4)
  assert.throws(() => replay([account, stock, deletion, buy]), /삭제된 투자 노트/)
})
