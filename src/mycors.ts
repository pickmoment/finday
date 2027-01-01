import { readFeed, requestJson } from './feed.ts'
import { keyFor } from './ledger.ts'
import { isStockCode } from './stockCode.ts'
import { readStockCandles, supportsStockChart, type ChartFrequency } from './stockChartData.ts'
import type { Currency } from './types.ts'

export const mycorsUrl = 'https://mycors.moongux.workers.dev/'
const api = mycorsUrl + 'alpha-square/'
const domestic = new Set(['kospi', 'kosdaq', 'konex'])
const us = new Set(['nasdaq', 'nyse', 'nysearca', 'nyseamerican', 'amex', 'bats'])
const usdPrice = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 2 })
const batchSize = 100
const detailConcurrency = 6

export function isMycorsUrl(url: string) {
  return url === mycorsUrl || url === api || url === api.slice(0, -1)
}

function isRow(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function instrument(value: unknown) {
  if (!isRow(value)) return
  const { id, code, market, ko_name, en_name } = value
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 2147483647) return
  if (typeof market !== 'string' || typeof code !== 'string') return
  if (value.is_alive === false || value.is_disabled === true || (value.type != null && value.type !== 'stock')) return
  const currency = domestic.has(market) ? 'KRW' : us.has(market) ? 'USD' : undefined
  if (!currency || (value.currency != null && value.currency !== currency)) return
  if (!(currency === 'KRW' ? /^[A-Z0-9]{6}$/ : /^[A-Z0-9][A-Z0-9.-]{0,14}$/).test(code)) return
  const name = [ko_name, en_name].find((s): s is string => typeof s === 'string' && !!s.trim())?.trim() || code
  return { id, key: keyFor(code, '', currency), currency, code, name, market } as const
}
export type Instrument = NonNullable<ReturnType<typeof instrument>>

// Only cache public code-to-ID mappings. Each quote still comes from current-candle.
const caches = new WeakMap<typeof fetch, Map<string, { stock: Instrument; expires: number }>>()
function instruments(fetcher: typeof fetch) {
  let cache = caches.get(fetcher)
  if (!cache) {
    cache = new Map()
    caches.set(fetcher, cache)
  }
  return cache
}

export async function searchInstruments(query: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const keyword = query.trim()
  if (!keyword || keyword.length > 40) throw Error('종목명이나 코드를 40자 이내로 입력해 주세요.')
  const params = new URLSearchParams({ keyword, types: 'stock' })
  const payload = await requestJson(api + 'data/v2/stock/stocks?' + params, signal, fetcher)
  if (!isRow(payload) || !Array.isArray(payload.data)) throw Error('mycors 종목 검색 응답 형식을 확인할 수 없어요.')
  const stocks = new Map<string, Instrument>()
  for (const match of payload.data) {
    const stock = instrument(match)
    if (stock && !stocks.has(stock.key)) stocks.set(stock.key, stock)
  }
  const results = [...stocks.values()].slice(0, 12)
  const cache = instruments(fetcher)
  for (const stock of results) cache.set(stock.code, { stock, expires: Date.now() + 600_000 })
  return results
}

function mycorsCodes(keys: ReadonlySet<string>) {
  const codes = new Set<string>()
  for (const key of keys) {
    if (/^[A-Z0-9]{6}$/.test(key)) codes.add(key)
    else if (/^USD:[A-Z0-9][A-Z0-9.-]{0,14}$/.test(key)) codes.add(key.slice(4))
  }
  return [...codes]
}

async function lookup(code: string, signal: AbortSignal, fetcher: typeof fetch) {
  const cache = instruments(fetcher)
  const hit = cache.get(code)
  if (hit && hit.expires > Date.now()) return hit.stock
  const payload = await requestJson(api + 'data/v2/stock/details?' + new URLSearchParams({ code }), signal, fetcher)
  if (!isRow(payload) || 'error' in payload) throw Error('mycors 종목 정보 응답 형식을 확인할 수 없어요.')
  const stock = instrument(payload[code])
  if (!stock || stock.code !== code) return
  cache.set(code, { stock, expires: Date.now() + 3_600_000 })
  return stock
}

export async function requestStockChart(code: string, currency: Currency, freq: ChartFrequency, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  signal.throwIfAborted()
  if (!supportsStockChart(currency) || !isStockCode(code, currency)) {
    throw Error('국내 종목 코드(KRW) 또는 미국 티커(USD)를 등록해 주세요.')
  }
  const stock = await lookup(code, signal, fetcher)
  if (stock?.currency !== currency) throw Error('Alpha Square에서 이 거래 통화의 종목을 찾을 수 없어요.')
  const params = new URLSearchParams({ freq, limit: '400', include_current_candle: 'false' })
  if (currency === 'KRW') params.set('kr-stock-exchange', 'UNIFIED')
  const payload = await requestJson(api + `data/v3/prices/candles/${stock.id}?` + params, signal, fetcher)
  return readStockCandles(payload, currency)
}

async function batch(stocks: Instrument[], signal: AbortSignal, fetcher: typeof fetch) {
  const params = new URLSearchParams()
  for (const stock of stocks) params.append('stock-id', String(stock.id))
  params.set('kr-stock-exchange', 'UNIFIED')
  const data = await requestJson(api + 'data/v3/prices/current-candle?' + params, signal, fetcher)
  if (!isRow(data) || 'error' in data) throw Error('mycors 시세 응답 형식을 확인할 수 없어요.')
  return stocks.flatMap(stock => {
    const row = data[stock.id]
    if (!isRow(row) || row.stock_id !== stock.id || row.code !== stock.code) {
      instruments(fetcher).delete(stock.code)
      return []
    }
    if (typeof row.dt !== 'number' || row.dt <= 0 || typeof row.close !== 'number') return []
    // close is the regular-session price, even when dt refers to an extended session.
    const delayed = row.trading_session !== 'regular' || row.delayed === true
    const price = stock.currency === 'USD' ? Number(usdPrice.format(row.close)) : row.close
    return [{ ...stock, price, at: row.dt, delayed, previous: row.prev_close }]
  })
}

export async function requestMycors(keys: ReadonlySet<string>, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const codes = mycorsCodes(keys)
  if (!codes.length) throw Error('국내 종목 코드(KRW) 또는 미국 티커(USD)를 등록해 주세요.')
  const stocks: Instrument[] = []
  const failures: unknown[] = []
  // details accepts one code per request. Limit simultaneous lookups on a cold start.
  for (let i = 0; i < codes.length; i += detailConcurrency) {
    signal.throwIfAborted()
    const group = codes.slice(i, i + detailConcurrency)
    const results = await Promise.allSettled(group.map(code => lookup(code, signal, fetcher)))
    signal.throwIfAborted()
    for (const result of results) {
      if (result.status === 'rejected') failures.push(result.reason)
      else if (result.value && keys.has(result.value.key)) stocks.push(result.value)
    }
  }
  return currentPrices(stocks, signal, fetcher, failures)
}

async function currentPrices(stocks: Instrument[], signal: AbortSignal, fetcher: typeof fetch, failures: unknown[] = []) {
  const quotes: Awaited<ReturnType<typeof batch>> = []
  for (let i = 0; i < stocks.length; i += batchSize) {
    signal.throwIfAborted()
    try {
      quotes.push(...await batch(stocks.slice(i, i + batchSize), signal, fetcher))
    } catch (error) {
      if (signal.aborted) throw error
      failures.push(error)
    }
  }
  if (failures.length && !quotes.length) throw failures[0]
  // A live tick can arrive just ahead of the device clock. Keep its exact timestamp.
  const now = Date.now()
  const wait = quotes.reduce((ms, { at }) => at <= now + 1000 ? Math.max(ms, at - now) : ms, 0)
  if (wait > 0) {
    await new Promise(resolve => setTimeout(resolve, wait + 1))
    signal.throwIfAborted()
  }
  return { quotes, failed: failures.length }
}

export async function searchMycors(query: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const stocks = await searchInstruments(query, signal, fetcher)
  if (!stocks.length) return []
  const keys = new Set(stocks.map(stock => stock.key))
  const payload = await currentPrices(stocks, signal, fetcher)
  const { quotes } = readFeed(payload, keys, new Map(), Date.now())
  return stocks.map(stock => {
    const quote = quotes.find(item => item.key === stock.key)
    const row = payload.quotes.find(item => item.key === stock.key)
    const change = quote && typeof row?.previous === 'number' && row.previous > 0
      ? row.price / row.previous - 1 : undefined
    return { ...stock, quote, change }
  })
}
