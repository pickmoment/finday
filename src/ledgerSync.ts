import { createBackup, parseBackup } from './backup.ts'
import { cloudId, cloudStorage, type CloudRevision } from './cloud.ts'
import { maxLedgerName, readPortfolio, writeSyncLink, type Ledger } from './storage.ts'
import type { CloudSession } from './cloud.ts'
import type { Entry } from './types.ts'

type Remote = ReturnType<typeof cloudStorage>
export type SyncChoice = { version: string; heads: CloudRevision[] }
export type SyncResult = { synced: number } | { conflict: CloudRevision[] }

export function syncHeads(files: CloudRevision[]) {
  const known = new Set(files.map(file => file.version))
  const parents = new Set(files.flatMap(file => file.parents))
  if ([...parents].some(parent => !known.has(parent))) {
    throw Error('이 장부의 동기화 파일이 누락됐어요. 클라우드 파일을 확인해 주세요.')
  }
  const heads = files.filter(file => !parents.has(file.version))
  if (files.length && !heads.length) throw Error('클라우드의 장부 변경 이력을 읽을 수 없어요.')
  return [...new Map(heads.map(file => [file.version, file])).values()]
}

const comparisonDate = new Date(0)
export function syncAction(localRevision: number, baseRevision: number, head: string, base: string,
  local: Entry[], remote: Entry[]) {
  if (localRevision === baseRevision && head === base) return 'current'
  if (createBackup(local, comparisonDate) === createBackup(remote, comparisonDate)) return 'same'
  if (head === base) return 'push'
  if (localRevision === baseRevision) return 'pull'
  return 'conflict'
}

export async function readSyncSnapshot(storage: Remote, file: CloudRevision) {
  const text = await storage.download(file)
  const ledger = JSON.parse(text.replace(/^\uFEFF/, '')).ledger
  if (ledger?.id !== file.cloudId || ledger?.version !== file.version ||
    typeof ledger?.name !== 'string' || !ledger.name.trim() || ledger.name.length > maxLedgerName) {
    throw Error('이 파일의 동기화 장부 정보를 확인하지 못했어요.')
  }
  return { name: ledger.name, ...parseBackup(text) }
}

async function publish(storage: Remote, id: string, name: string, entries: Entry[], parents: CloudRevision[]) {
  const version = cloudId()
  const backup = JSON.parse(createBackup(entries))
  return storage.uploadSync(id, version, parents.map(file => file.version), JSON.stringify({
    ...backup, ledger: { id, version, name },
  }))
}

async function publishAfter(storage: Remote, id: string, name: string, entries: Entry[], heads: CloudRevision[]) {
  // Files are immutable. Joining two heads at a time keeps the filename short
  // and leaves edits uploaded by another device during this operation visible.
  const parents = [...heads]
  while (parents.length > 2) {
    const joined = await publish(storage, id, name, entries, parents.splice(0, 2))
    parents.unshift(joined)
  }
  return publish(storage, id, name, entries, parents)
}

export async function syncLedger(ledger: Ledger, session: CloudSession, signal: AbortSignal,
  choice?: SyncChoice): Promise<SyncResult | undefined> {
  const saved = await readPortfolio(ledger.id)
  const previous = saved?.links?.[session.provider]
  if (!saved || !previous) return
  const storage = cloudStorage(session, ledger.id, signal)
  const files = await storage.listSync(previous.cloudId)
  const heads = syncHeads(files)
  if (previous.head && !files.some(file => file.version === previous.head)) {
    throw Error('연결한 장부의 파일을 찾을 수 없어요. 로그인한 계정과 클라우드 파일을 확인해 주세요.')
  }
  let entries = saved.data
  let incoming: Entry[] | undefined
  let head: CloudRevision
  if (choice) {
    if (heads.length !== choice.heads.length || heads.some(file => !choice.heads.some(old => old.version === file.version))) {
      return { conflict: heads }
    }
    if (choice.version !== 'local') {
      const selected = heads.find(file => file.version === choice.version)
      if (!selected) return { conflict: heads }
      entries = (await readSyncSnapshot(storage, selected)).entries
      incoming = entries
    }
    head = await publishAfter(storage, previous.cloudId, ledger.name, entries, heads)
  } else if (heads.length > 1) {
    return { conflict: heads }
  } else if (!heads.length) {
    head = await publish(storage, previous.cloudId, ledger.name, entries, [])
  } else {
    head = heads[0]
    if (head.version === previous.head && previous.revision === saved.revision) return { synced: Date.now() }
    const remote = (await readSyncSnapshot(storage, head)).entries
    const action = syncAction(saved.revision, previous.revision, head.version, previous.head, entries, remote)
    if (action === 'conflict') return { conflict: heads }
    if (action === 'push') head = await publish(storage, previous.cloudId, ledger.name, entries, heads)
    if (action === 'pull') incoming = remote
  }
  signal.throwIfAborted()
  await writeSyncLink(ledger.id, session.provider, previous, {
    cloudId: previous.cloudId, head: head.version, revision: saved.revision,
  }, incoming)
  return { synced: Date.now() }
}

export async function findCloudLedgers(storage: Remote) {
  const books = new Map<string, CloudRevision[]>()
  for (const file of await storage.listSync()) {
    const versions = books.get(file.cloudId)
    if (versions) versions.push(file)
    else books.set(file.cloudId, [file])
  }
  const result = []
  for (const [id, versions] of books) {
    const heads = syncHeads(versions)
    const newest = heads[0]
    const { name } = await readSyncSnapshot(storage, newest)
    result.push({ id, name, heads })
  }
  return result
}
