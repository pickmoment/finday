export type Currency = 'KRW'|'USD'|'JPY'|'EUR'|'CNY'|'HKD'|'GBP'|'CAD'|'AUD'|'SGD'|'CHF'|'TWD'
// Monetary amounts use integer minor units. Quantities use shares, including fractions.
// Rates use KRW per 1 major unit.
export type Stage = { id: string; side: 'buy'|'sell'; price: number; qty: number; done: boolean }
export type Plan = { idea: string; stop: number; goal: number; review: string; stages: Stage[]; invalidation?: string }
// Epoch milliseconds for timestamps. review is YYYY-MM-DD (local date) or ''.
// Unset plan for imported holdings: stop=goal=0. No code means identify by name.
export type Quote = { key: string; price: number; at: number; source: 'manual'|'demo'|'auto'|'delayed' }
export type OpeningBalance = { currency: Currency; cash: number; rate?: number }
export type TradeCorrection = { qty: number; price: number; fee: number; settlement?: number; settlementCurrency?: Currency }
export type Action =
  | { type: 'account'; name: string; kind: 'cash'|'broker'; cash: number; accountNumber?: string; currency?: Currency; rate?: number; additional?: OpeningBalance[] }
  | ({ type: 'addCurrency'; accountId: string } & OpeningBalance)
  | { type: 'editAccount'; accountId: string; name: string; accountNumber: string; kind?: Account['kind']; unitChange?: { from: Currency; to: Currency; rate?: number } }
  | { type: 'rate'; currency: Currency; rate: number }
  | { type: 'deposit'|'withdraw'|'adjust'|'transfer'|'reverse'; accountId: string; amount: number; reason: string; currency?: Currency; to?: string; toCurrency?: Currency; ref?: string; received?: number }
  | { type: 'editAmount'; ref: string; currency: Currency; amount: number; toCurrency?: Currency; received?: number }
  | { type: 'editInvestment'; ref: string; currency: Currency; trade?: TradeCorrection; reason?: string; plan?: Plan }
  | { type: 'deleteInvestment'; positionId: string }
  | { type: 'moveInvestment'; positionId: string; fromAccountId: string; accountId: string }
  | { type: 'archive'; accountId: string }
  // Omitted currency follows account unit corrections. Settlement is the net
  // debit/credit in settlementCurrency minor units (defaulting to the primary balance).
  | { type: 'open'; accountId: string; name: string; code: string; mode: 'existing'|'buy'|'watch'; qty: number; price: number; fee: number; plan: Plan; currency?: Currency; rate?: number; settlement?: number; settlementCurrency?: Currency }
  | { type: 'buy'|'sell'; positionId: string; qty: number; price: number; fee: number; reason: string; stageId?: string; plan?: Plan; settlement?: number; settlementCurrency?: Currency }
  | { type: 'plan'; positionId: string; plan: Plan; reason: string }
  | { type: 'hold'; positionId: string; reason: string }
  | { type: 'quotes'; quotes: Quote[] }
// adjust.amount = new target cash, reverse.amount = 0 and ref = original adjustment event id
export type Entry = Action & { id: string; at: number; recordedAt: number; observed?: number }
// cash reads the primary balance only. All balances are stored in their own minor units.
export type Account = { id: string; name: string; kind: 'cash'|'broker'; readonly cash: number; balances: Map<Currency, number>; archived: boolean; accountNumber: string; currency: Currency }
export type Movement = { event: Entry; accountId: string; currency: Currency; before: number; after: number; reason: string; editedAt?: number }
export type Position = {
  id: string; accountId: string; name: string; code: string; key: string; currency: Currency
  status: 'watch'|'open'|'closed'; qty: number; cost: number; avg: number; realized: number
  plan: Plan; events: JournalEntry[]; invested: number // sum of all buys incl fees and initial existing basis
}
// Derived for display and analysis only. Backups always store original entries.
export type JournalEntry = Entry & { saleCurrency?: Currency; investmentEditedAt?: number; syntheticSettlement?: boolean; gross?: number }
export type Book = { accounts: Account[]; positions: Position[]; movements: Movement[]; quotes: Map<string, Quote>; rates: Map<Currency,{rate:number;at:number}>; journal: JournalEntry[] }
export type Commit = (action: Action, at?: number) => Promise<void>
export type InvestmentRoute = { mode: 'new'|'existing'|'watch' } | { mode: 'detail'|'chart'|'buy'|'sell'|'plan'|'hold'|'delete'|'move'; id: string; stageId?: string } | { mode: 'edit'; id: string; entryId: string }
export type AccountRoute = { mode: 'account'|'addCurrency'|'exchange'|'editAmount'|'editAccount'|'rate'|'deposit'|'withdraw'|'transfer'|'adjust'|'reverse'|'archive'; id?: string; ref?: string; kind?: Account['kind']; currency?: Currency }
