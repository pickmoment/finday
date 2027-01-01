export const quantityDigits = 8
export const quantityScale = 10n ** BigInt(quantityDigits)

// Use decimal integers for arithmetic while keeping quantities numeric in backups.
function decimalUnits(text: string): bigint | undefined {
  const [whole, fraction = ''] = text.split('.')
  if (/[1-9]/.test(fraction.slice(quantityDigits))) return
  return BigInt(whole + fraction.slice(0, quantityDigits).padEnd(quantityDigits, '0'))
}

export function inputQuantity(qty: number): string {
  return qty > 0 && qty < 0.000001 ? qty.toFixed(quantityDigits).replace(/0+$/, '').replace(/\.$/, '') : String(qty)
}

export function quantityUnits(qty: number): bigint | undefined {
  if (!Number.isFinite(qty) || qty < 0 || qty > Number.MAX_SAFE_INTEGER) return
  const text = inputQuantity(qty)
  if (Number(text) === qty) return decimalUnits(text)
}

export function parseQuantity(text: string): number {
  if (!text) return 0
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text)) return NaN
  const qty = Number(text)
  const units = decimalUnits(text)
  return units !== undefined && quantityUnits(qty) === units ? qty : NaN
}

export function addQuantity(qty: number, change: number): number {
  const current = quantityUnits(qty)
  const delta = quantityUnits(Math.abs(change))
  if (current === undefined || delta === undefined) return NaN
  const units = current + (change < 0 ? -delta : delta)
  if (units < 0n) return NaN
  const fraction = String(units % quantityScale).padStart(quantityDigits, '0')
  const result = Number(`${units / quantityScale}.${fraction}`)
  return quantityUnits(result) === units ? result : NaN
}

export function shareAmount(price: number, qty: number): number {
  const units = quantityUnits(qty)
  if (!Number.isSafeInteger(price) || price < 0 || units === undefined) return NaN
  return Number((BigInt(price) * units + quantityScale / 2n) / quantityScale)
}
