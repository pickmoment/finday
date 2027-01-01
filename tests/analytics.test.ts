import assert from 'node:assert/strict'
import { test } from 'node:test'
import { demoEntries } from '../src/demo.ts'
import { keyFor, replay } from '../src/ledger.ts'
import { analysisScope, monthlyAssets, performance } from '../src/metrics.ts'
import { allocationTargets, projectAssets } from '../src/planningMath.ts'
import type { Action, Entry, Plan } from '../src/types.ts'

const day = (month: number, date = 1) => new Date(2026, month - 1, date, 12).getTime()
function entry(id: string, at: number, action: Action): Entry {
  return { id, at, recordedAt: at, ...action }
}
const plan: Plan = { idea: '실적 개선', stop: 90, goal: 120, review: '', stages: [] }
const account = entry('a', day(1), { type: 'account', name: '증권', kind: 'broker', cash: 1_000 })
const holding = entry('p', day(1), {
  type: 'open', accountId: 'a', name: '솔빛', code: '123456', mode: 'existing', price: 100, qty: 5, fee: 0, plan,
})

test('각 달의 변동 합계와 최신 자산이 실제 예시 원장과 일치한다', () => {
  const at = day(12, 28)
  const entries = demoEntries(at)
  const book = replay(entries)
  const rows = monthlyAssets(book)
  for (const r of rows) {
    assert.equal(r.change, r.initial + r.net + r.adjustment + r.realized + r.unrealizedChange + r.excludedChange)
  }
  assert.equal(rows.reduce((sum, r) => sum + r.net, 0), 4_700_000)
  assert.equal(rows.reduce((sum, r) => sum + r.adjustment, 0), -130_000)
  assert.equal(rows.at(-1)!.total, 36_592_000)
  const stats = performance(book, at)
  assert.deepEqual([stats.realized, stats.unrealized, stats.downside], [550_000, 622_000, 2_302_000])
  assert.deepEqual([stats.closed, stats.winRate, stats.avgWin, stats.avgLoss, stats.avgDays], [1, 1, 550_000, null, 33])
  assert.deepEqual([stats.stopped, stats.targeted, stats.inside], [0, 1, 0])
})

test('시세가 없는 원가와 뒤늦게 입력한 시세를 구분하고 과거 월에 미래 가격을 쓰지 않는다', () => {
  const entries = [
    account, holding,
    entry('feb', day(3), { type: 'quotes', quotes: [{ key: '123456', price: 110, at: day(2), source: 'manual' }] }),
    entry('mar', day(3), { type: 'quotes', quotes: [{ key: '123456', price: 95, at: day(3), source: 'manual' }] }),
    entry('partial', day(3), { type: 'sell', positionId: 'p', reason: '일부 정리', qty: 2, price: 91, fee: 2 }),
  ]
  const book = replay(entries)
  const [jan, feb, mar] = monthlyAssets(book)
  assert.deepEqual([jan.total, jan.initial, jan.missing, jan.excludedChange], [1_000, 1_500, 1, -500])
  assert.deepEqual([feb.total, feb.excludedChange, feb.unrealizedChange], [1_550, 500, 50])
  assert.deepEqual([mar.total, mar.realized, mar.unrealizedChange], [1_465, -20, -65])
  const stats = performance(book, day(4))
  assert.deepEqual([stats.stale, stats.realized, stats.unrealized, stats.winRate], [1, -20, -15, null])
})

test('이체를 순입출금에서 제외하고 조정과 정정은 해당 월에만 반영한다', () => {
  const entries = [
    account, entry('b', day(1), { type: 'account', kind: 'cash', name: '생활비', cash: 500 }),
    entry('move', day(2), { type: 'transfer', accountId: 'a', to: 'b', amount: 500, reason: '' }),
    entry('diff', day(2), { type: 'adjust', accountId: 'b', amount: 1_500, reason: '확인' }),
    entry('fix', day(3), { type: 'reverse', accountId: 'b', amount: 0, ref: 'diff', reason: '오류' }),
    entry('cash', day(3), { type: 'withdraw', accountId: 'a', amount: 100, reason: '' }),
  ]
  const rows = monthlyAssets(replay(entries))
  assert.deepEqual(rows.map(r => [r.total, r.adjustment, r.net]), [[1_500, 0, 0], [2_000, 500, 0], [1_400, -500, -100]])
})

test('계좌 등록보다 이른 기준가를 사용해도 등록 전 월을 만들지 않는다', () => {
  const old = +new Date(2025, 11, 31, 12)
  const entries = [account, holding,
    entry('old', day(1), { type: 'quotes', quotes: [{ key: '123456', price: 110, at: old, source: 'manual' }] }),
  ]
  const rows = monthlyAssets(replay(entries))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].total, 1_550)
})

test('관심 종목의 실제 매수일부터 보유 기간을 세고 매도 당시 기준을 사용한다', () => {
  const entries = [
    account, holding,
    entry('watch', day(1), { type: 'open', mode: 'watch', accountId: 'a', name: '둘', code: '', price: 0, qty: 0, fee: 0, plan }),
    entry('buy', day(2), { type: 'buy', positionId: 'watch', qty: 1, price: 100, fee: 0, reason: '매수' }),
    entry('new', day(2), { type: 'plan', positionId: 'watch', plan: { ...plan, stop: 96 }, reason: '변경' }),
    entry('exit', day(2, 11), { type: 'sell', positionId: 'watch', qty: 1, price: 95, fee: 1, reason: '손절' }),
  ]
  const stats = performance(replay(entries))
  assert.deepEqual([stats.avgDays, stats.avgLoss, stats.winRate, stats.stopped], [10, -6, 0, 1])
  assert.deepEqual([stats.missing, stats.risks.length, stats.largest], [1, 0, undefined])
})

test('동일 종목의 계좌별 평가액을 합산하고 계좌별 손절가로 추가 하락액을 계산한다', () => {
  const entries: Entry[] = [
    account, holding,
    entry('b', day(1), { type: 'account', kind: 'broker', name: '두 번째', cash: 0 }),
    entry('q', day(1), { type: 'open', mode: 'existing', accountId: 'b', name: '솔빛', code: '123456',
      qty: 10, price: 80, fee: 0, plan: { ...plan, stop: 110 } }),
    entry('price', day(1), { type: 'quotes', quotes: [{ key: '123456', price: 100, at: day(1), source: 'manual' }] }),
  ]
  const stats = performance(replay(entries), day(1))
  assert.deepEqual(stats.largest, { name: '솔빛', value: 1_500 })
  assert.deepEqual(stats.risks.map(r => r.downside), [50, 0])
})

const usd = entry('usd', day(1), {
  type: 'account', name: '달러 증권', kind: 'broker', cash: 10_000, currency: 'USD', rate: 1_300,
})
const fx = entry('rate', day(3), { type: 'rate', currency: 'USD', rate: 1_350 })

test('최신 환율로 과거 월도 환산하고 외화 이체 차액과 반올림을 투자손익에서 분리한다', () => {
  const entries = [
    account, usd,
    entry('move', day(2), { type: 'transfer', accountId: 'usd', to: 'a', amount: 100, received: 1_320, reason: '환전' }),
    entry('cent1', day(2), { type: 'deposit', accountId: 'usd', amount: 1, reason: '' }),
    entry('cent2', day(2), { type: 'deposit', accountId: 'usd', amount: 1, reason: '' }),
    fx,
  ]
  const book = replay(entries)
  const [jan, feb, mar] = monthlyAssets(book)
  assert.deepEqual([jan.initial, jan.total], [136_000, 136_000])
  assert.deepEqual([feb.net, feb.transferDifference, feb.rounding, feb.change], [28, -30, -1, -3])
  assert.deepEqual([feb.realized, feb.unrealizedChange, mar.change], [0, 0, 0])
  assert.equal(mar.total, 135_997)
  assert.equal(mar.total, performance(book).total)
})

test('통화가 다른 같은 코드의 시세를 분리하고 부분 매도 및 손절가 위험을 원화로 계산한다', () => {
  const entries = [
    account, usd, holding,
    entry('foreign', day(1), { type: 'open', mode: 'existing', accountId: 'usd', name: '달러 종목',
      code: '123456', qty: 5, price: 100, fee: 0, plan }),
    entry('prices', day(2), { type: 'quotes', quotes: [
      { key: '123456', price: 115, at: day(2), source: 'manual' },
      { key: keyFor('123456', '달러 종목', 'USD'), price: 110, at: day(2), source: 'manual' },
    ] }),
    fx,
    entry('sell', day(3), { type: 'sell', positionId: 'foreign', qty: 2, price: 130, fee: 10, reason: '일부 매도' }),
  ]
  const book = replay(entries)
  const [jan, feb, mar] = monthlyAssets(book)
  assert.deepEqual([jan.initial, jan.excludedChange, jan.missing], [143_250, -7_250, 2])
  assert.deepEqual([feb.excludedChange, feb.unrealizedChange], [7_250, 750])
  assert.deepEqual([mar.realized, mar.unrealizedChange, mar.total], [675, -270, 144_405])
  const stats = performance(book, day(3))
  assert.deepEqual([stats.value, stats.cost, stats.unrealized, stats.realized], [5_030, 4_550, 480, 675])
  assert.deepEqual(stats.largest, { name: '달러 종목', value: 4_455 })
  assert.deepEqual([stats.downside, stats.total], [935, mar.total])
})

test('달러와 엔화 매매의 승률과 평균 수익률은 환산 반올림 전 원통화로 계산한다', () => {
  const entries = [
    usd,
    entry('yen', day(1), { type: 'account', name: '엔화', kind: 'broker', cash: 500, currency: 'JPY', rate: 9.5 }),
    entry('us', day(1), { type: 'open', mode: 'buy', accountId: 'usd', name: '미국', code: 'US',
      qty: 1, price: 3, fee: 0, plan: { ...plan, stop: 1, goal: 4 } }),
    entry('jp', day(1), { type: 'open', mode: 'buy', accountId: 'yen', name: '일본', code: 'JP',
      qty: 1, price: 100, fee: 0, plan }),
    entry('gain', day(2), { type: 'sell', positionId: 'us', qty: 1, price: 4, fee: 0, reason: '익절' }),
    entry('loss', day(2), { type: 'sell', positionId: 'jp', qty: 1, price: 90, fee: 1, reason: '손절' }),
    fx,
  ]
  const book = replay(entries)
  const stats = performance(book)
  assert.deepEqual([stats.winRate, stats.avgWin, stats.avgLoss], [0.5, 14, -105])
  assert.deepEqual([stats.avgGainRate, stats.avgLossRate], [1 / 3, -0.11])
  assert.equal(stats.realized, -91)
  assert.equal(monthlyAssets(book).at(-1)!.total, stats.total)
})

test('원화 반올림 후 평가액이 0이면 집중도를 계산하지 않는다', () => {
  const entries = [
    entry('tiny', day(1), { type: 'account', name: '대만', kind: 'broker', currency: 'TWD', rate: 41, cash: 0 }),
    entry('holding', day(1), { type: 'open', mode: 'existing', accountId: 'tiny', name: '소액', code: '',
      price: 1, qty: 1, fee: 0, plan: { ...plan, stop: 0, goal: 0 } }),
    entry('small', day(1), { type: 'quotes', quotes: [
      { key: keyFor('', '소액', 'TWD'), price: 1, at: day(1), source: 'manual' },
    ] }),
  ]
  const stats = performance(replay(entries), day(1))
  assert.deepEqual([stats.total, stats.value, stats.missing, stats.largest], [0, 0, 0, undefined])
})

test('선택한 계좌의 외부 이체와 내부 환전 차액을 구분하고 관련 기록만 집계한다', () => {
  const entries = [
    account, usd, holding,
    entry('other', day(1), { type: 'account', kind: 'broker', name: '다른 계좌', cash: 20_000 }),
    entry('other-note', day(1), { type: 'open', mode: 'existing', accountId: 'other', name: '다른 종목',
      code: '111111', qty: 10, price: 100, fee: 0, plan }),
    entry('shared-note', day(1), { type: 'open', mode: 'existing', accountId: 'usd', name: '솔빛', code: '123456',
      currency: 'KRW', qty: 2, price: 100, fee: 0, plan }),
    entry('outside-in', day(2), { type: 'transfer', accountId: 'other', to: 'a', amount: 500, reason: '' }),
    entry('outside-out', day(2), { type: 'transfer', accountId: 'a', to: 'other', amount: 100, reason: '' }),
    entry('inside', day(2), { type: 'transfer', accountId: 'usd', to: 'a', amount: 100, received: 1_280, reason: '' }),
    entry('price', day(2), { type: 'quotes', quotes: [{ key: '123456', price: 120, at: day(2), source: 'manual' }] }),
    entry('other-price', day(4), { type: 'quotes', quotes: [{ key: '111111', price: 110, at: day(4), source: 'manual' }] }),
    entry('other-sale', day(4), { type: 'sell', positionId: 'other-note', qty: 10, price: 110, fee: 0, reason: '일부 정리' }),
  ]
  const book = replay(entries)
  const scope = analysisScope(book, ['a', 'usd'])
  const rows = monthlyAssets(scope)
  assert.equal(rows.length, 2)
  const [jan, feb] = rows
  assert.deepEqual([jan.missing, jan.total, feb.net, feb.boundaryTransfer, feb.transferDifference], [2, 131_000, 0, 400, -20])
  assert.deepEqual([feb.total, feb.change, feb.rounding], [132_220, 1_220, 0])
  const stats = performance(scope, day(2))
  assert.deepEqual([stats.total, stats.cash, stats.value, stats.closed], [feb.total, 131_380, 840, 0])
  assert.deepEqual(stats.allocations.byInstrument.map(r => [r.id, r.market]), [['123456', 840]])
  assert.deepEqual(stats.allocations.byAccount.map(r => [r.id, r.cash, r.market]), [['usd', 128_700, 240], ['a', 2_680, 600]])
  assert.deepEqual(stats.allocations.byCurrency.map(r => [r.id, r.cash, r.market]), [['USD', 128_700, 0], ['KRW', 2_680, 840]])
  const [, one] = monthlyAssets(analysisScope(book, ['a']))
  assert.deepEqual([one.total, one.net, one.boundaryTransfer, one.transferDifference], [3_280, 0, 1_680, 0])
  const [, all] = monthlyAssets(book)
  assert.deepEqual([all.boundaryTransfer, all.transferDifference], [0, -20])
})

test('현금 목표와 종목당 한도를 원 단위로 비교한다', () => {
  const instruments = [{ id: 'p', name: '종목', market: 30 }]
  const targets = allocationTargets(100, 20, 2_500, 2_900, instruments)
  assert.deepEqual(targets.cash, { target: 25, difference: -5 })
  assert.deepEqual(targets.aboveLimit.map(({ excess }) => excess), [1])
  assert.equal(allocationTargets(100, 20, 0, 3_000, instruments).aboveLimit.length, 0)
})

test('목표 시뮬레이션은 월말 납입을 반영하고 필요한 월 납입액을 올림한다', () => {
  assert.deepEqual(projectAssets(1_000, 100, 12, 0, 2_201), {
    projected: 2_200, principal: 2_200, required: 101, gap: -1,
  })
  assert.deepEqual(projectAssets(1_000, 100, 2, 1.01 ** 12 - 1, 1_222), {
    projected: 1_221, principal: 1_200, required: 101, gap: -1,
  })
  assert.equal(projectAssets(1_000, 0, 12, -0.2, 500)?.required, 0)
  assert.equal(projectAssets(Number.MAX_SAFE_INTEGER, 0, 12, 0.2), null)
})
