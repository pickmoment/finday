import type { CloudSession, Provider } from './cloud.ts'

const driveScope = 'https://www.googleapis.com/auth/drive.file'
const dropboxScope = 'files.metadata.read files.content.read files.content.write'
const sessions = new Map<Provider, CloudSession>()
const sessionEvents = new EventTarget()

export function currentSession(provider: Provider) {
  const value = sessions.get(provider)
  if (value && value.expires > Date.now()) return value
  sessions.delete(provider)
}

export function disconnect(provider: Provider) {
  sessions.delete(provider)
  sessionEvents.dispatchEvent(new Event('change'))
}

export function subscribeCloudSessions(callback: () => void) {
  sessionEvents.addEventListener('change', callback)
  return () => sessionEvents.removeEventListener('change', callback)
}

export function validClientId(provider: Provider, value: string) {
  return provider === 'google' ? /^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(value)
    : /^[A-Za-z0-9_-]{8,64}$/.test(value)
}

type TokenResult = { access_token?: string; expires_in?: string | number; error?: string; scope?: string }
type GoogleOAuth = {
  initTokenClient(config: {
    client_id: string; scope: string; include_granted_scopes: boolean; prompt: string
    callback: (result: TokenResult) => void; error_callback: () => void
  }): { requestAccessToken(): void }
}
function googleOAuth() {
  return (window as Window & { google?: { accounts?: { oauth2?: GoogleOAuth } } }).google?.accounts?.oauth2
}

let loading: Promise<void> | undefined
export function prepareGoogle() {
  if (googleOAuth()) return Promise.resolve()
  if (!loading) loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    const timer = window.setTimeout(fail, 15000)
    function fail() {
      window.clearTimeout(timer)
      script.remove()
      loading = undefined
      reject(Error('Google 로그인 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'))
    }
    script.onload = () => {
      window.clearTimeout(timer)
      if (googleOAuth()) resolve()
      else fail()
    }
    script.onerror = fail
    document.head.append(script)
  })
  return loading
}

function googleLogin(clientId: string, signal: AbortSignal) {
  return new Promise<TokenResult>((resolve, reject) => {
    const oauth = googleOAuth()
    if (!oauth) throw Error('Google 로그인 도구를 먼저 불러와 주세요.')
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    oauth.initTokenClient({
      client_id: clientId, scope: driveScope, include_granted_scopes: false, prompt: 'select_account',
      callback: result => {
        if (result.error || !result.scope?.split(' ').includes(driveScope)) {
          reject(Error('Google Drive 파일 접근 권한을 허용해 주세요.'))
        } else resolve(result)
      },
      error_callback: () => reject(Error('Google 로그인 창을 열지 못했거나 로그인이 취소됐어요.')),
    }).requestAccessToken()
  })
}

export function dropboxRedirect() { return new URL('./dropbox.html', location.href).href }

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export async function dropboxAuthorization(clientId: string, redirect: string) {
  const state = crypto.randomUUID()
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const params = new URLSearchParams({
    client_id: clientId, redirect_uri: redirect, response_type: 'code', state, scope: dropboxScope,
    code_challenge_method: 'S256', code_challenge: base64url(new Uint8Array(digest)), token_access_type: 'online',
  })
  return { url: 'https://www.dropbox.com/oauth2/authorize?' + params, state, verifier }
}

async function dropboxLogin(clientId: string, signal: AbortSignal): Promise<TokenResult> {
  const redirect = dropboxRedirect()
  const popup = window.open('about:blank', '_blank', 'popup,width=540,height=720')
  if (!popup) throw Error('Dropbox 로그인을 위해 팝업을 허용해 주세요.')
  try {
    const { url, state, verifier } = await dropboxAuthorization(clientId, redirect)
    signal.throwIfAborted()
    const code = await new Promise<string>((resolve, reject) => {
      const timer = window.setInterval(() => {
        if (popup.closed) finish()
      }, 500)
      function finish(value?: string) {
        window.clearInterval(timer)
        window.removeEventListener('message', receive)
        signal.removeEventListener('abort', abort)
        if (value) resolve(value)
        else reject(Error('Dropbox 연결이 취소됐어요. 앱 설정과 권한을 확인해 주세요.'))
      }
      function abort() { finish() }
      function receive(event: MessageEvent) {
        if (event.origin !== location.origin || event.source !== popup || event.data?.state !== state) return
        finish(typeof event.data.code === 'string' ? event.data.code : undefined)
      }
      signal.addEventListener('abort', abort, { once: true })
      window.addEventListener('message', receive)
      popup.location.replace(url)
    })
    popup.close()
    const response = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal,
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId,
        redirect_uri: redirect, code_verifier: verifier }),
    })
    if (!response.ok) throw Error('Dropbox 앱 키와 리디렉션 주소를 확인해 주세요.')
    return response.json()
  } finally { popup.close() }
}

export async function connect(provider: Provider, id: string, signal: AbortSignal) {
  if (!validClientId(provider, id)) throw Error('공개 앱 ID 형식을 확인해 주세요.')
  signal.throwIfAborted()
  const result = await (provider === 'google' ? googleLogin(id, signal) : dropboxLogin(id, signal))
  signal.throwIfAborted()
  const ttl = Number(result.expires_in)
  if (!result.access_token || !Number.isFinite(ttl) || ttl <= 30) throw Error('로그인을 완료하지 못했어요. 다시 연결해 주세요.')
  const session = { provider, token: result.access_token, expires: Date.now() + (ttl - 30) * 1000 }
  sessions.set(provider, session)
  sessionEvents.dispatchEvent(new Event('change'))
  return session
}
