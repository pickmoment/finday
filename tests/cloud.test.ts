import test from 'node:test'
import assert from 'node:assert/strict'
import { cloudStorage, SessionExpired, type CloudSession, type Provider } from '../src/cloud.ts'
import { connect, currentSession, disconnect, dropboxAuthorization, validClientId } from '../src/cloudAuth.ts'
import { createBackup, parseBackup } from '../src/backup.ts'
import { demoEntries } from '../src/demo.ts'

const now = new Date('2026-12-30T07:00:00.011Z')
const signal = new AbortController().signal
const demo = createBackup(demoEntries(now.getTime()), now)
const name = 'finday-demo-2026-12-30T07-00-00-011Z.json'
const older = name.replace('12-30', '12-29')
const personal = name.replace('demo', 'personal')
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
  const row = (id:string, filename:string, when = now) => google
    ? { id, name:filename, modifiedTime:when.toISOString() }
    : { id, name:filename, server_modified:when.toISOString(), '.tag':'file' }

  test(provider + '는 새 파일로 한글 장부를 백업하고 원본과 동일하게 복원한다', async () => {
    let stored = ''
    const storage = cloudStorage(session(provider), true, signal, async (input,init) => {
      const url = new URL(String(input))
      const headers = new Headers(init?.headers)
      assert.equal(init?.credentials,'omit')
      assert.equal(init?.redirect,'error')
      assert.equal(init?.signal,signal)
      assert.equal(headers.get('Authorization'),'Bearer test-only')
      assert.equal(url.origin,google?'https://www.googleapis.com':'https://content.dropboxapi.com')
      assert.ok(!url.href.includes('test-only'))
      if (init?.body) {
        assert.equal(init.method,'POST')
        const text = String(init.body)
        if (google) {
          assert.equal(url.searchParams.get('uploadType'),'multipart')
          const boundary = headers.get('Content-Type')!.split('boundary=')[1]
          const sections = text.split('--' + boundary)
          assert.equal(JSON.parse(sections[1].split('\r\n\r\n')[1]).name,name)
          stored = sections[2].split('\r\n\r\n')[1].trimEnd()
        } else {
          const args = JSON.parse(headers.get('Dropbox-API-Arg')!)
          assert.equal(args.path,'/'+name)
          assert.equal(args.mode,'add')
          assert.equal(args.strict_conflict,true)
          stored = text
        }
        return Response.json(row('file_id',name))
      }
      if (google) assert.ok(url.href.endsWith('/file_id?alt=media'))
      else assert.deepEqual(JSON.parse(headers.get('Dropbox-API-Arg')!),{path:'file_id'})
      return new Response(stored)
    })
    const file = await storage.upload(demo, now)
    assert.equal(file.name,name)
    assert.equal(stored,demo)
    const restored = parseBackup(await storage.download(file))
    assert.deepEqual(restored.entries, demoEntries(now.getTime()))
    assert.equal(restored.exportedAt,now.getTime())
    assert.throws(() => parseBackup('{"app":"FinDay","entries":[]}'))
  })

  test(provider + '는 페이지를 모두 읽고 현재 장부의 백업만 최신순으로 표시한다', async () => {
    let count = 0
    const storage = cloudStorage(session(provider), true, signal, async (input,init) => {
      count++
      const url = new URL(String(input))
      const cursor = google ? url.searchParams.get('pageToken') : JSON.parse(String(init?.body)).cursor
      if (count === 2) assert.equal(cursor,'next')
      const rows = count === 1 ? [row('old',older,new Date('2026-12-29')),row('other',personal),row('unrelated','finday-demo-notes.json')]
        : [row('latest',name)]
      return Response.json(google ? {files:rows,nextPageToken:count===1?'next':undefined}
        : {entries:rows,has_more:count===1,cursor:'next'})
    })
    assert.deepEqual((await storage.list()).map(f=>f.id),['latest','old'])
    assert.equal(count,2)
  })

  test(provider + '는 만료된 연결, 권한 오류와 잘못된 응답을 처리한다', async () => {
    const expired = cloudStorage({...session(provider),expires:0},false,signal,async()=>assert.fail())
    await assert.rejects(expired.list(),SessionExpired)
    const withStatus = (status:number) => cloudStorage(session(provider),false,signal,async()=>Response.json({},{status}))
    await assert.rejects(withStatus(401).list(),SessionExpired)
    await assert.rejects(withStatus(403).upload(demo,now), /권한/)
    await assert.rejects(withStatus(200).list(),/목록/)
    await assert.rejects(withStatus(200).upload(demo,now),/파일 저장 결과/)
  })

  test(provider + '는 처음 한 파일만 만들고 같은 파일에 다음 기록을 저장한다', async () => {
    const id = 'a'.repeat(32)
    const filename = `finday-sync-${id}.json`
    const fileId = 'file-id'
    const rows = new Map<string, ReturnType<typeof row> & { [key: string]: string }>()
    const requests: string[] = []
    const revisionField = google ? 'version' : 'rev'
    const storage = cloudStorage(session(provider), 'book-trip', signal, async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/generateIds')) return Response.json({ ids: [fileId] })
      if (google && url.pathname.endsWith('/' + fileId) && !url.pathname.startsWith('/upload/')) {
        return Response.json(rows.get(fileId), { headers: { ETag: '"drive-' + rows.get(fileId)!.version + '"' } })
      }
      if (url.pathname.includes('/upload')) {
        const headers = new Headers(init?.headers)
        const previous = rows.get(fileId)
        if (google) {
          assert.equal(init?.method, previous ? 'PATCH' : 'POST')
          const boundary = headers.get('Content-Type')!.split('boundary=')[1]
          const sections = String(init?.body).split('--' + boundary)
          const metadata = JSON.parse(sections[1].split('\r\n\r\n')[1])
          assert.equal(metadata.name, filename)
          assert.equal(metadata.id, previous ? undefined : fileId)
          if (previous) {
            assert.ok(url.pathname.endsWith('/' + fileId))
            assert.equal(headers.get('If-Match'), '"drive-' + previous.version + '"')
          }
        } else {
          const args = JSON.parse(headers.get('Dropbox-API-Arg')!)
          assert.equal(args.path, '/' + filename)
          if (previous && args.mode.update !== previous.rev) return new Response(null, { status: 409 })
          assert.deepEqual(args.mode, previous ? { '.tag': 'update', update: previous.rev } : 'add')
          assert.equal(args.autorename, false)
        }
        requests.push(init!.method!)
        const saved = { ...row(fileId, filename), [revisionField]: String(requests.length) }
        rows.set(fileId, saved)
        return Response.json(saved)
      }
      const backup = name.replace('demo', 'book-trip')
      const listed = [...rows.values(), row('other', filename.replace(id, 'd'.repeat(32))), row('backup', backup)]
      return Response.json(google ? { files: listed } : { entries: listed, has_more: false })
    })
    const reserved = await storage.reserveSyncId()
    const first = await storage.saveSync(id, demo, undefined, reserved)
    const second = await storage.saveSync(id, demo, first)
    await assert.rejects(storage.saveSync(id, demo, first), /변경/)
    const third = await storage.saveSync(id, demo, second)
    assert.equal(third.id, first.id)
    assert.equal(third.name, first.name)
    assert.equal(third.revision, '3')
    assert.equal(rows.size, 1)
    assert.deepEqual(requests, google ? ['POST', 'PATCH', 'PATCH'] : ['POST', 'POST', 'POST'])
    assert.deepEqual(await storage.listSync(id), [third])
    assert.deepEqual((await storage.list()).map(file => file.id), ['backup'])
  })
}

test('Google Drive는 이전 형식의 파일을 같은 ID에서 이름과 내용만 갱신한다', async () => {
  const cloudId = 'a'.repeat(32)
  const oldName = `finday-sync-${cloudId}-${'b'.repeat(32)}.json`
  const newName = `finday-sync-${cloudId}.json`
  const old = { id: 'existing-file', name: oldName, modifiedTime: now.toISOString(), version: '11' }
  const storage = cloudStorage(session('google'), false, signal, async (input, init) => {
    const url = new URL(String(input))
    if (url.searchParams.has('q')) return Response.json({ files: [old] })
    assert.ok(url.pathname.endsWith('/existing-file'))
    if (!url.pathname.startsWith('/upload/')) return Response.json(old)
    assert.equal(init?.method, 'PATCH')
    assert.ok(String(init.body).includes(newName))
    return Response.json({ ...old, name: newName, version: '12' })
  })
  const [legacy] = await storage.listSync(cloudId)
  assert.equal(legacy.legacy?.version, 'b'.repeat(32))
  const migrated = await storage.saveSync(cloudId, demo, legacy)
  assert.equal(migrated.id, old.id)
  assert.equal(migrated.name, newName)
})
