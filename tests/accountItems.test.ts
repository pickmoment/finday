import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountItems, sumAccountItems } from '../src/accountItems.ts'
import { demoEntries } from '../src/demo.ts'
import { keyFor, replay } from '../src/ledger.ts'
import { valuation } from '../src/money.ts'
import type { Entry } from '../src/types.ts'

test('계좌별 항목 합계는 시세가 있는 보유분과 통화별 잔액을 원화로 합산한다', () => {
  const book = replay(demoEntries())
  const groups = accountItems(book)
  const items = groups.flatMap(group => group.items)
  const holdings = items.filter(item => item.kind === 'holding')
  const { cash, value, missing, total } = valuation(book)
  assert.deepEqual(sumAccountItems(items), { cash, holdings: value, missing, total })
  assert.deepEqual(holdings.map(item => item.name).sort(), ['나루금융', '모아테크', '솔빛전자', '온결 200', '한결에너지'].sort())
  assert.equal(sumAccountItems(groups[1].items).total, 2920000)
})

test('선택한 외화 잔액과 보유분을 항목별로 반올림하고 선택한 미입력 시세만 센다', () => {
  const local = { at: 1, recordedAt: 1 }
  const position: Omit<Extract<Entry, { type: 'open' }>, 'id' | 'name' | 'code'> = {
    ...local, type: 'open', accountId: 'broker', mode: 'existing', currency: 'USD', qty: 1, price: 1, fee: 0,
    plan: { idea: '', review: '', stop: 0, goal: 0, stages: [] },
  }
  const entries: Entry[] = [
    { ...local, id: 'broker', type: 'account', name: '증권', kind: 'broker', cash: 100, additional: [{ currency: 'USD', cash: 1, rate: 1050 }] },
    { ...position, id: 'quoted', name: '시세 있음', code: 'ABC' },
    { ...position, id: 'missing', name: '시세 없음', code: 'XYZ' },
    { ...local, id: 'quotes', type: 'quotes', quotes: [{ key: keyFor('ABC', '', 'USD'), price: 1, source: 'manual', at: 1 }] },
  ]
  const [{ items }] = accountItems(replay(entries))
  assert.deepEqual(sumAccountItems(items), { cash: 111, holdings: 11, missing: 1, total: 122 })
  const [krw, usd, quoted, missing] = items
  assert.equal(krw.currency, 'KRW')
  assert.deepEqual([usd.amount, usd.krw, quoted.amount, quoted.krw, missing.amount], [1, 11, 1, 11, null])
  assert.deepEqual(sumAccountItems([usd, quoted]), { cash: 11, holdings: 11, missing: 0, total: 22 })
  assert.deepEqual(sumAccountItems([missing]), { cash: 0, holdings: 0, missing: 1, total: 0 })
  assert.deepEqual(sumAccountItems([]), { cash: 0, holdings: 0, missing: 0, total: 0 })
})
