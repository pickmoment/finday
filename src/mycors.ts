import { readFeed, requestJson } from './feed.ts'
import { keyFor } from './ledger.ts'

export const mycorsUrl = 'https://mycors.moongux.workers.dev/'
const api = mycorsUrl + 'alpha-square/'
const domestic = new Set(['kospi', 'kosdaq', 'konex'])
const us = new Set(['nasdaq', 'nyse', 'nysearca', 'nyseamerican', 'amex', 'bats'])
const usdPrice = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 2 })

type Row = Record<string, unknown>
async function rows(path: string, signal: AbortSignal, fetcher: typeof fetch): Promise<Row[]> {
  const payload = await requestJson(api + path, signal, fetcher, true)
  if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) {
    throw Error('mycors 시세 응답 형식을 확인할 수 없어요.')
  }
  return payload.data.filter(row => row && typeof row === 'object')
}

function instrument({ code, market, ko_name }: Row) {
  if (typeof market !== 'string' || typeof code !== 'string') return
  const currency = domestic.has(market) ? 'KRW' : us.has(market) ? 'USD' : undefined
  if (!currency || !(currency === 'KRW' ? /^[A-Z0-9]{6}$/ : /^[A-Z0-9][A-Z0-9.-]{0,14}$/).test(code)) return
  const name = typeof ko_name === 'string' && ko_name.trim() ? ko_name.trim() : code
  return { key: keyFor(code, '', currency), currency, code, name, market } as const
}
export type Instrument = NonNullable<ReturnType<typeof instrument>>

function mycorsCodes(keys: ReadonlySet<string>) {
  const codes = new Set<string>()
  for (const key of keys) {
    if (/^[A-Z0-9]{6}$/.test(key)) codes.add(key)
    else if (/^USD:[A-Z0-9][A-Z0-9.-]{0,14}$/.test(key)) codes.add(key.slice(4))
  }
  return [...codes]
}

async function batch(codes: string[], signal: AbortSignal, fetcher: typeof fetch) {
  const data = await rows('quotes?' + new URLSearchParams({ codes: codes.join(',') }), signal, fetcher)
  return data.flatMap(row => {
    const stock = instrument(row)
    if (!stock || !codes.includes(stock.code) || typeof row.dt !== 'number' || row.dt <= 0) return []
    // close is the regular-session price, even when dt refers to an extended session.
    const delayed = row.trading_session !== 'regular' || row.delayed === true
    const price = stock.currency === 'USD' && typeof row.close === 'number'
      ? Number(usdPrice.format(row.close)) : row.close
    return [{ ...stock, price, at: row.dt, delayed, previous: row.prev_close }]
  })
}

export async function requestMycors(keys: ReadonlySet<string>, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const codes = mycorsCodes(keys)
  if (!codes.length) throw Error('국내 종목 코드(KRW) 또는 미국 티커(USD)를 등록해 주세요.')
  const quotes: Awaited<ReturnType<typeof batch>> = []
  let failed = 0
  for (let i = 0; i < codes.length; i += 30) {
    signal.throwIfAborted()
    try {
      quotes.push(...await batch(codes.slice(i, i + 30), signal, fetcher))
    } catch (error) {
      if (signal.aborted || codes.length <= 30) throw error
      failed++
    }
  }
  if (failed && !quotes.length) throw Error('mycors에서 시세를 불러오지 못했어요. 다시 시도해 주세요.')
  // A live tick can arrive just ahead of the device clock. Keep its exact timestamp.
  const now = Date.now()
  const wait = quotes.reduce((ms, { at }) => at <= now + 1000 ? Math.max(ms, at - now) : ms, 0)
  if (wait > 0) {
    await new Promise(resolve => setTimeout(resolve, wait + 1))
    signal.throwIfAborted()
  }
  return { quotes, failed }
}

export async function searchInstruments(query: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const q = query.trim()
  if (!q || q.length > 40) throw Error('종목명이나 코드를 40자 이내로 입력해 주세요.')
  const matches = await rows('search?' + new URLSearchParams({ q, limit: '12' }), signal, fetcher)
  const stocks = new Map<string, Instrument>()
  for (const match of matches) {
    const stock = instrument(match)
    if (stock) stocks.set(stock.key, stock)
  }
  return [...stocks.values()]
}

export async function searchMycors(query: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const stocks = await searchInstruments(query, signal, fetcher)
  if (!stocks.length) return []
  const keys = new Set(stocks.map(stock => stock.key))
  const payload = await requestMycors(keys, signal, fetcher)
  const { quotes } = readFeed(payload, keys, new Map(), Date.now())
  return stocks.map(stock => {
    const quote = quotes.find(item => item.key === stock.key)
    const row = payload.quotes.find(item => item.key === stock.key)
    const change = quote && typeof row?.previous === 'number' && row.previous > 0 && typeof row.price === 'number'
      ? row.price / row.previous - 1 : undefined
    return { ...stock, quote, change }
  })
}
