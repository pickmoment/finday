import { createContext, useContext, useState, type PropsWithChildren } from 'react'
import { Calculator as CalculatorIcon, Delete, X } from 'lucide-react'
import { calculate } from './arithmetic'
import './calculator.css'

type CalculatorState = {
  open: boolean
  toggle: () => void
  expression: string
  output: string
  error: boolean
  change: (expression: string) => void
  evaluate: () => void
}

const CalculatorContext = createContext<CalculatorState | null>(null)
const keys = ['C', '(', ')', '⌫', '7', '8', '9', '÷', '4', '5', '6', '×', '1', '2', '3', '−', '0', '.', '=', '+']

export function CalculatorProvider({ children }: PropsWithChildren) {
  const [open, setOpen] = useState(false)
  const [expression, setExpression] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState(false)

  function change(value: string) {
    setExpression(value.slice(0, 120))
    setOutput('')
    setError(false)
  }

  function evaluate() {
    if (!expression.trim()) return
    try {
      setOutput(String(calculate(expression)))
      setError(false)
    } catch (failure) {
      setOutput(failure instanceof Error ? failure.message : '수식을 확인해 주세요.')
      setError(true)
    }
  }

  return <CalculatorContext.Provider value={{ open, toggle: () => setOpen(value => !value), expression, output, error, change, evaluate }}>
    {children}
  </CalculatorContext.Provider>
}

export function CalculatorButton() {
  const state = useContext(CalculatorContext)
  if (!state) return null
  return <button type="button" className="icon-btn calculator-toggle" title="계산기" aria-label="계산기"
    aria-expanded={state.open} onClick={state.toggle}><CalculatorIcon size={20} aria-hidden="true" /></button>
}

export function CalculatorPanel() {
  const state = useContext(CalculatorContext)
  if (!state?.open) return null
  const { expression, output, error, change, evaluate, toggle } = state

  function press(key: string) {
    if (key === '=') evaluate()
    else if (key === 'C') change('')
    else if (key === '⌫') change(expression.slice(0, -1))
    else if (output && !error) change('÷×−+'.includes(key) ? output + key : key)
    else change(expression + key)
  }

  return <aside className="card calculator-panel" aria-label="계산기">
    <div className="calculator-heading"><h2>계산기</h2><button className="icon-btn" aria-label="계산기 닫기" type="button" onClick={toggle}><X size={17} aria-hidden="true" /></button></div>
    <input type="text" inputMode="decimal" autoComplete="off" spellCheck={false} maxLength={120} aria-label="수식" placeholder="0"
      value={expression} onChange={event => change(event.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); evaluate() }
      }} />
    <output className={error ? 'calculator-error' : undefined} aria-label="계산 결과">{output}</output>
    <div className="calculator-keys">
      {keys.map(key => <button type="button" key={key} onClick={() => press(key)} data-equals={key === '=' || undefined}
        aria-label={key === 'C' ? '모두 지우기' : key === '⌫' ? '한 글자 지우기' : undefined}>
        {key === '⌫' ? <Delete size={17} aria-hidden="true" /> : key}
      </button>)}
    </div>
  </aside>
}
