import test from 'node:test'
import assert from 'node:assert/strict'
import { cloudStorage, SessionExpired, syncFileName, syncFileReference, type CloudSession, type Provider } from '../src/cloud.ts'
import { connect, currentSession, disconnect, dropboxAuthorization, validClientId } from '../src/cloudAuth.ts'
import { createBackup, parseBackup } from '../src/backup.ts'
import { demoEntries } from '../src/demo.ts'

const now = new Date('2026-12-30T07:00:00.011Z')
const signal = new AbortController().signal
const demo = createBackup(demoEntries(now.getTime()), now)
const session = (provider: Provider): CloudSession => ({ provider, token: 'test-only', expires: Date.now() + 60000 })

test('Dropbox와 Google에 등록하는 값과 Dropbox의 PKCE 로그인 요청을 확인한다', async () => {
  assert.ok(validClientId('google', '1234-abc.apps.googleusercontent.com'))
  assert.ok(!validClientId('google', 'client-secret'))
  assert.ok(validClientId('dropbox', 'exampleAppKey01'))
  const redirect = 'https://example.com/finday/dropbox.html'
  const auth = await dropboxAuthorization('exampleAppKey01', redirect)
  const url = new URL(auth.url)
  assert.equal(url.origin, 'https://www.dropbox.com')
  assert.equal(url.searchParams.get('redirect_uri'), redirect)
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('state'), auth.state)
  assert.match(url.searchParams.get('code_challenge')!, /^[A-Za-z0-9_-]{43}$/)
  assert.ok(!auth.url.includes(auth.verifier))
  assert.notEqual((await dropboxAuthorization('exampleAppKey01', redirect)).state, auth.state)
})

test('Dropbox는 같은 출처의 로그인 창에서 돌아온 요청을 확인하고 앱 비밀키 없이 연결한다', async () => {
  const location = new URL('https://example.com/finday/#notes')
  const original = globalThis.fetch
  let receive: (event: object) => void
  const popup = {
    closed:false,
    close() { this.closed = true },
    location: { replace(url:string) {
      const state = new URL(url).searchParams.get('state')
      receive({origin:location.origin,source:popup,data:{state,code:'sample'}})
    }},
  }
  const browser = Object.assign(globalThis, {location, window:{
    open:()=>popup, setInterval, clearInterval,
    addEventListener(_: string, listener: typeof receive) { receive = listener },
    removeEventListener() {},
  }})
  globalThis.fetch = async (url,init) => {
    assert.equal(url,'https://api.dropboxapi.com/oauth2/token')
    const body = init?.body as URLSearchParams
    assert.equal(body.get('redirect_uri'),'https://example.com/finday/dropbox.html')
    assert.equal(body.get('code'),'sample')
    assert.equal(body.has('client_secret'),false)
    assert.match(body.get('code_verifier')!,/^[A-Za-z0-9_-]{43}$/)
    return Response.json({access_token:'test-only',expires_in:14400})
  }
  try {
    const result = await connect('dropbox','exampleAppKey01',signal)
    assert.equal(currentSession('dropbox'),result)
    assert.ok(popup.closed)
  } finally {
    globalThis.fetch = original
    disconnect('dropbox')
    Reflect.deleteProperty(browser,'window')
    Reflect.deleteProperty(browser,'location')
  }
})

test('Google은 drive.file 권한으로만 연결하며 연결 해제 시 탭의 세션을 비운다', async () => {
  const scope = 'https://www.googleapis.com/auth/drive.file'
  const oauth2 = {
    initTokenClient(config: {scope:string; include_granted_scopes:boolean; callback: (token:object)=>void}) {
      assert.equal(config.scope, scope)
      assert.equal(config.include_granted_scopes, false)
      return { requestAccessToken() { config.callback({scope, access_token:'test-only', expires_in:3600}) } }
    },
  }
  const browser = Object.assign(globalThis, { window: { google: { accounts: { oauth2 } } } })
  try {
    const result = await connect('google','1234-abc.apps.googleusercontent.com',signal)
    assert.equal(currentSession('google'),result)
    assert.ok(result.expires > Date.now())
  } finally {
    disconnect('google')
    Reflect.deleteProperty(browser, 'window')
  }
  assert.equal(currentSession('google'),undefined)
})

for (const provider of ['google', 'dropbox'] as const) {
  const google = provider === 'google'
  const id = 'a'.repeat(32)
  const filename = syncFileName(id)
  const fileId = 'file-id'
  const reference = google ? fileId : '/' + filename

  test(provider + '는 만료된 연결, 찾을 수 없는 파일, 권한 오류를 구분한다', async () => {
    const expired = cloudStorage({ ...session(provider), expires: 0 }, signal, async () => assert.fail())
    await assert.rejects(expired.getSyncFile(reference), SessionExpired)
    const withStatus = (status: number) => cloudStorage(session(provider), signal, async () => Response.json({}, { status }))
    await assert.rejects(withStatus(401).getSyncFile(reference), SessionExpired)
    await assert.rejects(withStatus(403).getSyncFile(reference), /권한/)
    await assert.rejects(withStatus(200).getSyncFile(reference), /장부 동기화 파일/)
    await assert.rejects(withStatus(200).saveSync(id, demo), /파일 저장 결과/)
    const missing = google ? withStatus(404) : cloudStorage(session(provider), signal, async () =>
      Response.json({ error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, { status: 409 }))
    assert.equal(await missing.getSyncFile(reference), null)
  })

  test(provider + '는 목록 없이 장부 파일을 직접 저장하고 같은 파일을 읽는다', async () => {
    const requests: string[] = []
    const revisionField = google ? 'version' : 'rev'
    let stored = ''
    let saved: Record<string, string> | undefined
    const storage = cloudStorage(session(provider), signal, async (input, init) => {
      const url = new URL(String(input))
      const headers = new Headers(init?.headers)
      assert.equal(init?.credentials, 'omit')
      assert.equal(init?.redirect, 'error')
      assert.equal(init?.signal, signal)
      assert.equal(headers.get('Authorization'), 'Bearer test-only')
      assert.equal(url.searchParams.has('q'), false)
      assert.equal(url.pathname.includes('list_folder'), false)
      if (url.pathname.endsWith('/generateIds')) return Response.json({ ids: [fileId] })
      if (google && url.pathname === '/drive/v3/files/' + fileId) {
        if (url.searchParams.get('alt') === 'media') return new Response(stored)
        return Response.json(saved, { headers: { ETag: '"drive-' + saved!.version + '"' } })
      }
      if (!google && url.pathname.endsWith('/get_metadata')) {
        assert.deepEqual(JSON.parse(String(init?.body)), { path: reference })
        return Response.json(saved)
      }
      if (!google && url.pathname.endsWith('/download')) {
        assert.deepEqual(JSON.parse(headers.get('Dropbox-API-Arg')!), { path: fileId })
        return new Response(stored)
      }
      assert.ok(url.pathname.includes('/upload'), 'Unexpected request: ' + url.pathname)
      if (google) {
        assert.equal(init?.method, saved ? 'PATCH' : 'POST')
        const boundary = headers.get('Content-Type')!.split('boundary=')[1]
        const sections = String(init?.body).split('--' + boundary)
        const metadata = JSON.parse(sections[1].split('\r\n\r\n')[1])
        assert.equal(metadata.name, filename)
        assert.equal(metadata.id, saved ? undefined : fileId)
        stored = sections[2].split('\r\n\r\n')[1].trimEnd()
        if (saved) {
          assert.ok(url.pathname.endsWith('/' + fileId))
          assert.equal(headers.get('If-Match'), '"drive-' + saved.version + '"')
        }
      } else {
        const args = JSON.parse(headers.get('Dropbox-API-Arg')!)
        assert.equal(args.path, reference)
        if (saved && args.mode.update !== saved.rev) return new Response(null, { status: 409 })
        assert.deepEqual(args.mode, saved ? { '.tag': 'update', update: saved.rev } : 'add')
        assert.equal(args.autorename, false)
        assert.equal(args.strict_conflict, true)
        stored = String(init?.body)
      }
      requests.push(init!.method!)
      saved = { id: fileId, name: filename, [google ? 'modifiedTime' : 'server_modified']: now.toISOString(),
        [revisionField]: String(requests.length) }
      return Response.json(saved)
    })
    const reserved = await storage.reserveSyncId()
    const first = await storage.saveSync(id, demo, undefined, reserved)
    const second = await storage.saveSync(id, demo, first)
    await assert.rejects(storage.saveSync(id, demo, first), /변경/)
    const third = await storage.saveSync(id, demo, second)
    assert.equal(third.id, first.id)
    assert.equal(third.name, first.name)
    assert.equal(third.revision, '3')
    assert.deepEqual(requests, google ? ['POST', 'PATCH', 'PATCH'] : ['POST', 'POST', 'POST'])
    const file = await storage.getSyncFile(reference)
    assert.deepEqual(file, third)
    const restored = parseBackup(await storage.download(file!))
    assert.deepEqual(restored.entries, demoEntries(now.getTime()))
    assert.equal(restored.exportedAt, now.getTime())
  })
}

test('Google Drive는 직접 연 이전 형식의 파일을 같은 ID에서 갱신한다', async () => {
  const cloudId = 'a'.repeat(32)
  const old = { id: 'existing-file', name: 'finday-sync-' + cloudId + '-' + 'b'.repeat(32) + '.json',
    modifiedTime: now.toISOString(), version: '11' }
  const storage = cloudStorage(session('google'), signal, async (input, init) => {
    const url = new URL(String(input))
    assert.ok(url.pathname.endsWith('/existing-file'))
    if (!url.pathname.startsWith('/upload/')) return Response.json(old)
    assert.equal(init?.method, 'PATCH')
    assert.ok(String(init?.body).includes(syncFileName(cloudId)))
    return Response.json({ ...old, name: syncFileName(cloudId), version: '12' })
  })
  const legacy = await storage.getSyncFile(old.id)
  assert.equal(legacy?.legacyVersion, 'b'.repeat(32))
  const migrated = await storage.saveSync(cloudId, demo, legacy!)
  assert.equal(migrated.id, old.id)
  assert.equal(migrated.name, syncFileName(cloudId))
})

test('다른 기기의 장부 파일을 이름이나 ID로 지정하되 임의의 URL은 요청하지 않는다', () => {
  const name = syncFileName('a'.repeat(32))
  assert.equal(syncFileReference('dropbox', name), '/' + name)
  assert.equal(syncFileReference('google', 'file-id'), 'file-id')
  assert.equal(syncFileReference('google', 'https://drive.google.com/file/d/file-id/view?usp=sharing'), 'file-id')
  assert.equal(syncFileReference('google', 'https://drive.google.com/open?id=file-id'), 'file-id')
  assert.throws(() => syncFileReference('dropbox', '../' + name), /파일 이름/)
  assert.throws(() => syncFileReference('google', 'https://example.com/file/d/file-id/view'), /파일 ID/)
})
