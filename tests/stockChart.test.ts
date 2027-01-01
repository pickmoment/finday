import test from 'node:test'
import assert from 'node:assert/strict'
import { requestStockChart, mycorsUrl } from '../src/mycors.ts'
import { addChartIndicators, chartPriceToMinor, chartRangeStart, readStockCandles, type StockCandle } from '../src/stockChartData.ts'

const seoul = Date.parse('2026-12-29T15:00:00Z')
const newYork = Date.parse('2026-12-01T05:00:00Z')
const checkAt = Date.parse('2027-01-01T00:00:00Z')

test('일봉·주봉·월봉은 정확한 종목과 시장으로 완료 봉을 요청한다', async () => {
  const cases = [
    { code: '005930', currency: 'KRW', freq: 'day', id: 1014, market: 'kospi', time: Date.parse('2024-12-29T15:00:00Z'), day: '2024-12-30' },
    { code: '005930', currency: 'KRW', freq: 'week', id: 1014, market: 'kospi', time: Date.parse('2024-12-29T15:00:00Z'), day: '2024-12-30' },
    { code: 'AAPL', currency: 'USD', freq: 'month', id: 3549, market: 'nasdaq', time: Date.parse('2024-12-01T05:00:00Z'), day: '2024-12-01' },
  ] as const
  const signal = new AbortController().signal
  for (const { code, currency, freq, id, market, time, day } of cases) {
    const candles = await requestStockChart(code, currency, freq, signal, async (input, init) => {
      const url = new URL(String(input))
      assert.equal(url.origin + '/', mycorsUrl)
      assert.equal(init?.credentials, 'omit')
      assert.equal(init?.signal, signal)
      if (url.pathname.endsWith('/details')) {
        assert.deepEqual([...url.searchParams], [['code', code]])
        return Response.json({ [code]: { code, currency, id, market, type: 'stock' } })
      }
      assert.equal(url.pathname, '/alpha-square/data/v3/prices/candles/' + id)
      assert.deepEqual([...url.searchParams], [
        ['freq', freq], ['limit', '400'], ['include_current_candle', 'false'],
        ...(currency === 'KRW' ? [['kr-stock-exchange', 'UNIFIED']] : []),
      ])
      return Response.json({ data: [[time, 100.125, 108, 98, 102, null]] })
    })
    assert.deepEqual(candles, [{ day, open: 100.125, high: 108, low: 98, close: 102, volume: null }])
  }
  await assert.rejects(requestStockChart('AAPL', 'JPY', 'day', signal, async () => {
    assert.fail('지원하지 않는 통화는 요청하지 않는다')
  }), /종목 코드/)
})

test('거래소 날짜, 장중과 과거 시각, OHLC와 거래량을 검증한다', () => {
  const row = [seoul, 100, 108, 98, 102, 1200]
  assert.equal(readStockCandles({ data: [row] }, 'KRW', checkAt)[0].day, '2026-12-30')
  assert.equal(readStockCandles({ data: [row] }, 'USD', checkAt)[0].day, '2026-12-29')
  assert.equal(readStockCandles({ data: [[newYork, ...row.slice(1)]] }, 'USD', checkAt)[0].day, '2026-12-01')
  assert.deepEqual(readStockCandles({ data: [] }, 'KRW', checkAt), [])
  for (const data of [null, [row, row], [[checkAt + 1, ...row.slice(1)]], [[seoul, 100, 99, 98, 102, 1200]],
    [[seoul, 100, 108, 98, 102, -1]], [[seoul, 100, 108, 98, 102, '1200']]]) {
    assert.throws(() => readStockCandles({ data }, 'KRW', checkAt), /응답 형식/)
  }
})

function candle(close: number, day = '2026-12-30'): StockCandle {
  return { day, open: close, high: close, low: close, close, volume: null }
}

test('이동평균은 지정한 봉 수부터, RSI는 14개 가격 변동 확보 후 계산한다', () => {
  const candles = Array.from({ length: 61 }, (_, index) => candle(index + 100))
  const values = addChartIndicators(candles)
  assert.equal(values[18].sma20, undefined)
  assert.equal(values[19].sma20, 109.5)
  assert.equal(values[58].sma60, undefined)
  assert.equal(values[59].sma60, 129.5)
  assert.equal(values[60].sma60, 130.5)
  assert.equal(values[13].rsi, undefined)
  assert.equal(values[14].rsi, 100)
  assert.equal(addChartIndicators(Array.from({ length: 15 }, () => candle(100)))[14].rsi, 50)
  const reversal = addChartIndicators([...candles.slice(0, 15), candle(100)])
  assert.ok(Math.abs(reversal[15].rsi! - 100 * 13 / 27) < 1e-9)
})

test('월말에서 한 달 전 범위는 해당 월의 마지막 날짜까지 포함한다', () => {
  const candles = ['2026-02-27', '2026-02-28', '2026-03-02', '2026-03-31'].map(day => candle(100, day))
  assert.equal(chartRangeStart(candles, 1), 1)
  assert.equal(chartRangeStart(candles, 3), 0)
})

test('과거 봉의 소수 가격을 계획 입력에서 사용하는 원 또는 센트 단위로 반올림한다', () => {
  assert.equal(chartPriceToMinor(40999.5, 'KRW'), 41000)
  assert.equal(chartPriceToMinor(1.005, 'USD'), 101)
  assert.equal(chartPriceToMinor(352.3449, 'USD'), 35234)
  assert.equal(chartPriceToMinor(0.0049, 'USD'), undefined)
  assert.equal(chartPriceToMinor(Infinity, 'USD'), undefined)
  assert.equal(chartPriceToMinor(Number.MAX_SAFE_INTEGER, 'USD'), undefined)
})
