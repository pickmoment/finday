export function projectAssets(start: number, contribution: number, months: number, annualRate: number, goal?: number) {
  const logRate = Math.log1p(annualRate) / 12
  const growth = Math.exp(logRate * months)
  // Contributions are made at the end of each month.
  const factor = logRate === 0 ? months : Math.expm1(logRate * months) / Math.expm1(logRate)
  const projected = Math.round(start * growth + contribution * factor)
  const principal = start + contribution * months
  const required = goal === undefined ? null : Math.max(0, Math.ceil((goal - start * growth) / factor))
  if (![projected, principal, required ?? 0].every(Number.isSafeInteger)) return null
  return { projected, principal, required, gap: goal === undefined ? null : projected - goal }
}

export function allocationTargets(
  total: number, cash: number, cashWeightBps: number | null, positionLimitBps: number | null,
  instruments: { id: string; market: number; name: string; code?: string; currency?: string }[],
) {
  const targetCash = cashWeightBps === null ? null : Number((BigInt(total) * BigInt(cashWeightBps) + 5_000n) / 10_000n)
  const ceiling = positionLimitBps === null ? null : Number(BigInt(total) * BigInt(positionLimitBps) / 10_000n)
  return {
    cash: targetCash === null ? null : { target: targetCash, difference: cash - targetCash },
    aboveLimit: ceiling === null ? [] : instruments.flatMap(instrument => instrument.market > ceiling
      ? [{ ...instrument, excess: instrument.market - ceiling }]
      : []),
  }
}
