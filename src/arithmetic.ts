export function calculate(expression: string): number {
  const source = expression.replace(/\s/g, '').replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-')
  const tokens = source.match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[()+*/-]/gi) ?? []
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
    const value = Number(token)
    if (!Number.isFinite(value)) throw new Error('수식을 확인해 주세요.')
    return value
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
