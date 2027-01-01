import { toKrw } from './money.ts'
import { shareAmount } from './quantity.ts'
import type { Book, Currency } from './types.ts'

export type AccountItem = {
  id: string
  kind: 'cash' | 'holding'
  name: string
  currency: Currency
  code?: string
} & ({ amount: number; krw: number } | { amount: null; krw: null })

export function accountItems(book: Book) {
  const groups = book.accounts.map(account => {
    const name = account.kind === 'broker' ? '예수금' : '현금 잔액'
    const items: AccountItem[] = [...account.balances].map(([currency, amount]) => ({
      id: `cash/${account.id}/${currency}`,
      kind: 'cash',
      name: `${currency} ${name}`,
      currency,
      amount,
      krw: toKrw(amount, currency, book.rates),
    }))
    return { account, items }
  })
  const byAccount = new Map(groups.map(group => [group.account.id, group.items]))
  for (const position of book.positions) {
    if (position.status !== 'open') continue
    const { id, name, currency, code } = position
    const quote = book.quotes.get(position.key)
    const amount = quote ? shareAmount(quote.price, position.qty) : null
    const value = amount === null ? { amount: null, krw: null } : { amount, krw: toKrw(amount, currency, book.rates) }
    byAccount.get(position.accountId)?.push({ id: `holding/${id}`, kind: 'holding', name, currency, code, ...value })
  }
  return groups
}

export function sumAccountItems(items: AccountItem[]) {
  let cash = 0
  let holdings = 0
  let missing = 0
  for (const item of items) {
    if (item.krw === null) missing++
    else if (item.kind === 'cash') cash += item.krw
    else holdings += item.krw
  }
  return { cash, holdings, missing, total: cash + holdings }
}
