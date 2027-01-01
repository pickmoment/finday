type CellValue = number | string | null
type CellReferences = {
  read: (address: string) => CellValue
  range: (from: string, to: string) => CellValue[]
}

const cellAddress = /^[A-Z]+[1-9]\d*$/i
const functions: Record<string, (values: number[]) => number> = {
  SUM: values => values.reduce((total, value) => total + value, 0),
  AVERAGE: values => {
    if (!values.length) throw new Error('평균을 계산할 숫자가 없어요.')
    return functions.SUM(values) / values.length
  },
  MIN: values => values.length ? Math.min(...values) : 0,
  MAX: values => values.length ? Math.max(...values) : 0,
  COUNT: values => values.length,
}

export function calculate(expression: string, cells?: CellReferences): number {
  const source = expression.replace(/\s/g, '').replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-')
  const tokens = source.match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[A-Z][A-Z0-9]*|[(),:+*/-]/gi) ?? []
  if (tokens.join('') !== source || source.length > 120) throw new Error('수식을 확인해 주세요.')
  let i = 0

  function factor(): number {
    const token = tokens[i++]
    if (token === '-') return -factor()
    if (token === '+') return factor()
    if (token === '(') {
      const value = sum()
      if (tokens[i++] !== ')') throw new Error('괄호를 확인해 주세요.')
      return value
    }
    if (cells && cellAddress.test(token)) {
      const value = cells.read(token)
      if (typeof value === 'string') throw new Error('숫자가 아닌 셀을 계산에 사용했어요.')
      return value ?? 0
    }
    if (cells && tokens[i] === '(' && token && /^[A-Z]+$/i.test(token)) return aggregate(token, cells)
    const value = Number(token)
    if (!Number.isFinite(value)) throw new Error('수식을 확인해 주세요.')
    return value
  }

  function aggregate(name: string, references: CellReferences): number {
    const key = name.toUpperCase()
    if (!Object.hasOwn(functions, key)) throw new Error('지원하지 않는 함수예요.')
    i++ // Opening parenthesis
    const values: CellValue[] = []
    while (true) {
      const address = tokens[i]
      const next = tokens[i + 1]
      if (cellAddress.test(address) && next === ':') {
        const end = tokens[i + 2]
        if (!cellAddress.test(end)) throw new Error('셀 범위를 확인해 주세요.')
        values.push(...references.range(address, end))
        i += 3
      } else if (cellAddress.test(address) && (next === ',' || next === ')')) {
        values.push(references.read(address))
        i++
      } else {
        const value = sum()
        if (!Number.isFinite(value)) throw new Error('수식을 확인해 주세요.')
        values.push(value)
      }
      if (tokens[i] !== ',') break
      i++
    }
    if (tokens[i++] !== ')') throw new Error('괄호를 확인해 주세요.')
    return functions[key](values.filter((value): value is number => typeof value === 'number'))
  }

  function product(): number {
    let value = factor()
    while (tokens[i] === '*' || tokens[i] === '/') {
      const operator = tokens[i++]
      const right = factor()
      if (operator === '/' && right === 0) throw new Error('0으로 나눌 수 없어요.')
      value = operator === '*' ? value * right : value / right
    }
    return value
  }

  function sum(): number {
    let value = product()
    while (tokens[i] === '+' || tokens[i] === '-') {
      const operator = tokens[i++]
      const right = product()
      value = operator === '+' ? value + right : value - right
    }
    return value
  }

  const value = sum()
  if (i !== tokens.length || !Number.isFinite(value)) throw new Error('수식을 확인해 주세요.')
  return Number(value.toPrecision(15))
}
