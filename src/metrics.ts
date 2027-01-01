import type { Book, Currency, JournalEntry, Position } from './types.ts'
import { keyFor, soldCost, threshold, tradeGross } from './ledger.ts'
import { toKrw } from './money.ts'
import { addQuantity, shareAmount } from './quantity.ts'

export type Month = {
  month: number
  total: number
  initial: number
  net: number
  boundaryTransfer: number
  adjustment: number
  transferDifference: number
  settlementDifference: number
  rounding: number
  realized: number
  unrealizedChange: number
  missing: number
  excludedChange: number
  change: number
}

function monthNumber(at: number) {
  const date = new Date(at)
  return date.getFullYear() * 12 + date.getMonth()
}

export function analysisScope(book: Book, ids: readonly string[]): Book {
  if (!ids.length || book.accounts.every(account => ids.includes(account.id))) return book
  const selected = new Set(ids)
  const accounts = book.accounts.filter(account => selected.has(account.id))
  const positions = book.positions.filter(position => selected.has(position.accountId))
  const positionIds = new Set(positions.map(position => position.id))
  const keys = new Set(positions.map(position => position.key))
  const currencies = new Set([...accounts.flatMap(account => [...account.balances.keys()]), ...positions.map(position => position.currency)])
  const journal = book.journal.flatMap<JournalEntry>(event => {
    switch (event.type) {
      case 'account': return selected.has(event.id) ? [event] : []
      case 'transfer': return selected.has(event.accountId) || selected.has(event.to!) ? [event] : []
      case 'rate': return currencies.has(event.currency) ? [event] : []
      case 'quotes': {
        const quotes = event.quotes.filter(quote => keys.has(quote.key))
        return quotes.length ? [{ ...event, quotes }] : []
      }
      default:
        if ('positionId' in event) return positionIds.has(event.positionId) ? [event] : []
        if ('accountId' in event) return selected.has(event.accountId) ? [event] : []
        return []
    }
  })
  // Use the projected journal so revisions and moved notes keep their original trade dates.
  return { ...book, accounts, positions, journal, movements: book.movements.filter(m => selected.has(m.accountId)) }
}

/** Use the last available security quote at each month end, but a single FX basis across months. */
export function monthlyAssets(book: Book): Month[] {
  const buckets = new Map<number, { events: JournalEntry[]; prices: Map<string, number> }>()
  function bucket(at: number) {
    const month = monthNumber(at)
    if (!buckets.has(month)) buckets.set(month, { events: [], prices: new Map() })
    return buckets.get(month)!
  }
  for (const e of book.journal) {
    if (e.type === 'quotes') {
      for (const q of e.quotes) bucket(q.at).prices.set(q.key, q.price)
    } else if (e.type !== 'editAmount' && e.type !== 'editInvestment' && e.type !== 'moveInvestment') bucket(e.at).events.push(e)
  }
  const currencies = new Map(book.accounts.map(a => [a.id, a.currency]))
  const deltas = new Map<string, { cash: number; flow: number }>()
  for (const m of book.movements) {
    const c = m.currency
    const delta = deltas.get(m.event.id) ?? { cash: 0, flow: 0 }
    // Balance differences telescope to the rounded account total. Cash flows are
    // valued separately, including each leg of a cross-currency transfer.
    delta.cash += toKrw(m.after, c, book.rates) - toKrw(m.before, c, book.rates)
    delta.flow += toKrw(m.after - m.before, c, book.rates)
    deltas.set(m.event.id, delta)
  }
  const holdings = new Map<string, Pick<Position, 'key' | 'qty' | 'cost' | 'currency' | 'realized'>>()
  const prices = new Map<string, number>()
  const rows: Month[] = []
  let cash = 0, previousTotal = 0, previousUnrealized = 0, previousExcluded = 0

  for (const [month, { events, prices: updates }] of [...buckets].sort(([a], [b]) => a - b)) {
    for (const [key, price] of updates) prices.set(key, price)
    // A late manual quote can refer to a time before the first account existed.
    if (!rows.length && !events.some(e => e.type === 'account')) continue
    let initial = 0, net = 0, boundaryTransfer = 0, adjustment = 0, realized = 0, transferDifference = 0, settlementDifference = 0
    for (const e of events) {
      const delta = deltas.get(e.id)
      cash += delta?.cash ?? 0
      switch (e.type) {
        case 'account': case 'addCurrency': initial += delta!.flow; break
        case 'deposit': case 'withdraw': net += delta!.flow; break
        case 'adjust': case 'reverse': adjustment += delta!.flow; break
        case 'transfer':
          if (currencies.has(e.accountId) && currencies.has(e.to!)) transferDifference += delta!.flow
          else boundaryTransfer += delta!.flow
          break
        case 'open': {
          const currency = e.currency ?? currencies.get(e.accountId)!
          const cost = tradeGross(e) + e.fee
          if (e.settlement !== undefined) settlementDifference += delta!.flow + toKrw(cost, currency, book.rates)
          holdings.set(e.id, { key: keyFor(e.code, e.name, currency), qty: e.qty, cost, currency, realized: 0 })
          if (e.mode === 'existing') initial += toKrw(cost, currency, book.rates)
          break
        }
        case 'buy': {
          const p = holdings.get(e.positionId)!
          p.qty = addQuantity(p.qty, e.qty)
          const cost = tradeGross(e) + e.fee
          p.cost += cost
          if (e.settlement !== undefined) settlementDifference += delta!.flow + toKrw(cost, p.currency, book.rates)
          break
        }
        case 'sell': {
          const p = holdings.get(e.positionId)!
          const basis = soldCost(p, e.qty, e.saleCurrency)
          p.qty = addQuantity(p.qty, -e.qty)
          p.cost -= basis
          const before = toKrw(p.realized, p.currency, book.rates)
          const proceeds = tradeGross(e) - e.fee
          p.realized += proceeds - basis
          if (e.settlement !== undefined) settlementDifference += delta!.flow - toKrw(proceeds, p.currency, book.rates)
          realized += toKrw(p.realized, p.currency, book.rates) - before
          if (!p.qty) holdings.delete(e.positionId)
          break
        }
      }
    }
    let total = cash, unrealized = 0, missing = 0, excluded = 0
    for (const p of holdings.values()) {
      if (!p.qty) continue
      const price = prices.get(p.key)
      const basis = toKrw(p.cost, p.currency, book.rates)
      if (price === undefined) {
        missing++
        excluded += basis
      } else {
        const market = toKrw(shareAmount(price, p.qty), p.currency, book.rates)
        total += market
        unrealized += market - basis
      }
    }
    const change = total - previousTotal
    const unrealizedChange = unrealized - previousUnrealized
    const excludedChange = previousExcluded - excluded
    const rounding = change - initial - net - boundaryTransfer - adjustment - transferDifference - settlementDifference - realized - unrealizedChange - excludedChange
    const row = { month, total, initial, net, boundaryTransfer, adjustment, realized, missing, change,
      unrealizedChange, excludedChange, transferDifference, settlementDifference, rounding }
    if (!Object.values(row).every(Number.isSafeInteger)) throw new RangeError('월별 환산 금액이 너무 큽니다.')
    rows.push(row)
    previousTotal = total
    previousUnrealized = unrealized
    previousExcluded = excluded
  }
  return rows
}

function calendarDay(at: number) {
  const d = new Date(at)
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
}

type Allocation = { id: string; name: string; cash: number; market: number; currency?: Currency; code?: string }

export function performance(book: Book, now = Date.now()) {
  let realized = 0, unrealized = 0, cost = 0, value = 0, missing = 0, stale = 0
  let wins = 0, losses = 0, gains = 0, lost = 0, days = 0, closed = 0
  const gainRates: number[] = [], lossRates: number[] = []
  let stopped = 0, targeted = 0, inside = 0
  const risks: { position: Position; downside: number }[] = []
  const instruments = new Map<string, Allocation>()
  const accounts = new Map<string, Allocation>(book.accounts.map(account => [account.id, {
    id: account.id, name: account.name, cash: 0, market: 0,
  }]))
  const currencies = new Map<Currency, Allocation>()
  function byCurrency(currency: Currency) {
    let row = currencies.get(currency)
    if (!row) {
      row = { id: currency, name: currency, cash: 0, market: 0 }
      currencies.set(currency, row)
    }
    return row
  }

  let cash = 0
  for (const account of book.accounts) {
    for (const [currency, balance] of account.balances) {
      const amount = toKrw(balance, currency, book.rates)
      cash += amount
      accounts.get(account.id)!.cash += amount
      byCurrency(currency).cash += amount
    }
  }
  for (const p of book.positions) {
    const profit = toKrw(p.realized, p.currency, book.rates)
    realized += profit
    let start: number | undefined
    let plan = p.plan
    for (const e of p.events) {
      if (e.type === 'open') {
        plan = e.plan
        if (e.mode !== 'watch') start = e.at
      } else if (e.type === 'buy') {
        start ??= e.at
        if (e.plan) plan = e.plan
      } else if (e.type === 'plan') plan = e.plan
      else if (e.type === 'sell' && plan.stop) {
        if (e.price <= plan.stop) stopped++
        else if (e.price >= plan.goal) targeted++
        else inside++
      }
    }
    if (p.status === 'closed') {
      closed++
      days += calendarDay(p.events.at(-1)!.at) - calendarDay(start!)
      if (p.realized > 0) { wins++; gains += profit }
      if (p.realized < 0) { losses++; lost += profit }
      if (p.invested && p.realized) {
        const group = p.realized > 0 ? gainRates : lossRates
        group.push(p.realized / p.invested)
      }
    }
    if (p.status !== 'open') continue
    const quote = book.quotes.get(p.key)
    if (!quote) { missing++; continue }
    if (threshold(p, quote, now) === 'stale') stale++
    const marketAmount = shareAmount(quote.price, p.qty)
    const market = toKrw(marketAmount, p.currency, book.rates)
    const basis = toKrw(p.cost, p.currency, book.rates)
    value += market
    cost += basis
    unrealized += market - basis
    const instrument = instruments.get(p.key) ?? { id: p.key, name: p.name, code: p.code, currency: p.currency, cash: 0, market: 0 }
    instrument.market += market
    instruments.set(p.key, instrument)
    accounts.get(p.accountId)!.market += market
    byCurrency(p.currency).market += market
    if (p.plan.stop) risks.push({ position: p, downside: toKrw(Math.max(0, marketAmount - shareAmount(p.plan.stop, p.qty)), p.currency, book.rates) })
  }
  const byValue = (a: Allocation, b: Allocation) => (b.cash + b.market) - (a.cash + a.market)
  const byInstrument = [...instruments.values()].sort(byValue)
  const largest = value ? { name: byInstrument[0].name, value: byInstrument[0].market } : undefined
  const mean = (items: number[]) => items.length ? items.reduce((a, b) => a + b, 0) / items.length : null
  return {
    realized, unrealized, value, cost, missing, stale, largest, cash, total: cash + value,
    allocations: { byInstrument, byAccount: [...accounts.values()].sort(byValue), byCurrency: [...currencies.values()].sort(byValue) },
    risks: risks.sort((a, b) => b.downside - a.downside),
    downside: risks.reduce((sum, r) => sum + r.downside, 0),
    closed, wins, losses, stopped, targeted, inside,
    winRate: closed ? wins / closed : null,
    avgWin: wins ? gains / wins : null, avgLoss: losses ? lost / losses : null,
    avgGainRate: mean(gainRates), avgLossRate: mean(lossRates),
    avgDays: closed ? days / closed : null,
  }
}
