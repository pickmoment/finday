import { useEffect, useRef, useState } from 'react'
import { Cloud, CloudUpload, RefreshCw } from 'lucide-react'
import { cloudStorage, providerNames, SessionExpired, type CloudFile, type Provider } from './cloud'
import { connect, currentSession, disconnect, dropboxRedirect, prepareGoogle, validClientId } from './cloudAuth'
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
  demo: boolean
  disabled: boolean
  busy: boolean
  setBusy: (busy: boolean) => void
  backup: (now: Date) => string
  saved: (at: number) => void
  preview: (text: string, source: string) => void
}

export function CloudBackup(props: Props) {
  const [provider, select] = useState<Provider>()
  return <div className="cloud-backup">
    <h4><Cloud size={18}/> 클라우드 백업</h4>
    <div className="duo">
      {(['dropbox', 'google'] as const).map(item =>
        <button key={item} type="button" className="btn small" aria-pressed={provider === item}
          disabled={props.busy || props.disabled} onClick={() => select(item === provider ? undefined : item)}>
          {providerNames[item]}
        </button>)}
    </div>
    {provider && <CloudPanel key={provider} provider={provider} {...props}/>}
  </div>
}

function CloudPanel({ provider, demo, busy, disabled, setBusy, backup, saved, preview }: Props & { provider: Provider }) {
  const google = provider === 'google'
  const title = providerNames[provider]
  const bookName = demo ? '예시 장부' : '내 장부'
  const [initialId] = useState(() => clientId(provider))
  const [id, setId] = useState(initialId)
  const [session, setSession] = useState(() => currentSession(provider))
  const [ready, setReady] = useState(!google)
  const [attempt, retry] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [files, setFiles] = useState<CloudFile[]>()
  const [selected, select] = useState('')
  const [error, report] = useState('')
  const [status, notify] = useState('')
  const active = useRef<AbortController | null>(null)
  const valid = validClientId(provider, id.trim())
  const file = files?.find(item => item.id === selected)
  const locked = disabled || busy

  useEffect(() => {
    if (session) void run('list')
    return () => active.current?.abort()
  }, [])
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

  async function run(action: 'login' | 'list' | 'upload' | 'download') {
    if (locked || active.current) return
    if (!navigator.onLine) { report('인터넷 연결을 확인해 주세요.'); return }
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    let timer = window.setTimeout(() => controller.abort(), action === 'login' ? 180000 : 30000)
    setBusy(true)
    report('')
    notify({ login: '로그인 대기 중…', list: '목록 확인 중…', upload: '백업 중…', download: '파일 확인 중…' }[action])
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
      const storage = cloudStorage(account, demo, signal)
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
      <p>{title}에 연결해 <b>{bookName}</b> 백업을 저장하거나 불러올 수 있어요. 연결만으로는 장부를 보내지 않아요.</p>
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
