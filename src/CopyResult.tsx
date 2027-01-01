import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

export function CopyResult({ value, restoreFocus }: { value: string; restoreFocus?: () => void }) {
  const [feedback, setFeedback] = useState<{ value: string; copied: boolean }>()
  const current = feedback?.value === value ? feedback : undefined

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback({ value, copied: true })
    } catch {
      setFeedback({ value, copied: false })
    }
  }

  return <div className="calculator-copy">
    <button type="button" className="btn small" aria-label="결과 복사" disabled={!value} onClick={event => {
      void copy()
      if (event.detail) restoreFocus?.()
    }}>
      {current?.copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      {current?.copied ? '복사됨' : '복사'}
    </button>
    <span className={current?.copied === false ? 'calculator-copy-error' : 'calculator-visually-hidden'} role="status">
      {current?.copied ? '결과를 복사했어요.' : current ? '브라우저의 클립보드 권한을 확인해 주세요.' : ''}
    </span>
  </div>
}
