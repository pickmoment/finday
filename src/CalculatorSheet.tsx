import { useId, useMemo, useRef, useState } from 'react'
import { CopyResult } from './CopyResult'
import { evaluateSheet, sheetAddress, sheetColumns, sheetEntryLength, sheetRows } from './miniSheet'

type Props = {
  entries: readonly string[]
  selected: number
  select: (index: number) => void
  change: (index: number, value: string) => void
}

export function MiniSheet({ entries, selected, select, change }: Props) {
  const results = useMemo(() => evaluateSheet(entries), [entries])
  const [editing, setEditing] = useState<number | null>(null)
  const inputs = useRef<(HTMLInputElement | null)[]>([])
  const helpId = useId()
  const { value, error } = results[selected]
  const output = value === null ? '' : String(value)

  return <div className="mini-sheet">
    <label className="mini-sheet-formula">
      <span>{sheetAddress(selected)}</span>
      <input type="text" aria-label={`${sheetAddress(selected)} 값 또는 수식`} aria-describedby={helpId}
        autoComplete="off" spellCheck={false} maxLength={sheetEntryLength} placeholder="=SUM(A1:A3)"
        value={entries[selected]} onChange={event => change(selected, event.target.value)} />
    </label>
    <div className="calculator-result">
      <output aria-label={`${sheetAddress(selected)} 계산 결과`} className={error ? 'calculator-error' : undefined}>{error ?? output}</output>
      <CopyResult key={selected + ':' + output} value={output} />
    </div>
    <table aria-label="미니 엑셀 셀" aria-describedby={helpId}>
      <thead><tr><td />{sheetColumns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
      <tbody>{Array.from({ length: sheetRows }, (_, row) => <tr key={row}>
        <th scope="row">{row + 1}</th>
        {sheetColumns.map((column, col) => {
          const index = row * sheetColumns.length + col
          const result = results[index]
          return <td key={column} data-selected={selected === index || undefined}>
            <input ref={element => { inputs.current[index] = element }} type="text" aria-label={sheetAddress(index)}
              aria-invalid={!!result.error} autoComplete="off" spellCheck={false} maxLength={sheetEntryLength}
              value={editing === index ? entries[index] : result.error ? '#오류' : String(result.value ?? '')}
              onFocus={() => { select(index); setEditing(index) }} onBlur={() => setEditing(null)}
              onChange={event => change(index, event.target.value)} onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                event.preventDefault()
                const next = inputs.current[index + (event.shiftKey ? -sheetColumns.length : sheetColumns.length)]
                if (next) next.focus()
                else event.currentTarget.blur()
              }} />
          </td>
        })}
      </tr>)}</tbody>
    </table>
    <p id={helpId} className="mini-sheet-help">수식은 =로 시작해요. SUM, AVERAGE, MIN, MAX, COUNT를 사용할 수 있어요.</p>
  </div>
}
