import type { Book, Quote } from './types.ts'
import { keyFor } from './ledger.ts'
import { isCurrency, parseAmount } from './money.ts'

export function publicFeedUrl(input: string) {
  let url: URL
  try { url = new URL(input.trim()) }
  catch { throw new Error('공개 JSON 파일의 HTTPS 주소를 입력해 주세요.') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('로그인 정보, 쿼리 문자열과 해시가 없는 공개 HTTPS 주소를 입력해 주세요.')
  }
  return url.href
}

export function trackedCodes(book: Book) {
  const activeAccounts = new Set(book.accounts.filter(a => !a.archived).map(a => a.id))
  const codes = book.positions.filter(p => activeAccounts.has(p.accountId) && p.status !== 'closed' && p.code).map(p => p.key)
  return new Set(codes)
}

function quoteTime(value: unknown) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : NaN
  if (typeof value !== 'string') return NaN
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value)
  if (!match) return NaN
  const date = new Date(match[1] + 'T00:00:00Z')
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) return NaN
  return Date.parse(value)
}

export function readFeed(payload: unknown, codes: ReadonlySet<string>, previous: ReadonlyMap<string, Quote>, now: number) {
  if (!payload || typeof payload !== 'object' || !('quotes' in payload) || !Array.isArray(payload.quotes)) throw new Error('시세 파일에 quotes 목록이 필요해요.')
  const candidates = new Map<string, Quote>()
  const seen = new Set<string>()
  for (const row of payload.quotes) {
    if (!row || typeof row !== 'object' || typeof row.code !== 'string') continue
    const currency=row.currency===undefined?'KRW':row.currency
    if(!isCurrency(currency) || !/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(row.code)) continue
    const key=keyFor(row.code,'',currency)
    if(!codes.has(key)) continue
    if (seen.has(key)) { candidates.delete(key); continue }
    seen.add(key)
    const at = quoteTime(row.at)
    const price=typeof row.price==='number' ? parseAmount(String(row.price),currency) : NaN
    if (!Number.isFinite(at) || at < 0 || at > now || !Number.isSafeInteger(price) || price <= 0) continue
    if (row.delayed !== undefined && typeof row.delayed !== 'boolean') continue
    candidates.set(key, { key, price, at, source: row.delayed ? 'delayed' : 'auto' })
  }
  const quotes: Quote[] = []
  const verified = new Map<string, number>()
  for (const [key, next] of candidates) {
    const last = previous.get(key)
    if (last && (next.at < last.at || (next.at === last.at && next.price !== last.price))) continue
    verified.set(key, next.at)
    if (!last || next.at > last.at || ((last.source === 'auto' || last.source === 'delayed') && next.source !== last.source)) quotes.push(next)
  }
  return { quotes, verified }
}

export async function requestFeed(input: string, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<unknown> {
  return requestJson(publicFeedUrl(input), signal, fetcher)
}

export async function requestJson(url: string, signal: AbortSignal, fetcher: typeof fetch, allowMissing = false): Promise<unknown> {
  const response = await fetcher(url, {
    method: 'GET', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer',
    redirect: 'error', cache: 'no-store', signal, headers: { Accept: 'application/json' },
  })
  if (allowMissing && response.status === 404) return { data: [] }
  if (!response.ok) throw new Error('시세 서버가 요청을 처리하지 못했어요. HTTP ' + response.status)
  try { return await response.json() }
  catch { throw new Error('시세 서버의 응답을 JSON 형식으로 읽을 수 없어요.') }
}
