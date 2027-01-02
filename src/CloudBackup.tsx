import { useEffect, useRef, useState } from 'react'
import { Cloud, CloudDownload, CloudUpload, RefreshCw } from 'lucide-react'
import { cloudStorage, providerNames, SessionExpired, syncFileName, syncFileReference, type Provider } from './cloud'
import { connect, currentSession, disconnect, dropboxRedirect, prepareGoogle, subscribeCloudSessions, validClientId } from './cloudAuth'
import { readSyncSnapshot } from './ledgerSync'
import { createLedger, readPortfolio, writeSyncLink, type Ledger } from './storage'
import type { LedgerSync } from './useLedgerSync'
import { dateTime } from './ui'

const defaults = {
  dropbox: import.meta.env.VITE_DROPBOX_APP_KEY || '',
  google: import.meta.env.VITE_GOOGLE_CLIENT_ID || '',
}
const storageKey = (provider: Provider) => 'finday:client:' + provider
function clientId(provider: Provider): string {
  try { return localStorage.getItem(storageKey(provider)) || defaults[provider] }
  catch { return defaults[provider] }
}

type Props = {
  ledger: Ledger
  sync: LedgerSync
  openNew: (ledger: Ledger) => void
  disabled: boolean
  busy: boolean
  setBusy: (busy: boolean) => void
}

export function CloudBackup(props: Props) {
  const [provider, select] = useState<Provider>()
  return <div className="cloud-backup">
    <h4><Cloud size={18}/> 클라우드 동기화</h4>
    <div className="duo">
      {(['dropbox', 'google'] as const).map(item =>
        <button key={item} type="button" className="btn small" aria-pressed={provider === item}
          disabled={props.busy || props.disabled} onClick={() => select(item === provider ? undefined : item)}>
          {providerNames[item]}{props.sync.links?.[item] && ' · 동기화 설정됨'}
        </button>)}
    </div>
    {provider && <CloudPanel key={provider} provider={provider} {...props}/>}
  </div>
}

function CloudPanel({ provider, ledger, sync, openNew, busy, disabled, setBusy }: Props & { provider: Provider }) {
  const google = provider === 'google'
  const title = providerNames[provider]
  const bookName = ledger.name
  const [initialId] = useState(() => clientId(provider))
  const [id, setId] = useState(initialId)
  const [session, setSession] = useState(() => currentSession(provider))
  const [ready, setReady] = useState(!google)
  const [attempt, retry] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reference, setReference] = useState('')
  const [error, report] = useState('')
  const [status, notify] = useState('')
  const active = useRef<AbortController | null>(null)
  const valid = validClientId(provider, id.trim())
  const syncStatus = sync.status[provider]
  const syncing = !!syncStatus && 'running' in syncStatus
  const conflict = syncStatus && 'conflict' in syncStatus ? syncStatus.conflict : undefined
  const link = sync.links?.[provider]
  const savedReference = link?.head ? (google ? link.fileId : syncFileName(link.cloudId)) : undefined
  const reconnect = !!link?.head && !link.fileId
  const referenceLabel = google ? 'Google Drive 파일 ID 또는 링크' : 'Dropbox 장부 파일 이름'
  const locked = disabled || busy || syncing

  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => subscribeCloudSessions(() => {
    const session = currentSession(provider)
    setSession(session)
    if (!session) setReference('')
  }), [provider])
  useEffect(() => {
    if (!google || session || !valid) return
    let disposed = false
    setReady(false)
    setLoadFailed(false)
    prepareGoogle().then(() => { if (!disposed) setReady(true) })
      .catch(err => { if (!disposed) { report(err.message); setLoadFailed(true) } })
    return () => { disposed = true }
  }, [google, session, valid, attempt])

  function clear() {
    disconnect(provider)
    setSession(undefined)
    notify('')
    report('')
  }

  useEffect(() => {
    if (!session) return
    const timer = window.setTimeout(() => {
      clear()
      report(new SessionExpired().message)
    }, Math.max(0, session.expires - Date.now()))
    return () => window.clearTimeout(timer)
  }, [session])

  async function run(action: 'login' | 'open' | 'attach') {
    if (locked || active.current) return
    if (!navigator.onLine) { report('인터넷 연결을 확인해 주세요.'); return }
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    const timer = window.setTimeout(() => controller.abort(), action === 'login' ? 180000 : 30000)
    setBusy(true)
    report('')
    notify(action === 'login' ? '로그인 대기 중…' : '장부 파일 확인 중…')
    try {
      if (action === 'login') {
        setSession(await connect(provider, id.trim(), signal))
        try { localStorage.setItem(storageKey(provider), id.trim()) } catch { /* 탭에서만 사용 */ }
        notify('')
        return
      }
      if (!session) throw new SessionExpired()
      const storage = cloudStorage(session, signal)
      const file = await storage.getSyncFile(syncFileReference(provider, reference))
      if (!file) throw Error('장부 파일을 찾을 수 없어요. 입력한 정보와 로그인한 계정을 확인해 주세요.')
      const snapshot = await readSyncSnapshot(storage, file)
      signal.throwIfAborted()
      if (action === 'attach') {
        const existing = (await readPortfolio(ledger.id))?.links?.[provider]
        if (!existing || existing.cloudId !== file.cloudId || existing.fileId) {
          throw Error('이 장부의 기존 동기화 파일을 입력해 주세요.')
        }
        await writeSyncLink(ledger.id, provider, existing, { ...existing, fileId: file.id })
        setReference('')
        notify('장부 파일을 연결했어요.')
      } else {
        const opened = await createLedger(snapshot.name, {
          provider, cloudId: file.cloudId, fileId: file.id,
          head: snapshot.version, data: snapshot.entries,
        })
        openNew(opened)
      }
    } catch (err) {
      if (err instanceof SessionExpired) clear()
      notify('')
      report(signal.aborted ? '시간이 초과됐어요. 다시 시도해 주세요.'
        : err instanceof TypeError ? '서비스에 연결하지 못했어요. 네트워크와 팝업 차단 설정을 확인해 주세요.'
        : err instanceof Error ? err.message : '요청을 처리하지 못했어요.')
    } finally {
      window.clearTimeout(timer)
      active.current = null
      setBusy(false)
    }
  }

  return <div className="cloud-panel">
    {!session ? <>
      <p>{link ? <><b>{bookName}</b>의 동기화를 계속하려면 장부를 저장한 {title} 계정에 연결하세요.</>
        : <>{title}에 연결해 <b>{bookName}</b> 파일을 저장하고 가져올 수 있어요.</>}</p>
      <details open={!validClientId(provider, initialId)}>
        <summary>{google ? 'Google 웹 클라이언트 ID' : 'Dropbox 앱 키'} 설정</summary>
        <label className="field">{google ? 'Client ID' : 'App key'}
          <input autoComplete="off" spellCheck={false} disabled={locked} value={id}
            placeholder={google ? '…apps.googleusercontent.com' : 'Dropbox App key'}
            onChange={e => { setId(e.target.value); report('') }}/>
        </label>
        {id.trim() && !valid && <p className="error">올바른 {google ? '웹 클라이언트 ID' : '앱 키'}를 입력하세요.</p>}
        {google ? <p><a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Google Cloud</a>에서 Drive API를 사용 설정하고 웹 애플리케이션의 승인된 JavaScript 원본에 다음 주소를 등록하세요.</p>
          : <p><a href="https://www.dropbox.com/developers/apps" target="_blank" rel="noreferrer">Dropbox 앱 콘솔</a>에서 App folder를 선택하고 files.metadata.read, files.content.read, files.content.write 권한과 다음 Redirect URI를 등록하세요.</p>}
        <code>{google ? location.origin : dropboxRedirect()}</code>
        <p>공개 ID만 입력하세요. 비밀키나 액세스 토큰은 입력하지 마세요.</p>
      </details>
      {loadFailed && valid ? <button type="button" className="btn small" onClick={() => { report(''); retry(attempt + 1) }}>Google 로그인 다시 준비</button>
      : <button type="button" className="btn small primary" disabled={locked || !valid || !ready} onClick={() => run('login')}>
        {google && valid && !ready ? 'Google 로그인 준비 중' : title + ' 연결'}
      </button>}
    </> : <>
      <div className="split"><strong>{title} 연결됨</strong>
        <button type="button" className="text-btn" disabled={locked} onClick={clear}>이 탭에서 연결 해제</button>
      </div>
      <section className="ledger-sync" aria-label="장부 동기화">
        <p>장부별로 정해진 파일 하나에 저장해요. 파일에는 계좌번호와 거래 기록이 포함됩니다.</p>
        <div className="ledger-actions">
          <button type="button" className="btn small primary" disabled={locked || !sync.links}
            onClick={() => sync.run(provider, { start: !link })}>
            <RefreshCw size={15}/> {syncing ? '동기화 중…' : '지금 동기화'}
          </button>
          <button type="button" className="btn small" disabled={locked || !sync.links}
            onClick={() => sync.run(provider, { start: !link, mode: 'save' })}><CloudUpload size={15}/> 클라우드에 저장</button>
          {link && <button type="button" className="btn small" disabled={locked}
            onClick={() => sync.run(provider, { mode: 'load' })}><CloudDownload size={15}/> 클라우드에서 가져오기</button>}
        </div>
        {link && syncStatus && 'synced' in syncStatus && <small role="status">최근 확인 {dateTime(syncStatus.synced)}</small>}
        {syncStatus && 'error' in syncStatus && <p className="error" role="alert">{syncStatus.error}</p>}
        {link && conflict && <div className="ledger-conflict">
          <p role="alert">이 기기와 클라우드의 기록이 달라요. 유지할 기록을 선택해 주세요. 클라우드 수정 {dateTime(conflict.modified)}</p>
          <div className="ledger-actions">
            <button type="button" className="btn small" disabled={locked}
              onClick={() => sync.run(provider, { choice: { source: 'local', version: conflict.version } })}>이 기기의 기록으로 저장</button>
            <button type="button" className="btn small" disabled={locked}
              onClick={() => sync.run(provider, { choice: { source: 'cloud', version: conflict.version } })}>클라우드 기록으로 교체</button>
          </div>
        </div>}
        {savedReference && <label className="field">{google ? '다른 기기에서 사용할 파일 ID' : '다른 기기에서 사용할 파일 이름'}
          <input readOnly value={savedReference} onFocus={event => event.currentTarget.select()}/>
        </label>}
        <details>
          <summary>{reconnect ? '다른 장부 열기 또는 기존 파일 연결' : '다른 장부 열기'}</summary>
          <label className="field">{referenceLabel}
            <input autoComplete="off" spellCheck={false} value={reference} disabled={locked}
              onChange={e => { setReference(e.target.value); report('') }}/>
          </label>
          <div className="ledger-actions">
            <button type="button" className="btn small" disabled={locked || !reference.trim()}
              onClick={() => run('open')}>새 장부로 열기</button>
            {reconnect && <button type="button" className="btn small" disabled={locked || !reference.trim()}
              onClick={() => run('attach')}>현재 장부에 파일 연결</button>}
          </div>
        </details>
        {link && <button type="button" className="text-btn" disabled={locked} onClick={() => sync.unlink(provider)}>장부 동기화 해제</button>}
      </section>
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </div>
}
