export type Provider = 'dropbox' | 'google'
export type CloudFile = { id: string; name: string; modified: number }
export type CloudSession = { provider: Provider; token: string; expires: number }
export const providerNames = { dropbox: 'Dropbox', google: 'Google Drive' }

const drive = 'https://www.googleapis.com/drive/v3/files'
const dropbox = 'https://api.dropboxapi.com/2/files/'
const content = 'https://content.dropboxapi.com/2/files/'
const prefix = (demo: boolean) => 'finday-' + (demo ? 'demo-' : 'personal-')

export class SessionExpired extends Error {
  constructor() { super('연결이 만료됐어요. 다시 연결해 주세요.') }
}

function fileInfo(value: unknown, demo: boolean): CloudFile | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const { id, name } = row
  const modified = Date.parse(String(row.modifiedTime ?? row.server_modified))
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !Number.isFinite(modified)) return null
  if (!name.startsWith(prefix(demo)) || !/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.json$/.test(name.slice(prefix(demo).length))) return null
  return { id, name, modified }
}

export function cloudStorage(session: CloudSession, demo: boolean, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const google = session.provider === 'google'
  async function request(url: string, init: RequestInit = {}) {
    if (Date.now() >= session.expires) throw new SessionExpired()
    const response = await fetcher(url, {
      ...init, headers: { ...init.headers, Authorization: 'Bearer ' + session.token },
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal,
    })
    if (response.status === 401) throw new SessionExpired()
    if (response.status === 403) throw Error('앱의 파일 권한과 저장 공간을 확인해 주세요.')
    if (response.status === 404 || response.status === 409) throw Error('파일이 변경됐거나 경로가 잘못됐어요. 목록을 새로고침해 주세요.')
    if (!response.ok) throw Error(providerNames[session.provider] + ' 요청에 실패했어요. HTTP ' + response.status)
    return response
  }

  async function list() {
    const files: CloudFile[] = []
    const cursors = new Set<string>()
    let cursor = ''
    do {
      let response: Response
      if (google) {
        const query = new URLSearchParams({
          q: "trashed = false and name contains '" + prefix(demo) + "' and mimeType = 'application/json'",
          spaces: 'drive', fields: 'nextPageToken,files(id,name,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '100',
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
        const file = fileInfo(row, demo)
        if (file) files.push(file)
      }
      cursor = google ? page.nextPageToken ?? '' : page.has_more ? page.cursor : ''
      if (typeof cursor !== 'string' || cursors.has(cursor)) throw Error('다음 백업 목록을 읽을 수 없어요.')
      cursors.add(cursor)
    } while (cursor)
    return files.sort((a, b) => b.modified - a.modified)
  }

  async function upload(json: string, now: Date) {
    const name = prefix(demo) + now.toISOString().replace(/[:.]/g, '-') + '.json'
    let response: Response
    if (google) {
      const boundary = 'finday_' + crypto.randomUUID()
      const part = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
      const body = part + JSON.stringify({ name, mimeType: 'application/json' }) + '\r\n' +
        part + json + '\r\n--' + boundary + '--\r\n'
      response = await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime', {
        method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body,
      })
    } else {
      response = await request(content + 'upload', {
        method: 'POST', body: json,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': JSON.stringify({ path: '/' + name, mode: 'add', autorename: false, strict_conflict: true }),
        },
      })
    }
    const saved = fileInfo(await response.json(), demo)
    if (!saved || saved.name !== name) throw Error('백업 결과를 확인하지 못했어요. 목록을 새로고침해 주세요.')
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
  return { list, upload, download }
}
