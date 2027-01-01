import { useState, type FormEvent } from 'react'
import { BookOpen, Check, Pencil, Plus, Trash2, Wallet } from 'lucide-react'
import { createLedger, deleteLedger, maxLedgerName, renameLedger, type Ledger, type StorageSlot } from './storage'
import { Modal } from './ui'

type Mode = 'create' | 'rename' | 'delete'

export function LedgerPicker({ ledgers, active, choose, onCreated, close }: {
  ledgers: Ledger[]; active: Ledger; choose: (id: StorageSlot) => void
  onCreated: (ledger: Ledger) => void; close: () => void
}) {
  const [mode, setMode] = useState<Mode>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')

  function edit(next?: Mode) {
    setMode(next)
    setName(next === 'rename' ? active.name : '')
    report('')
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || !mode) return
    setBusy(true)
    report('')
    try {
      if (mode === 'create') onCreated(await createLedger(name))
      if (mode === 'rename') await renameLedger(active.id, name)
      if (mode === 'delete') {
        await deleteLedger(active.id)
        close()
      }
      edit()
    } catch (error) {
      report(error instanceof Error ? error.message : '장부를 저장하지 못했어요.')
    } finally { setBusy(false) }
  }

  return <Modal title="장부 관리" close={close}><div className="stack">
    {ledgers.map(ledger => {
      const selected = ledger.id === active.id
      return <button key={ledger.id} className={'book-choice ' + (selected ? 'selected' : '')}
        onClick={() => choose(ledger.id)} aria-current={selected ? 'true' : undefined} disabled={busy}>
        {ledger.id === 'demo' ? <BookOpen/> : <Wallet/>}
        <span><strong>{ledger.name}</strong>{ledger.id === 'demo' && <small>가상의 종목과 시세로 기능을 체험해요.</small>}</span>
        {selected && <Check/>}
      </button>
    })}
    <div className="ledger-actions">
      <button className="btn small" disabled={busy} onClick={() => edit('create')}><Plus size={16}/> 새 장부</button>
      {active.id !== 'demo' && <>
        <button className="btn small" disabled={busy} onClick={() => edit('rename')}><Pencil size={15}/> 이름 변경</button>
        {ledgers.length > 2 && <button className="btn small" disabled={busy} onClick={() => edit('delete')}><Trash2 size={15}/> 장부 삭제</button>}
      </>}
    </div>
    {mode && <form className="stack" onSubmit={save}>
      {mode === 'delete' ? <p><b>{active.name}</b>의 이 기기 기록을 삭제할까요? 클라우드에 저장한 기록은 남아요.</p>
        : <label className="field">장부 이름<input autoFocus value={name} onChange={event => setName(event.target.value)}
          required maxLength={maxLedgerName} disabled={busy}/></label>}
      <div className="ledger-actions">
        <button type="button" className="btn small" disabled={busy} onClick={() => edit()}>취소</button>
        <button className="btn small primary" disabled={busy || (mode !== 'delete' && !name.trim())}>
          {mode === 'delete' ? '삭제 확인' : mode === 'create' ? '장부 만들기' : '이름 저장'}
        </button>
      </div>
    </form>}
    {error && <p className="error" role="alert">{error}</p>}
  </div></Modal>
}
