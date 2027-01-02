export type Provider = 'dropbox' | 'google'
export type CloudFile = { id: string; name: string; modified: number; revision?: string }
export type CloudSyncFile = CloudFile & { cloudId: string; legacy?: { version: string; parents: string[] } }
export type CloudRevision = CloudSyncFile & { version: string }
export type CloudSession = { provider: Provider; token: string; expires: number }
export const providerNames = { dropbox: 'Dropbox', google: 'Google Drive' }

const drive = 'https://www.googleapis.com/drive/v3/files'
const driveUpload = 'https://www.googleapis.com/upload/drive/v3/files'
const dropbox = 'https://api.dropboxapi.com/2/files/'
const content = 'https://content.dropboxapi.com/2/files/'
const backupPrefix = (slot: boolean | string) => 'finday-' + (typeof slot === 'string' ? slot : slot ? 'demo' : 'personal') + '-'
const syncPrefix = 'finday-sync-'
const syncName = /^finday-sync-([a-f0-9]{32})\.json$/
const snapshotName = /^finday-sync-([a-f0-9]{32})-([a-f0-9]{32})((?:-[a-f0-9]{32}){0,2})\.json$/
const driveFields = 'id,name,modifiedTime,version'

export function cloudId() { return crypto.randomUUID().replaceAll('-', '') }

export class SessionExpired extends Error {
  constructor() { super('연결이 만료됐어요. 다시 연결해 주세요.') }
}

class CloudFileChanged extends Error {
  constructor() { super('클라우드 파일이 변경됐어요. 다시 동기화해 주세요.') }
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
  return match ? { ...file, cloudId: match[1], legacy: { version: match[2], parents: match[3].split('-').slice(1) } } : null
}

export function cloudStorage(session: CloudSession, slot: boolean | string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const google = session.provider === 'google'
  const prefix = backupPrefix(slot)
  const isBackup = (name: string) => name.startsWith(prefix) &&
    /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.json$/.test(name.slice(prefix.length))
  async function request(url: string, init: RequestInit = {}) {
    if (Date.now() >= session.expires) throw new SessionExpired()
    const response = await fetcher(url, {
      ...init, headers: { ...init.headers, Authorization: 'Bearer ' + session.token },
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal,
    })
    if (response.status === 401) throw new SessionExpired()
    if (response.status === 403) throw Error('앱의 파일 권한과 저장 공간을 확인해 주세요.')
    if (response.status === 412) throw new CloudFileChanged()
    if (response.status === 404 || response.status === 409) throw Error('파일이 변경됐거나 경로가 잘못됐어요. 목록을 새로고침해 주세요.')
    if (!response.ok) throw Error(providerNames[session.provider] + ' 요청에 실패했어요. HTTP ' + response.status)
    return response
  }

  async function listFiles(search: string, matches: (name: string) => boolean) {
    const files: CloudFile[] = []
    const cursors = new Set<string>()
    let cursor = ''
    do {
      let response: Response
      if (google) {
        const query = new URLSearchParams({
          q: "trashed = false and name contains '" + search + "' and mimeType = 'application/json'",
          spaces: 'drive', fields: `nextPageToken,files(${driveFields})`, orderBy: 'modifiedTime desc', pageSize: '100',
        })
        if (cursor) query.set('pageToken', cursor)
        response = await request(drive + '?' + query)
      } else {
        response = await request(dropbox + (cursor ? 'list_folder/continue' : 'list_folder'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cursor ? { cursor } : { path: '', recursive: false }),
        })
      }
      const page = await response.json()
      const rows = google ? page?.files : page?.entries
      if (!Array.isArray(rows)) throw Error('백업 목록을 읽을 수 없어요.')
      for (const row of rows) {
        if (!google && row?.['.tag'] !== 'file') continue
        const file = fileInfo(row)
        if (file && matches(file.name)) files.push(file)
      }
      cursor = google ? page.nextPageToken ?? '' : page.has_more ? page.cursor : ''
      if (typeof cursor !== 'string' || cursors.has(cursor)) throw Error('다음 백업 목록을 읽을 수 없어요.')
      cursors.add(cursor)
    } while (cursor)
    return files.sort((a, b) => b.modified - a.modified)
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
      throw Error('파일 저장 결과를 확인하지 못했어요. 목록을 새로고침해 주세요.')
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

  async function listSync(id?: string) {
    const search = id ? syncPrefix + id : syncPrefix
    const files = await listFiles(search, name => name.startsWith(search) && (syncName.test(name) || snapshotName.test(name)))
    return files.flatMap(file => syncFileInfo(file) ?? [])
  }

  async function reserveSyncId() {
    if (!google) return
    const response = await request(drive + '/generateIds?count=1&space=drive')
    const id = (await response.json())?.ids?.[0]
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('Google Drive 파일 ID를 받지 못했어요.')
    return id
  }

  async function saveSync(id: string, json: string, previous?: CloudSyncFile, newId?: string) {
    const name = syncPrefix + id + '.json'
    if (!syncName.test(name) || (previous && previous.cloudId !== id)) throw Error('동기화 파일 이름을 확인하지 못했어요.')
    // Dropbox can create the fixed path atomically. Drive reuses an existing
    // legacy file during migration because Drive permits duplicate filenames.
    const target = previous?.legacy && !google ? undefined : previous
    return { ...await uploadFile(name, json, target, newId), cloudId: id }
  }
  return {
    list: () => listFiles(prefix, isBackup),
    upload: (json: string, now: Date) => uploadFile(prefix + now.toISOString().replace(/[:.]/g, '-') + '.json', json),
    download, listSync, reserveSyncId, saveSync,
  }
}
