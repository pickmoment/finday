import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent, PropsWithChildren } from 'react'
import { Calculator as CalculatorIcon, Delete, X } from 'lucide-react'
import { calculate } from './arithmetic'
import { CopyResult } from './CopyResult'
import { MiniSheet } from './CalculatorSheet'
import { sheetCellCount, sheetEntryLength } from './miniSheet'
import './calculator.css'

type Point = { x: number; y: number }
type Mode = 'basic' | 'sheet'

type CalculatorState = {
  open: boolean
  toggle: () => void
  position: Point | null
  move: (position: Point) => void
  expression: string
  output: string
  error: boolean
  change: (expression: string) => void
  evaluate: () => void
  mode: Mode
  switchMode: (mode: Mode) => void
  sheet: string[]
  selectedCell: number
  selectCell: (index: number) => void
  changeCell: (index: number, value: string) => void
}

const CalculatorContext = createContext<CalculatorState | null>(null)
const keys = ['C', '(', ')', '⌫', '7', '8', '9', '÷', '4', '5', '6', '×', '1', '2', '3', '−', '0', '.', '=', '+']
const positionKey = 'finday:calculator-position'
const sheetKey = 'finday:calculator-sheet'
const arrowMoves: Record<string, Point> = {
  ArrowLeft: { x: -16, y: 0 }, ArrowRight: { x: 16, y: 0 },
  ArrowUp: { x: 0, y: -16 }, ArrowDown: { x: 0, y: 16 },
}

function readPosition(): Point | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(positionKey) ?? 'null')
    if (value && typeof value === 'object' && 'x' in value && 'y' in value) {
      const { x, y } = value
      if (typeof x === 'number' && typeof y === 'number' && x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x, y }
    }
  } catch { /* Use the default position when browser storage is unavailable. */ }
  return null
}

function savePosition(position: Point) {
  try { localStorage.setItem(positionKey, JSON.stringify(position)) }
  catch { /* Keep the position for the current session. */ }
}

function readSheet(): string[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(sheetKey) ?? 'null')
    if (Array.isArray(saved)) return Array.from({ length: sheetCellCount }, (_, index) =>
      typeof saved[index] === 'string' ? saved[index].slice(0, sheetEntryLength) : '')
  } catch { /* Use an empty sheet when browser storage is unavailable. */ }
  return Array<string>(sheetCellCount).fill('')
}

export function CalculatorProvider({ children }: PropsWithChildren) {
  const [open, setOpen] = useState(false)
  const [position, move] = useState(readPosition)
  const [expression, setExpression] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState(false)
  const [mode, switchMode] = useState<Mode>('basic')
  const [sheet, setSheet] = useState(readSheet)
  const [selectedCell, selectCell] = useState(0)

  useEffect(() => {
    try { sessionStorage.setItem(sheetKey, JSON.stringify(sheet)) }
    catch { /* Keep cell edits in memory when storage is unavailable. */ }
  }, [sheet])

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

  function changeCell(index: number, value: string) {
    setSheet(previous => {
      const updated = previous.slice()
      updated[index] = value.slice(0, sheetEntryLength)
      return updated
    })
  }

  return <CalculatorContext.Provider value={{
    open, toggle: () => setOpen(value => !value), position, move, expression, output, error, change, evaluate,
    mode, switchMode, sheet, selectedCell, selectCell, changeCell,
  }}>
    {children}
  </CalculatorContext.Provider>
}

export function CalculatorWidget() {
  const state = useContext(CalculatorContext)
  const layer = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const drag = useRef<{ id: number; start: Point; offset: Point; position?: Point } | null>(null)
  const dragged = useRef(false)

  useLayoutEffect(() => {
    const element = layer.current
    const viewport = window.visualViewport
    if (!element || !viewport) return
    const fitViewport = () => {
      element.style.setProperty('--viewport-top', `${viewport.offsetTop}px`)
      element.style.setProperty('--viewport-left', `${viewport.offsetLeft}px`)
      element.style.setProperty('--viewport-right', `${Math.max(0, document.documentElement.clientWidth - viewport.offsetLeft - viewport.width)}px`)
      element.style.setProperty('--viewport-bottom', `${Math.max(0, document.documentElement.clientHeight - viewport.offsetTop - viewport.height)}px`)
    }
    fitViewport()
    viewport.addEventListener('resize', fitViewport)
    viewport.addEventListener('scroll', fitViewport)
    return () => {
      viewport.removeEventListener('resize', fitViewport)
      viewport.removeEventListener('scroll', fitViewport)
    }
  }, [])

  if (!state) return null
  const { open, toggle, position, move } = state

  function moveTo(left: number, top: number, target: HTMLButtonElement) {
    const bounds = layer.current!.getBoundingClientRect()
    const fraction = (offset: number, available: number) => available > 0 ? Math.max(0, Math.min(1, offset / available)) : 0
    const next = {
      x: fraction(left - bounds.left, bounds.width - target.offsetWidth),
      y: fraction(top - bounds.top, bounds.height - target.offsetHeight),
    }
    move(next)
    return next
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current
    if (!active || active.id !== event.pointerId) return
    drag.current = null
    if (active.position) {
      dragged.current = true
      savePosition(active.position)
    }
  }

  function closePanel() {
    toggle()
    button.current?.focus({ preventScroll: true })
  }

  const style = position ? { '--position-x': position.x, '--position-y': position.y } as CSSProperties : undefined
  return <div ref={layer} className="calculator-layer" style={style} data-default={!position || undefined} data-mode={state.mode}
    data-panel-side={position && position.y < 0.5 ? 'below' : 'above'} onKeyDown={event => {
      if (event.key === 'Escape' && open) { event.preventDefault(); closePanel() }
    }}>
    <button ref={button} type="button" className="icon-btn calculator-toggle" title="계산기 · 끌어서 이동" aria-label="계산기"
      aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight" aria-expanded={open} aria-controls={open ? panelId : undefined}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        const target = event.currentTarget
        const { left, top } = target.getBoundingClientRect()
        const start = { x: event.clientX, y: event.clientY }
        dragged.current = false
        drag.current = { id: event.pointerId, start, offset: { x: start.x - left, y: start.y - top } }
        target.setPointerCapture(event.pointerId)
      }} onPointerMove={event => {
        const active = drag.current
        if (!active || active.id !== event.pointerId) return
        const { clientX, clientY } = event
        if (!active.position && Math.hypot(clientX - active.start.x, clientY - active.start.y) < 6) return
        active.position = moveTo(clientX - active.offset.x, clientY - active.offset.y, event.currentTarget)
      }} onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}
      onClick={event => {
        if (!dragged.current || event.detail === 0) toggle()
        dragged.current = false
      }} onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || !Object.hasOwn(arrowMoves, event.key)) return
        event.preventDefault()
        const { left, top } = event.currentTarget.getBoundingClientRect()
        const step = arrowMoves[event.key]
        savePosition(moveTo(left + step.x, top + step.y, event.currentTarget))
      }}>
      <CalculatorIcon size={22} aria-hidden="true" />
    </button>
    {open && <CalculatorPanel id={panelId} state={state} close={closePanel} />}
  </div>
}

function CalculatorPanel({ id, state, close }: { id: string; state: CalculatorState; close: () => void }) {
  const { mode, switchMode, sheet, selectedCell, selectCell, changeCell } = state
  return <aside id={id} className="card calculator-panel" aria-label="계산기">
    <div className="calculator-heading"><h2>계산기</h2><button className="icon-btn" aria-label="계산기 닫기" type="button" onClick={close}><X size={17} aria-hidden="true" /></button></div>
    <div className="calculator-modes" role="group" aria-label="계산기 모드">
      <button type="button" aria-pressed={mode === 'basic'} onClick={() => switchMode('basic')}>일반 계산기</button>
      <button type="button" aria-pressed={mode === 'sheet'} onClick={() => switchMode('sheet')}>미니 엑셀</button>
    </div>
    {mode === 'basic' ? <BasicCalculator state={state} /> :
      <MiniSheet entries={sheet} selected={selectedCell} select={selectCell} change={changeCell} />}
  </aside>
}

function BasicCalculator({ state }: { state: CalculatorState }) {
  const { expression, output, error, change, evaluate } = state
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [])

  function press(key: string) {
    if (key === '=') evaluate()
    else if (key === 'C') change('')
    else if (key === '⌫') change(expression.slice(0, -1))
    else if (output && !error) change('÷×−+'.includes(key) ? output + key : key)
    else change(expression + key)
  }

  return <>
    <input ref={input} type="text" inputMode="decimal" autoComplete="off" spellCheck={false} maxLength={120} aria-label="수식" placeholder="0"
      value={expression} onChange={event => change(event.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); evaluate() }
      }} />
    <div className="calculator-result">
      <output className={error ? 'calculator-error' : undefined} aria-label="계산 결과">{output}</output>
      <CopyResult key={output} value={error ? '' : output} restoreFocus={() => input.current?.focus({ preventScroll: true })} />
    </div>
    <div className="calculator-keys">
      {keys.map(key => <button type="button" key={key} onClick={event => {
        press(key)
        if (event.detail) input.current?.focus({ preventScroll: true })
      }} data-equals={key === '=' || undefined}
        aria-label={key === 'C' ? '모두 지우기' : key === '⌫' ? '한 글자 지우기' : undefined}>
        {key === '⌫' ? <Delete size={17} aria-hidden="true" /> : key}
      </button>)}
    </div>
  </>
}
