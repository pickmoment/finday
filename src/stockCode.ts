import type { Currency } from './types.ts'

export function normalizeStockCode(value: string): string {
  return value.trim().normalize('NFKC').toUpperCase()
}

export function isStockCode(code: string, currency: Currency): boolean {
  return (currency === 'KRW' ? /^[A-Z0-9]{6}$/ : /^[A-Z0-9][A-Z0-9.-]{0,14}$/).test(code)
}

export function isForeignTicker(code: string): boolean {
  return /[A-Z]/.test(code) && isStockCode(code, 'USD') && !isStockCode(code, 'KRW')
}
