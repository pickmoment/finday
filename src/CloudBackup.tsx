import { useEffect, useRef, useState } from 'react'
import { Cloud, CloudUpload, RefreshCw } from 'lucide-react'
import { cloudStorage, providerNames, SessionExpired, type CloudFile, type Provider } from './cloud'
import { connect, currentSession, disconnect, dropboxRedirect, prepareGoogle, subscribeCloudSessions, validClientId } from './cloudAuth'
import { findCloudLedgers, readSyncSnapshot } from './ledgerSync'
import { createLedger, type Ledger } from './storage'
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
  backup: (now: Date) => string
  saved: (at: number) => void
  preview: (text: string, source: string) => void
}

export function CloudBackup(props: Props) {
  const [provider, select] = useState<Provider>()
  const demo = props.ledger.id === 'demo'
  return <div className="cloud-backup">
    <h4><Cloud size={18}/> 클라우드 {demo ? '백업' : '동기화 및 백업'}</h4>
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

function CloudPanel({ provider, ledger, sync, openNew, busy, disabled, setBusy, backup, saved, preview }: Props & { provider: Provider }) {
  const google = provider === 'google'
  const title = providerNames[provider]
  const demo = ledger.id === 'demo'
  const bookName = ledger.name
  const [initialId] = useState(() => clientId(provider))
  const [id, setId] = useState(initialId)
  const [session, setSession] = useState(() => currentSession(provider))
  const [ready, setReady] = useState(!google)
  const [attempt, retry] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [files, setFiles] = useState<CloudFile[]>()
  const [selected, select] = useState('')
  const [cloudLedgers, setCloudLedgers] = useState<Awaited<ReturnType<typeof findCloudLedgers>>>()
  const [remoteId, selectRemote] = useState('')
  const [remoteVersion, selectRemoteVersion] = useState('')
  const [conflictChoice, chooseConflict] = useState('')
  const [error, report] = useState('')
  const [status, notify] = useState('')
  const active = useRef<AbortController | null>(null)
  const valid = validClientId(provider, id.trim())
  const file = files?.find(item => item.id === selected)
  const syncStatus = sync.status[provider]
  const syncing = !!syncStatus && 'running' in syncStatus
  const conflict = syncStatus && 'conflict' in syncStatus ? syncStatus.conflict : undefined
  const link = sync.links?.[provider]
  const remote = cloudLedgers?.find(item => item.id === remoteId)
  const locked = disabled || busy || syncing

  useEffect(() => {
    if (session) void run('list')
    return () => active.current?.abort()
  }, [])
  useEffect(() => subscribeCloudSessions(() => {
    const session = currentSession(provider)
    setSession(session)
    if (!session) {
      setFiles(undefined)
      setCloudLedgers(undefined)
      select('')
      selectRemote('')
      selectRemoteVersion('')
    }
  }), [provider])
  useEffect(() => { chooseConflict('') }, [conflict])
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
    setFiles(undefined)
    select('')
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

  async function run(action: 'login' | 'list' | 'upload' | 'download' | 'find' | 'open') {
    if (locked || active.current) return
    if (!navigator.onLine) { report('인터넷 연결을 확인해 주세요.'); return }
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    let timer = window.setTimeout(() => controller.abort(), action === 'login' ? 180000 : 30000)
    setBusy(true)
    report('')
    notify({ login: '로그인 대기 중…', list: '목록 확인 중…', upload: '백업 중…', download: '파일 확인 중…',
      find: '클라우드 장부 확인 중…', open: '클라우드 장부를 여는 중…' }[action])
    try {
      let account = session
      if (action === 'login') {
        account = await connect(provider, id.trim(), signal)
        setSession(account)
        try { localStorage.setItem(storageKey(provider), id.trim()) } catch { /* 탭에서만 사용 */ }
        window.clearTimeout(timer)
        timer = window.setTimeout(() => controller.abort(), 30000)
        notify('백업 목록 확인 중…')
      }
      if (!account) throw new SessionExpired()
      const storage = cloudStorage(account, ledger.id, signal)
      if (action === 'upload') {
        const now = new Date()
        const result = await storage.upload(backup(now), now)
        setFiles(previous => [result, ...(previous ?? [])])
        select(result.id)
        saved(now.getTime())
        notify(title + '에 ' + bookName + ' 백업을 저장했어요.')
      } else if (action === 'download') {
        if (!file) throw Error('백업 파일을 선택해 주세요.')
        const text = await storage.download(file)
        signal.throwIfAborted()
        preview(text, title + ' · ' + file.name)
        notify('')
      } else if (action === 'find') {
        const available = await findCloudLedgers(storage)
        setCloudLedgers(available)
        selectRemote('')
        selectRemoteVersion('')
        notify('')
      } else if (action === 'open') {
        const version = remote?.heads.find(item => item.version === remoteVersion)
        if (!remote || !version) throw Error('열려는 장부 버전을 선택해 주세요.')
        const snapshot = await readSyncSnapshot(storage, version)
        signal.throwIfAborted()
        const opened = await createLedger(snapshot.name, {
          provider, cloudId: remote.id, fileId: version.legacy ? undefined : version.id,
          head: snapshot.version, data: snapshot.entries,
        })
        openNew(opened)
      } else {
        const list = await storage.list()
        setFiles(list)
        select(list[0]?.id ?? '')
        notify('')
      }
    } catch (err) {
      if (err instanceof SessionExpired) clear()
      notify('')
      report(signal.aborted ? '시간이 초과됐어요. 목록을 확인한 뒤 다시 시도해 주세요.'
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
        : <>{title}에 연결해 <b>{bookName}</b>{demo ? ' 백업을 관리할 수 있어요.' : '의 동기화 또는 백업을 설정할 수 있어요.'}</>}</p>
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
      {!demo && <section className="ledger-sync">
        <h5>장부 동기화</h5>
        <p>‘지금 동기화’를 누르면 {title}에 있는 이 장부의 파일 한 개로 변경 사항을 주고받아요. 파일에는 계좌번호와 거래 기록이 포함됩니다.</p>
        <div className="ledger-actions">
          <button type="button" className="btn small primary" disabled={locked || !sync.links}
            onClick={() => sync.run(provider, { start: !link })}>
            <RefreshCw size={15}/> {syncing ? '동기화 중…' : '지금 동기화'}
          </button>
          {link && <button type="button" className="btn small" disabled={locked} onClick={() => sync.unlink(provider)}>장부 동기화 해제</button>}
        </div>
        {link && syncStatus && 'synced' in syncStatus && <small role="status">최근 확인 {dateTime(syncStatus.synced)}</small>}
        {syncStatus && 'error' in syncStatus && <p className="error" role="alert">{syncStatus.error}</p>}
        {link && conflict && <div className="ledger-conflict">
          <p role="alert">이 기기와 클라우드의 기록이 달라요. 동기화 파일에 반영할 기록을 선택해 주세요.</p>
          <select aria-label="동기화에 사용할 기록" value={conflictChoice} disabled={locked} onChange={e => chooseConflict(e.target.value)}>
            <option value="">기록 선택</option>
            <option value="local">이 기기의 기록</option>
            {conflict.map(item => <option key={item.version} value={item.version}>{dateTime(item.modified)} · {item.version.slice(0, 6)}</option>)}
          </select>
          <button type="button" className="btn small" disabled={locked || !conflictChoice}
            onClick={() => sync.run(provider, { choice: { version: conflictChoice, heads: conflict } })}>선택한 기록으로 동기화</button>
        </div>}
        <button type="button" className="btn small" disabled={locked} onClick={() => run('find')}>클라우드 장부 찾기</button>
        {cloudLedgers?.length === 0 && <p>이 계정에 동기화된 장부가 없어요.</p>}
        {!!cloudLedgers?.length && <>
          <select aria-label="열 클라우드 장부" value={remoteId} disabled={locked} onChange={e => {
            selectRemote(e.target.value)
            const heads = cloudLedgers.find(item => item.id === e.target.value)?.heads
            selectRemoteVersion(heads?.length === 1 ? heads[0].version : '')
          }}>
            <option value="">클라우드 장부 선택</option>
            {cloudLedgers.map(item => <option value={item.id} key={item.id}>{item.name} · {dateTime(item.heads[0].modified)}</option>)}
          </select>
          {remote && remote.heads.length > 1 && <select aria-label="열 클라우드 장부 버전" value={remoteVersion} disabled={locked}
            onChange={e => selectRemoteVersion(e.target.value)}>
            <option value="">장부 버전 선택</option>
            {remote.heads.map(item => <option key={item.version} value={item.version}>{dateTime(item.modified)} · {item.version.slice(0, 6)}</option>)}
          </select>}
          <button type="button" className="btn small" disabled={locked || !remoteVersion} onClick={() => run('open')}>새 장부로 열기</button>
        </>}
      </section>}
      <p>계좌번호와 거래 기록을 포함한 <b>{bookName}</b> 전체를 암호화하지 않은 새 JSON 파일로 저장해요.</p>
      <button type="button" className="btn small primary" disabled={locked} onClick={() => run('upload')}>
        <CloudUpload size={16}/> {title}에 백업
      </button>
      <div className="split"><strong>{bookName} 백업 목록</strong>
        <button type="button" className="text-btn" disabled={locked} onClick={() => run('list')}><RefreshCw size={14}/> 새로고침</button>
      </div>
      {files?.length === 0 && <p>아직 이 장부의 백업이 없어요.</p>}
      {files && files.length > 0 && <>
        <select aria-label={title + ' 백업 파일'} value={selected} disabled={locked} onChange={e => select(e.target.value)}>
          {files.map(item => <option key={item.id} value={item.id}>{dateTime(item.modified)} · {item.name}</option>)}
        </select>
        <button type="button" className="btn small" disabled={!file || locked} onClick={() => run('download')}>복원 미리보기</button>
      </>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </div>
}
