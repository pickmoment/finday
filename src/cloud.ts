export type Provider = 'dropbox' | 'google'
export type CloudFile = { id: string; name: string; modified: number; revision?: string }
export type CloudSyncFile = CloudFile & { cloudId: string; legacyVersion?: string }
export type CloudSession = { provider: Provider; token: string; expires: number }
export const providerNames = { dropbox: 'Dropbox', google: 'Google Drive' }

const drive = 'https://www.googleapis.com/drive/v3/files'
const driveUpload = 'https://www.googleapis.com/upload/drive/v3/files'
const dropbox = 'https://api.dropboxapi.com/2/files/'
const content = 'https://content.dropboxapi.com/2/files/'
const syncPrefix = 'finday-sync-'
const syncName = /^finday-sync-([a-f0-9]{32})\.json$/
const snapshotName = /^finday-sync-([a-f0-9]{32})-([a-f0-9]{32})(?:-[a-f0-9]{32}){0,2}\.json$/
const driveId = /^[a-zA-Z0-9_-]{1,128}$/
const driveFields = 'id,name,modifiedTime,version'

export function cloudId() { return crypto.randomUUID().replaceAll('-', '') }
export function syncFileName(id: string) { return syncPrefix + id + '.json' }

export function syncFileReference(provider: Provider, value: string) {
  const input = value.trim()
  if (provider === 'dropbox') {
    const name = input.replace(/^\//, '')
    if (syncName.test(name) || snapshotName.test(name)) return '/' + name
    throw Error('Dropbox 장부의 파일 이름을 입력해 주세요.')
  }
  if (driveId.test(input)) return input
  try {
    const url = new URL(input)
    const id = /^\/file\/d\/([^/]+)(?:\/.*)?$/.exec(url.pathname)?.[1] ??
      (url.pathname === '/open' ? url.searchParams.get('id') : null)
    if (url.origin === 'https://drive.google.com' && id && driveId.test(id)) return id
  } catch { /* Try the input again after correcting the link. */ }
  throw Error('Google Drive 장부의 파일 ID 또는 링크를 입력해 주세요.')
}

export class SessionExpired extends Error {
  constructor() { super('연결이 만료됐어요. 다시 연결해 주세요.') }
}

class CloudFileChanged extends Error {
  constructor() { super('클라우드 파일이 변경됐어요. 다시 동기화해 주세요.') }
}

class CloudFileMissing extends Error {
  constructor() { super('클라우드에서 장부 파일을 찾을 수 없어요. 파일과 로그인한 계정을 확인해 주세요.') }
}

function fileInfo(value: unknown): CloudFile | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const { id, name } = row
  const modified = Date.parse(String(row.modifiedTime ?? row.server_modified))
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !Number.isFinite(modified)) return null
  const revision = row.version ?? row.rev
  return typeof revision === 'string' ? { id, name, modified, revision } : { id, name, modified }
}

function syncFileInfo(file: CloudFile): CloudSyncFile | null {
  const current = syncName.exec(file.name)
  if (current) return { ...file, cloudId: current[1] }
  const match = snapshotName.exec(file.name)
  return match ? { ...file, cloudId: match[1], legacyVersion: match[2] } : null
}

export function cloudStorage(session: CloudSession, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const google = session.provider === 'google'
  async function request(url: string, init: RequestInit = {}) {
    if (Date.now() >= session.expires) throw new SessionExpired()
    const response = await fetcher(url, {
      ...init, headers: { ...init.headers, Authorization: 'Bearer ' + session.token },
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal,
    })
    if (response.status === 401) throw new SessionExpired()
    if (response.status === 403) throw Error('앱의 파일 권한과 저장 공간을 확인해 주세요.')
    if (response.status === 404) throw new CloudFileMissing()
    if (response.status === 409 && url === dropbox + 'get_metadata') {
      const data = await response.json().catch(() => null)
      if (data?.error?.['.tag'] === 'path' && data.error.path?.['.tag'] === 'not_found') throw new CloudFileMissing()
    }
    if (response.status === 409 || response.status === 412) throw new CloudFileChanged()
    if (!response.ok) throw Error(providerNames[session.provider] + ' 요청에 실패했어요. HTTP ' + response.status)
    return response
  }

  async function getSyncFile(reference: string) {
    try {
      const response = google
        ? await request(drive + '/' + encodeURIComponent(reference) + '?fields=' + driveFields + ',trashed')
        : await request(dropbox + 'get_metadata', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: reference }),
        })
      const value = await response.json()
      if (value?.trashed) throw new CloudFileMissing()
      const file = fileInfo(value)
      const synced = file && syncFileInfo(file)
      if (!synced || (google && synced.id !== reference)) throw Error('FinDay 장부 동기화 파일을 선택해 주세요.')
      return synced
    } catch (err) {
      if (err instanceof CloudFileMissing) return null
      throw err
    }
  }

  async function uploadFile(name: string, json: string, previous?: CloudFile, newId?: string) {
    let response: Response
    if (google) {
      const target = previous ? '/' + encodeURIComponent(previous.id) : ''
      const headers: Record<string, string> = {}
      if (previous) {
        const metadata = await request(drive + target + '?fields=' + driveFields + ',trashed')
        const current = await metadata.json()
        if (!previous.revision || current.version !== previous.revision || current.name !== previous.name || current.trashed) {
          throw new CloudFileChanged()
        }
        const etag = metadata.headers.get('ETag')
        if (etag) headers['If-Match'] = etag
      }
      const boundary = 'finday_' + crypto.randomUUID()
      const part = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
      const body = part + JSON.stringify({ id: newId, name, mimeType: 'application/json' }) + '\r\n' +
        part + json + '\r\n--' + boundary + '--\r\n'
      response = await request(driveUpload + target + '?uploadType=multipart&fields=' + driveFields, {
        method: previous ? 'PATCH' : 'POST', headers: { ...headers, 'Content-Type': 'multipart/related; boundary=' + boundary }, body,
      })
    } else {
      if (previous && !previous.revision) throw new CloudFileChanged()
      const mode = previous ? { '.tag': 'update', update: previous.revision } : 'add'
      response = await request(content + 'upload', {
        method: 'POST', body: json,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': JSON.stringify({ path: '/' + name, mode, autorename: false, strict_conflict: true }),
        },
      })
    }
    const saved = fileInfo(await response.json())
    const expectedId = previous?.id ?? newId
    if (!saved || saved.name !== name || (expectedId && saved.id !== expectedId)) {
      throw Error('파일 저장 결과를 확인하지 못했어요. 다시 동기화해 주세요.')
    }
    return saved
  }

  async function download(file: CloudFile) {
    const response = google
      ? await request(drive + '/' + encodeURIComponent(file.id) + '?alt=media')
      : await request(content + 'download', {
          method: 'POST', headers: { 'Dropbox-API-Arg': JSON.stringify({ path: file.id }) },
        })
    return response.text()
  }

  async function reserveSyncId() {
    if (!google) return
    const response = await request(drive + '/generateIds?count=1&space=drive')
    const id = (await response.json())?.ids?.[0]
    if (typeof id !== 'string' || !driveId.test(id)) throw Error('Google Drive 파일 ID를 받지 못했어요.')
    return id
  }

  async function saveSync(id: string, json: string, previous?: CloudSyncFile, newId?: string) {
    const name = syncFileName(id)
    if (!syncName.test(name) || (previous && previous.cloudId !== id)) throw Error('동기화 파일 이름을 확인하지 못했어요.')
    // Dropbox can create the fixed path atomically. Drive reuses an existing
    // legacy file during migration because Drive permits duplicate filenames.
    const target = previous?.legacyVersion && !google ? undefined : previous
    return { ...await uploadFile(name, json, target, newId), cloudId: id }
  }
  return { getSyncFile, download, reserveSyncId, saveSync }
}
