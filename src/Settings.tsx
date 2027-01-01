import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { ChevronDown, Download, FileJson, HardDrive, RotateCcw, Smartphone, Upload } from 'lucide-react'
import type { Book, Entry } from './types'
import { createBackup, parseBackup } from './backup'
import { valuation } from './money'
import { dateTime, Modal, won } from './ui'
import { CloudBackup } from './CloudBackup'
import type { Ledger } from './storage'
import type { LedgerSync } from './useLedgerSync'
import './accounts.css'

function downloadBackup(entries: Entry[], ledger: Ledger) {
  const now = new Date()
  const contents = createBackup(entries, now)
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'finday-' + (ledger.id === 'personal' ? '' : ledger.id + '-') + now.toISOString().replace(/[:.]/g, '-') + '.json'
  document.body.append(link)
  try { link.click() }
  finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 10000) }
  return now.getTime()
}

function backupTime(key: string) {
  try {
    const timestamp = Number(localStorage.getItem(key))
    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null
  } catch { return null }
}

type SettingsProps = { book: Book; entries: Entry[]; ledger: Ledger; sync: LedgerSync; openNew: (ledger: Ledger) => void; close: () => void; restore: (entries: Entry[]) => Promise<void>; children: ReactNode }
type BackupOrigin = 'local' | 'cloud'
type Candidate = ReturnType<typeof parseBackup> & { source: string; origin: BackupOrigin }

export function Settings({ close, children, ...props }: SettingsProps) {
  return <Modal title="설정" close={close}><div className="stack acc-settings">{children}<BackupSettings {...props} />
    <details className="acc-install"><summary><Smartphone size={18} /> 홈 화면에 설치 <ChevronDown size={16} /></summary>
      <ul><li><b>iPhone · iPad</b> Safari의 공유 메뉴에서 ‘홈 화면에 추가’를 선택하세요.</li><li><b>Android · 데스크톱</b> 지원하는 브라우저의 주소 표시줄 또는 메뉴에서 ‘앱 설치’나 ‘홈 화면에 추가’를 선택하세요.</li></ul>
    </details>
  </div></Modal>
}

function BackupSettings({ book, entries, ledger, sync, openNew, restore }: Omit<SettingsProps, 'close' | 'children'>) {
  const key = 'finday-last-backup-' + ledger.id
  const [lastBackup, setLastBackup] = useState(() => backupTime(key))
  const [candidate, setCandidate] = useState<Candidate | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [reading, setReading] = useState(false)
  const [cloudBusy, setCloudBusy] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const confirmation = useRef<HTMLElement>(null)
  const selection = useRef(0)
  const pending = useRef(false)
  useEffect(() => {
    if (!candidate) return
    confirmation.current?.focus({ preventScroll: true })
    confirmation.current?.scrollIntoView({ block: 'center' })
  }, [candidate])
  function recordBackup(at: number) {
    setLastBackup(at)
    try { localStorage.setItem(key, String(at)) } catch { /* Current session still shows the timestamp. */ }
  }
  function saveBackup() { recordBackup(downloadBackup(entries, ledger)) }
  function preview(contents: string, source: string, origin: BackupOrigin) {
    setCandidate({ ...parseBackup(contents), source, origin })
    setStatus('')
    setError('')
  }
  function exportCurrent() {
    setError('')
    try { saveBackup(); setStatus('백업 파일 다운로드를 요청했어요.') }
    catch { setError('파일을 만들지 못했어요. 다시 시도해 주세요.') }
  }
  async function chooseFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const id = ++selection.current
    setReading(true)
    setCandidate(null)
    setStatus('')
    setError('')
    try {
      const contents = await file.text()
      if (selection.current !== id) return
      preview(contents, file.name, 'local')
    } catch (err) {
      if (selection.current === id) setError(err instanceof Error ? err.message : '파일을 읽지 못했어요.')
    } finally {
      if (selection.current === id) setReading(false)
    }
  }
  async function confirmRestore() {
    if (!candidate || pending.current) return
    pending.current = true
    setError('')
    setStatus('')
    setRestoring(true)
    try {
      if (candidate.origin === 'local' && entries.length) saveBackup()
      await restore(candidate.entries)
    } catch (err) { setError(err instanceof Error ? err.message : '자료를 복원하지 못했어요.') }
    finally { pending.current = false; setRestoring(false) }
  }
  const importBook = candidate?.book
  const foreign=importBook ? [...importBook.rates.keys()] : []
  const {total:subtotal,missing} = importBook ? valuation(importBook) : {total:0,missing:0}
  return <section className="acc-backup"><h3><HardDrive size={18} /> 백업 및 복원</h3>
    <p className="acc-form-note">자료는 이 기기의 브라우저에 저장돼요. 브라우저 데이터를 지우거나 기기를 바꾸기 전에 백업하세요.</p>
    <dl className="acc-backup-stats"><div><dt>저장된 자료</dt><dd>계좌 {book.accounts.length}개 · 기록 {entries.length}건</dd></div><div><dt>마지막 백업</dt><dd>{lastBackup ? dateTime(lastBackup) : '백업 내역 없음'}</dd></div></dl>
    <div className="acc-backup-actions"><button className="btn" disabled={restoring || cloudBusy} onClick={exportCurrent}><Download size={16} /> JSON 백업</button><button className="btn" disabled={restoring || reading || cloudBusy} onClick={() => fileInput.current?.click()}><Upload size={16} /> {reading ? '확인 중…' : '백업 불러오기'}</button></div>
    <input type="file" aria-label="백업 JSON 파일" ref={fileInput} hidden accept=".json,application/json" onChange={chooseFile} />
    <small className="acc-backup-privacy">계좌번호를 입력하면 백업에도 전체 번호가 포함됩니다. 백업 파일은 암호화되지 않으니 안전하게 보관하세요.</small>
    <CloudBackup ledger={ledger} sync={sync} openNew={openNew} disabled={reading || restoring || !!candidate} busy={cloudBusy}
      setBusy={value => { setCloudBusy(value); if (value) { setError(''); setStatus('') } }}
      backup={now => createBackup(entries, now)} saved={recordBackup} preview={(text, source) => preview(text, source, 'cloud')}/>
    {candidate && importBook && <section ref={confirmation} tabIndex={-1} className="acc-import-confirm" aria-label="복원 미리보기"><h4><FileJson size={17} /> 복원 미리보기</h4>
      <small className="muted">{candidate.source}</small>
      <dl className="acc-backup-stats"><div><dt>백업 생성</dt><dd>{dateTime(candidate.exportedAt)}</dd></div><div><dt>계좌 · 투자 노트</dt><dd>{importBook.accounts.length}개 · {importBook.positions.length}개</dd></div>
        <div><dt>전체 기록</dt><dd>{candidate.entries.length}건</dd></div><div><dt>총자산{missing > 0 && ' (부분 합계)'}</dt><dd>{won(subtotal)}</dd></div></dl>
      {missing > 0 && <small>시세 미입력 {missing}종목 제외</small>}
      {foreign.length>0 && <small>백업에 저장된 {foreign.join(', ')} 환율로 원화 환산</small>}
      <p><b>{ledger.name}</b>에 복원합니다. {!entries.length ? '선택한 파일의 자료를 이 브라우저에 저장해요.'
        : candidate.origin === 'cloud' ? '현재 장부 전체를 선택한 백업으로 바로 교체해요. 기존 기록이 필요하면 먼저 저장하세요.'
        : '현재 자료의 백업 다운로드를 요청한 뒤, 선택한 파일로 장부 전체를 교체해요.'}</p>
      <div className="acc-form-footer">
        {candidate.origin === 'cloud' && entries.length > 0 && <button className="btn small" disabled={restoring} onClick={exportCurrent}><Download size={14}/>현재 장부 저장</button>}
        <button className="btn small" disabled={restoring} onClick={() => { setCandidate(null); setError(''); setStatus('') }}>취소</button>
        <button className="btn primary small" disabled={restoring} onClick={confirmRestore}><RotateCcw size={14} />{restoring ? '복원 중…' : '확인하고 복원'}</button>
      </div>
    </section>}
    {error && <p className="error" role="alert">{error}</p>}
    {status && <p className="acc-settings-status" role="status">{status}</p>}
  </section>
}
