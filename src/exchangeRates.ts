import { requestJson } from './feed.ts'
import { currencyNames, validRate } from './money.ts'
import type { Currency } from './types.ts'

const ratesUrl = 'https://api.frankfurter.dev/v2/rates'
const day = (time: number) => new Date(time).toISOString().slice(0, 10)

export function supportsAutomaticRate(currency: Currency) {
  return currency === 'USD' || currency === 'JPY'
}

export async function resolveRate(currency: Currency, input: string, fetcher: typeof fetch = fetch, now = Date.now()) {
  if (input.trim() || !supportsAutomaticRate(currency)) {
    const rate = Number(input)
    if (!validRate(rate)) throw new Error('환율은 0보다 큰 값으로 소수점 여섯째 자리까지 입력해 주세요.')
    return rate
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8_000)
  try {
    const today = day(now)
    const previousWeek = day(now - 7 * 86_400_000)
    const data = await requestJson(`${ratesUrl}?base=${currency}&quotes=KRW&from=${previousWeek}&to=${today}`, controller.signal, fetcher)
    let latest: { date: string; rate: number } | undefined
    if (Array.isArray(data)) for (const row of data) {
      if (!row || row.base !== currency || row.quote !== 'KRW' || typeof row.rate !== 'number' ||
          typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
          row.date < previousWeek || row.date > today || (latest && row.date <= latest.date)) continue
      const rate = Math.round(row.rate * 1e6) / 1e6
      if (validRate(rate)) latest = { date: row.date, rate }
    }
    if (latest) return latest.rate
  } catch {
    // A manual rate remains available when the reference rate cannot be retrieved.
  } finally {
    clearTimeout(timer)
  }
  throw new Error(`최신 ${currencyNames[currency]} 환율을 가져오지 못했어요. 다시 시도하거나 기준 환율을 직접 입력해 주세요.`)
}
