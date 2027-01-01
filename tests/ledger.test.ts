import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keyFor, replay, soldCost, threshold } from '../src/ledger.ts'
import type { Action, Plan, Quote } from '../src/types.ts'

function entry<A extends Action>(id: string, action: A, at = 1) {
  return { ...action, id, at, recordedAt: at + 100 }
}

const broker = entry('broker', { type: 'account', kind: 'broker', cash: 2_000_000, name: '주식' })
const bank = entry('bank', { type: 'account', kind: 'cash', cash: 2_350_000, name: '생활비' })
const plan: Plan = {
  idea: '신제품 출시 후 두 분기 동안 영업이익률 개선',
  stop: 45_000, goal: 62_000, review: '2028-02-29', stages: [],
}
const blank: Plan = { idea: '', stop: 0, goal: 0, review: '', stages: [] }
const stock = entry('stock', {
  type: 'open', mode: 'buy', accountId: 'broker', name: '솔빛전자', code: '123456',
  price: 50_000, qty: 20, fee: 0, plan,
})
const sale = entry('sale', {
  type: 'sell', positionId: 'stock', price: 44_500, qty: 8, fee: 0, reason: '손절',
})
const quote: Quote = { key: '123456', source: 'manual', at: 1, price: 45_000 }
const prices = entry('prices', { type: 'quotes', quotes: [quote] })
const adjust = entry('adjust', { type: 'adjust', accountId: 'bank', amount: 2_400_000, reason: '대조' })
const reverse = entry('reverse', { type: 'reverse', accountId: 'bank', amount: 0, ref: 'adjust', reason: '오입력' })
const transfer = entry('transfer', { type: 'transfer', accountId: 'bank', to: 'broker', amount: 500_000, reason: '' })

test('추가 매수 시 가격 유지와 새 평단에 맞춘 계획 변경을 구분한다', () => {
  const add = entry('more', { type: 'buy', positionId: 'stock', price: 40_000, qty: 20, fee: 0, reason: '추가 매수' })
  const stable = replay([broker, stock, add]).positions[0]
  assert.equal(stable.avg, 45_000)
  assert.deepEqual(stable.plan, plan)
  const revised = { ...plan, stop: 40_500, goal: 55_800 }
  const next = replay([broker, stock, { ...add, plan: revised }]).positions[0]
  assert.deepEqual(next.plan, revised)
  assert.deepEqual(next.events[0], stock)
  assert.throws(()=>replay([broker, stock, { ...sale, plan: revised }]), /매도/)
})

test('이체는 양 계좌에 한 번씩 반영하고 총자산을 유지한다', () => {
  const { accounts, movements } = replay([bank, broker, transfer])
  assert.deepEqual(accounts.map(a => a.cash), [1_850_000, 2_500_000])
  assert.equal(accounts.reduce((sum, a) => sum + a.cash, 0), bank.cash + broker.cash)
  assert.deepEqual(movements.filter(m => m.event.id === transfer.id).map(m => m.after - m.before), [-500_000, 500_000])
  assert.throws(() => replay([bank, broker, { ...transfer, to: 'bank' }]), /다른 계좌/)
  assert.throws(() => replay([bank, broker, { ...transfer, amount: 3_000_000 }]), /부족/)
})

test('정정은 조정 차액만 한 번 뒤집고 이체와 투자손익을 유지한다', () => {
  const entries = [bank, broker, stock, sale, adjust, transfer]
  const book = replay([...entries, reverse])
  assert.equal(book.accounts[0].cash, bank.cash - transfer.amount)
  const original = book.movements.find(m => m.event.id === adjust.id)!
  assert.deepEqual([original.before, original.after], [2_350_000, 2_400_000])
  assert.equal(book.positions[0].realized, -44_000)
  assert.throws(() => replay([...entries, reverse, { ...reverse, id: 'repeat' }]), /정정/)
  assert.throws(() => replay([...entries, { ...reverse, accountId: 'broker' }]), /정정/)
  assert.throws(() => replay([...entries, { ...reverse, ref: 'transfer' }]), /정정/)
  assert.throws(() => replay([bank, { ...adjust, amount: bank.cash }]), /같아요/)
})

test('계좌별 시간 순서는 이체 수신과 매매에도 적용한다', () => {
  const late = { ...broker, at: 10 }
  assert.doesNotThrow(() => replay([late, bank, adjust]))
  assert.throws(() => replay([late, bank, transfer]), /마지막 거래/)
  assert.throws(() => replay([broker, bank, { ...transfer, at: 10 }, stock]), /마지막 거래/)
  assert.throws(() => replay([broker, { ...stock, at: 10 }, sale]), /시각/)
  assert.throws(() => replay([bank, { ...adjust, at: 102 }]), /기록 시각/)
})

test('기존 보유분은 예수금을 차감하지 않고 원가와 계획을 별도로 관리한다', () => {
  const existing = { ...stock, mode: 'existing', plan: blank }
  const book = replay([broker, existing])
  assert.equal(book.accounts[0].cash, broker.cash)
  assert.equal(book.movements.length, 1)
  assert.equal(book.positions[0].cost, 1_000_000)
  assert.equal(threshold(book.positions[0], quote, 1), 'unplanned')
  assert.equal(replay([broker, { ...existing, price: 0 }]).positions[0].cost, 0)
})

test('솔빛전자 예시의 경계가 판정, 보유 판단과 일부 매도 결과를 재현한다', () => {
  const hold = entry('hold', { type: 'hold', positionId: 'stock', reason: '다음 실적 확인' })
  const entries = [broker, stock, prices, { ...hold, observed: quote.price }, sale]
  const book = replay(entries)
  const p = book.positions[0]
  assert.deepEqual([p.qty, p.avg, p.cost, p.realized], [12, 50_000, 600_000, -44_000])
  assert.equal(book.accounts[0].cash, 1_356_000)
  assert.equal(threshold(p, book.quotes.get(p.key), 2), 'stop')
  assert.equal(p.events[1].observed, quote.price)
  assert.deepEqual(replay(JSON.parse(JSON.stringify(entries))), book)
})

test('이동평균, 매매 비용, 반올림과 전량 정산 후 재진입을 처리한다', () => {
  const first = { ...stock, qty: 2, fee: 1 }
  const add = entry('more', { type: 'buy', positionId: 'stock', price: 60_000, qty: 2, fee: 2, reason: '실적 개선' })
  const half = { ...sale, qty: 2, price: 60_000, fee: 3 }
  const initial = [broker, first, add]
  assert.equal(replay(initial).positions[0].avg, 55_000.75)
  const p = replay([...initial, half]).positions[0]
  assert.deepEqual([p.cost, p.avg, p.realized, p.invested], [110_001, 55_000.5, 9_995, 220_003])
  assert.deepEqual(p.plan, plan)
  const final = [...initial, half, { ...half, id: 'exit' }]
  const closed = replay(final)
  assert.deepEqual(closed.positions.map(p => [p.status, p.cost, p.qty, p.realized]), [['closed', 0, 0, 19_991]])
  assert.equal(closed.accounts[0].cash, broker.cash + 19_991)
  assert.throws(() => replay([...final, { ...sale, id: 'late' }]), /진행 중/)
  assert.deepEqual(replay([...final, { ...stock, id: 'return' }]).positions.map(p => p.status), ['closed', 'open'])
  assert.equal(soldCost({ cost: 9_007_199_254_740_991, qty: 4 }, 3), 6_755_399_441_055_743)
})

test('시세는 종목별로 공유하고 계획과 계좌는 분리한다', () => {
  const second = { ...stock, accountId: 'other', id: 'second', name: '솔빛', plan: { ...plan, stop: 40_000 } }
  const book = replay([broker, stock, { ...broker, id: 'other' }, second, prices])
  assert.deepEqual(book.positions.map(p => threshold(p, book.quotes.get(p.key), 2)), ['stop', 'inside'])
  assert.equal(keyFor('', '  On ETF '), keyFor('', 'on etf'))
  assert.throws(() => replay([broker, stock, { ...stock, id: 'duplicate', name: '솔빛' }]), /이미 등록/)
  assert.throws(() => replay([broker, stock, prices, { ...prices, id: 'older', quotes: [{ ...quote, at: 0 }] }]), /최근 시세/)
})

test('시세 만료와 기준 도달, 이익 보호를 위한 기준 변경을 구분한다', () => {
  const p = replay([broker, stock]).positions[0]
  assert.equal(threshold(p, undefined, 1), 'missing')
  assert.equal(threshold(p, quote, 900_000), 'stop')
  assert.equal(threshold(p, quote, 900_001), 'stale')
  assert.equal(threshold(p, { ...quote, source: 'delayed' }, 2), 'stale')
  assert.equal(threshold(p, { ...quote, source: 'demo' }, 900_001), 'stop')
  assert.equal(threshold(p, { ...quote, price: 62_000 }, 2), 'goal')
  assert.equal(threshold(p, { ...quote, price: 61_999 }, 2), 'inside')
  const revised = entry('raise', { type: 'plan', positionId: 'stock', plan: { ...plan, stop: 54_000 }, reason: '이익 보호' })
  const after = replay([broker, stock, revised]).positions[0]
  assert.equal(threshold(after, { ...quote, price: 53_000 }, 2), 'stop')
  assert.deepEqual(after.events, [stock, revised])
})

test('관심 종목을 최초 매수할 때 계획을 채우고 분할 단계를 한 번만 체결한다', () => {
  const watch = { ...stock, mode: 'watch', price: 0, qty: 0, plan: { ...blank, idea: '관심' } }
  const stage = { id: 'step', qty: 5, side: 'buy' as const, price: 48_000, done: false }
  const buy = entry('buy', {
    type: 'buy', positionId: stock.id, qty: 4, price: 48_500, fee: 100, reason: '진입',
    plan: { ...plan, stages: [stage] }, stageId: stage.id,
  })
  assert.throws(() => replay([broker, watch, { ...buy, plan: undefined }]), /손절가/)
  const entries = [broker, watch, buy]
  const book = replay(entries)
  assert.equal(book.positions[0].status, 'open')
  assert.equal(book.positions[0].plan.stages[0].done, true)
  assert.equal(book.accounts[0].cash, broker.cash - 194_100)
  assert.equal(stage.done, false)
  assert.throws(() => replay([...entries, { ...buy, id: 'again', plan: undefined }]), /단계/)
  assert.throws(() => replay([...entries, entry('new', { type: 'plan', positionId: stock.id, plan, reason: '수정' })]), /단계/)
})

test('계좌 보관은 보유분과 잔액이 없을 때만 허용하고 후속 입금을 차단한다', () => {
  const empty = { ...broker, cash: 0 }
  const archive = entry('archive', { type: 'archive', accountId: 'broker' })
  assert.throws(() => replay([broker, archive]), /잔액/)
  assert.throws(() => replay([empty, { ...stock, mode: 'existing' }, archive]), /보유 종목/)
  assert.equal(replay([empty, archive]).accounts[0].archived, true)
  assert.throws(() => replay([empty, archive, bank, transfer]), /보관/)
})

test('손상된 백업, 연결 오류, 중복 또는 불가능한 매매를 거부한다', () => {
  const invalid: unknown[] = [
    null, {}, [null], [broker, broker], [{ ...bank, name: 1 }], [{ ...bank, cash: -1 }],
    [{ ...bank, cash: Number.MAX_SAFE_INTEGER }, broker], [{ ...bank, extra: 'unknown' }],
    [broker, { ...stock, qty: 1.000000001 }], [broker, { ...stock, qty: Number.MAX_SAFE_INTEGER }],
    [broker, { ...stock, plan: { ...plan, review: '2026-02-29' } }],
    [broker, { ...stock, plan: { ...plan, stages: [null] } }],
    [broker, { ...stock, plan: { ...plan, idea: ' ' } }],
    [broker, { ...stock, plan: { ...plan, goal: 50_001 }, fee: 20 }],
    [broker, { ...stock, code: 'abcd' }], [bank, { ...stock, accountId: 'bank' }],
    [{ ...broker, cash: 999_999 }, stock], [broker, stock, { ...sale, qty: 21 }],
    [broker, stock, { ...sale, fee: 400_000 }], [stock], [broker, sale], [prices],
    [broker, stock, { ...prices, quotes: [{ ...quote, price: '100' }] }],
    [broker, stock, { ...prices, quotes: [quote, quote] }],
    [broker, stock, { ...prices, quotes: [{ ...quote, source: 'unsupported' }] }],
  ]
  for (const value of invalid) assert.throws(() => replay(value), /[가-힣]/)
})
