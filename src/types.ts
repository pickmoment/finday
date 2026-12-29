export type Currency = 'KRW'|'USD'|'JPY'|'EUR'|'CNY'|'HKD'|'GBP'|'CAD'|'AUD'|'SGD'|'CHF'|'TWD'
// All monetary amounts use integer minor units. Rates use KRW per 1 major unit.
export type Stage = { id: string; side: 'buy'|'sell'; price: number; qty: number; done: boolean }
export type Plan = { idea: string; stop: number; goal: number; review: string; stages: Stage[]; invalidation?: string }
// Epoch milliseconds for timestamps. review is YYYY-MM-DD (local date) or ''.
// Unset plan for imported holdings: stop=goal=0. No code means identify by name.
export type Quote = { key: string; price: number; at: number; source: 'manual'|'demo'|'auto'|'delayed' }
export type Action =
  | { type: 'account'; name: string; kind: 'cash'|'broker'; cash: number; accountNumber?: string; currency?: Currency; rate?: number }
  | { type: 'editAccount'; accountId: string; name: string; accountNumber: string; unitChange?: { from: Currency; to: Currency; rate?: number } }
  | { type: 'rate'; currency: Currency; rate: number }
  | { type: 'deposit'|'withdraw'|'adjust'|'transfer'|'reverse'; accountId: string; amount: number; reason: string; to?: string; ref?: string; received?: number }
  | { type: 'archive'; accountId: string }
  // Omitted currency follows account unit corrections. Settlement is the net
  // debit/credit in account minor units, fixed when a cross-currency trade is saved.
  | { type: 'open'; accountId: string; name: string; code: string; mode: 'existing'|'buy'|'watch'; qty: number; price: number; fee: number; plan: Plan; currency?: Currency; rate?: number; settlement?: number }
  | { type: 'buy'|'sell'; positionId: string; qty: number; price: number; fee: number; reason: string; stageId?: string; plan?: Plan; settlement?: number }
  | { type: 'plan'; positionId: string; plan: Plan; reason: string }
  | { type: 'hold'; positionId: string; reason: string }
  | { type: 'quotes'; quotes: Quote[] }
// adjust.amount = new target cash, reverse.amount = 0 and ref = original adjustment event id
export type Entry = Action & { id: string; at: number; recordedAt: number; observed?: number }
export type Account = { id: string; name: string; kind: 'cash'|'broker'; cash: number; archived: boolean; accountNumber: string; currency: Currency }
export type Movement = { event: Entry; accountId: string; before: number; after: number; reason: string }
export type Position = {
  id: string; accountId: string; name: string; code: string; key: string; currency: Currency
  status: 'watch'|'open'|'closed'; qty: number; cost: number; avg: number; realized: number
  plan: Plan; events: Entry[]; invested: number // sum of all buys incl fees and initial existing basis
}
// Derived for display and analysis only. Backups always store original entries.
export type JournalEntry = Entry & { saleCurrency?: Currency }
export type Book = { accounts: Account[]; positions: Position[]; movements: Movement[]; quotes: Map<string, Quote>; rates: Map<Currency,{rate:number;at:number}>; journal: JournalEntry[] }
export type Commit = (action: Action, at?: number) => Promise<void>
export type InvestmentRoute = { mode: 'new'|'existing'|'watch' } | { mode: 'detail'|'buy'|'sell'|'plan'|'hold'; id: string; stageId?: string }
export type AccountRoute = { mode: 'account'|'editAccount'|'rate'|'deposit'|'withdraw'|'transfer'|'adjust'|'reverse'|'archive'; id?: string; ref?: string; kind?: Account['kind']; currency?: Currency }
