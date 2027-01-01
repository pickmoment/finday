import { calculate } from './arithmetic.ts'

export const sheetColumns = ['A', 'B', 'C', 'D'] as const
export const sheetRows = 10
export const sheetCellCount = sheetRows * sheetColumns.length
export const sheetEntryLength = 120

export type SheetResult = { value: number | string | null; error?: never } | { value: null; error: string }

export function sheetAddress(index: number): string {
  return sheetColumns[index % sheetColumns.length] + String(Math.floor(index / sheetColumns.length) + 1)
}

function sheetIndex(address: string): number {
  const column = sheetColumns.findIndex(letter => letter === address[0].toUpperCase())
  const row = Number(address.slice(1))
  if (column < 0 || !Number.isInteger(row) || row < 1 || row > sheetRows) throw new Error(`셀 주소가 범위를 벗어났어요. (${address})`)
  return (row - 1) * sheetColumns.length + column
}

function literal(text: string): number | string {
  if (/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
    const value = Number(text.replaceAll(',', ''))
    if (Number.isFinite(value)) return value
  }
  return text
}

export function evaluateSheet(entries: readonly string[]): SheetResult[] {
  const results = new Map<number, SheetResult>()
  const evaluating = new Set<number>()
  const width = sheetColumns.length

  function resolve(index: number): SheetResult {
    const cached = results.get(index)
    if (cached) return cached
    if (evaluating.has(index)) throw new Error(`순환 참조가 있어요. ${sheetAddress(index)} 셀을 확인해 주세요.`)
    evaluating.add(index)
    let result: SheetResult
    try {
      const text = entries[index]?.trim() ?? ''
      const value = text.startsWith('=') ? calculate(text.slice(1), { read: address => read(sheetIndex(address)), range })
        : text ? literal(text) : null
      result = { value }
    } catch (failure) {
      result = { value: null, error: failure instanceof Error ? failure.message : '수식을 확인해 주세요.' }
    } finally {
      evaluating.delete(index)
    }
    results.set(index, result)
    return result
  }

  function read(index: number) {
    const result = resolve(index)
    if (result.error !== undefined) throw new Error(result.error)
    return result.value
  }

  function range(from: string, to: string) {
    const first = sheetIndex(from), last = sheetIndex(to)
    const [top, bottom] = [Math.floor(first / width), Math.floor(last / width)].sort((a, b) => a - b)
    const [left, right] = [first % width, last % width].sort((a, b) => a - b)
    const values = []
    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) values.push(read(row * width + column))
    }
    return values
  }

  return Array.from({ length: sheetCellCount }, (_, index) => resolve(index))
}
