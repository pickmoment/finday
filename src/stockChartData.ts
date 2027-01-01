import type { Currency } from './types.ts'
import { parseAmount, scale } from './money.ts'

export type ChartFrequency = 'day' | 'week' | 'month'
export type StockCandle = {
  day: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

const tradingDates = {
  KRW: new Intl.DateTimeFormat('en', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }),
  USD: new Intl.DateTimeFormat('en', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }),
}

export function supportsStockChart(currency: Currency): currency is keyof typeof tradingDates {
  return currency === 'KRW' || currency === 'USD'
}

export function chartPriceToMinor(price: number, currency: Currency) {
  if (!Number.isFinite(price) || price <= 0) return
  const display = price.toLocaleString('en-US', {
    useGrouping: false, maximumFractionDigits: scale(currency) === 1 ? 0 : 2,
  })
  const minor = parseAmount(display, currency)
  if (Number.isSafeInteger(minor) && minor > 0) return minor
}

export function readStockCandles(payload: unknown, currency: keyof typeof tradingDates, now = Date.now()): StockCandle[] {
  const invalid = () => new Error('Alpha Square의 캔들 응답 형식을 확인해 주세요.')
  if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) throw invalid()

  let previous = ''
  return payload.data.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== 6) throw invalid()
    const [at, open, high, low, close, volume] = row
    if (!Number.isSafeInteger(at) || at <= 0 || at > now ||
        ![open, high, low, close].every(price => typeof price === 'number' && Number.isFinite(price) && price > 0) ||
        high < Math.max(open, close) || low > Math.min(open, close) ||
        (volume !== null && (!Number.isFinite(volume) || volume < 0))) throw invalid()

    const date = tradingDates[currency].formatToParts(at)
    const day = ['year', 'month', 'day'].map(part => date.find(field => field.type === part)?.value).join('-')
    if (day <= previous) throw invalid()
    previous = day
    return { day, open, high, low, close, volume }
  })
}

export function addChartIndicators(candles: StockCandle[]) {
  let sum20 = 0, sum60 = 0
  let averageGain = 0, averageLoss = 0
  const rsiPeriod = 14
  return candles.map((candle, index) => {
    sum20 += candle.close - (candles[index - 20]?.close ?? 0)
    sum60 += candle.close - (candles[index - 60]?.close ?? 0)
    if (index > 0) {
      const change = candle.close - candles[index - 1].close
      const weight = Math.min(index, rsiPeriod)
      // Start with the first 14 changes, then use Wilder's smoothing.
      averageGain += (Math.max(change, 0) - averageGain) / weight
      averageLoss += (Math.max(-change, 0) - averageLoss) / weight
    }
    return { ...candle,
      sma20: index >= 19 ? sum20 / 20 : undefined,
      sma60: index >= 59 ? sum60 / 60 : undefined,
      rsi: index >= rsiPeriod ? averageGain + averageLoss === 0
        ? 50 : (100 * averageGain) / (averageGain + averageLoss) : undefined,
    }
  })
}

export function chartRangeStart(candles: StockCandle[], months: number) {
  const last = candles.at(-1)
  if (!last) return 0
  const date = new Date(last.day)
  const day = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() - months)
  const monthEnd = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(day, monthEnd))
  const cutoff = date.toISOString().slice(0, 10)
  return candles.findIndex(candle => candle.day >= cutoff)
}
