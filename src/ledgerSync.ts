import { createBackup, parseBackup } from './backup.ts'
import { cloudId, cloudStorage, type CloudRevision, type CloudSyncFile } from './cloud.ts'
import { maxLedgerName, readPortfolio, writeSyncLink, type Ledger } from './storage.ts'
import type { CloudSession } from './cloud.ts'
import type { Entry } from './types.ts'

type Remote = ReturnType<typeof cloudStorage>
export type SyncChoice = { version: string; heads: CloudRevision[] }
export type SyncResult = { synced: number } | { conflict: CloudRevision[] }

export function legacyHeads(files: CloudSyncFile[]) {
  const snapshots = files.flatMap(file => file.legacy ? [{ ...file, version: file.legacy.version, parents: file.legacy.parents }] : [])
  const known = new Set(snapshots.map(file => file.version))
  const parents = new Set(snapshots.flatMap(file => file.parents))
  if ([...parents].some(parent => !known.has(parent))) {
    throw Error('이 장부의 동기화 파일이 누락됐어요. 클라우드 파일을 확인해 주세요.')
  }
  const heads = snapshots.filter(file => !parents.has(file.version))
  if (snapshots.length && !heads.length) throw Error('클라우드의 장부 변경 이력을 읽을 수 없어요.')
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

export async function readSyncSnapshot(storage: Remote, file: CloudSyncFile) {
  const text = await storage.download(file)
  const payload = JSON.parse(text.replace(/^\uFEFF/, '')) as { ledger?: Record<string, unknown> } | null
  const ledger = payload?.ledger
  if (ledger?.id !== file.cloudId || typeof ledger?.version !== 'string' || !/^[a-f0-9]{32}$/.test(ledger.version) ||
    (file.legacy && ledger.version !== file.legacy.version) ||
    typeof ledger?.name !== 'string' || !ledger.name.trim() || ledger.name.length > maxLedgerName) {
    throw Error('이 파일의 동기화 장부 정보를 확인하지 못했어요.')
  }
  return { name: ledger.name, version: ledger.version, ...parseBackup(text) }
}

async function remoteState(storage: Remote, files: CloudSyncFile[]) {
  const current = files.filter(file => !file.legacy)
  if (current.length > 1) throw Error('같은 장부의 동기화 파일이 여러 개 있어요. 클라우드에서 파일을 확인해 주세요.')
  if (!current.length) return { heads: legacyHeads(files) }
  const file = current[0]
  const snapshot = await readSyncSnapshot(storage, file)
  return { file, snapshot, heads: [{ ...file, version: snapshot.version }] }
}

async function publish(storage: Remote, id: string, name: string, version: string, entries: Entry[],
  target?: CloudSyncFile, reservedId?: string) {
  const backup = JSON.parse(createBackup(entries))
  return storage.saveSync(id, JSON.stringify({
    ...backup, ledger: { id, version, name },
  }), target, reservedId)
}

export async function syncLedger(ledger: Ledger, session: CloudSession, signal: AbortSignal,
  choice?: SyncChoice): Promise<SyncResult | undefined> {
  const saved = await readPortfolio(ledger.id)
  let previous = saved?.links?.[session.provider]
  if (!saved || !previous) return
  const storage = cloudStorage(session, ledger.id, signal)
  const files = await storage.listSync(previous.cloudId)
  const { file, snapshot, heads } = await remoteState(storage, files)
  const base = previous.head
  const missingKnownFile = previous.fileId && (file ? file.id !== previous.fileId : base)
  if (missingKnownFile ||
    (!file && base && !files.some(file => file.legacy?.version === base))) {
    throw Error('연결한 장부의 파일을 찾을 수 없어요. 로그인한 계정과 클라우드 파일을 확인해 주세요.')
  }
  let entries = saved.data
  let incoming: Entry[] | undefined
  let version: string | undefined
  let name = ledger.name
  let write = !file
  if (choice) {
    if (heads.length !== choice.heads.length || heads.some(file => !choice.heads.some(old => old.version === file.version))) {
      return { conflict: heads }
    }
    if (choice.version === 'local') {
      write = true
    } else {
      const selected = heads.find(file => file.version === choice.version)
      if (!selected) return { conflict: heads }
      const remote = snapshot ?? await readSyncSnapshot(storage, selected)
      incoming = entries = remote.entries
      version = remote.version
      name = remote.name
    }
  } else if (heads.length > 1) {
    return { conflict: heads }
  } else if (heads.length) {
    const remote = snapshot ?? await readSyncSnapshot(storage, heads[0])
    const action = syncAction(saved.revision, previous.revision, remote.version, previous.head, entries, remote.entries)
    if (action === 'conflict') return { conflict: heads }
    if (action === 'push') {
      write = true
    } else {
      version = remote.version
      name = remote.name
      if (action === 'pull') incoming = entries = remote.entries
    }
  }
  version ??= cloudId()
  // Every device upgrading a Drive ledger selects the same legacy root.
  // Subsequent edits target the single file selected by its provider ID.
  const root = !file ? files.filter(item => item.legacy?.parents.length === 0)
    .sort((a, b) => a.name.localeCompare(b.name))[0] : undefined
  const target = file ?? root
  let reservedId: string | undefined
  if (write && !target) {
    reservedId = previous.fileId ?? await storage.reserveSyncId()
    if (reservedId && !previous.fileId) {
      // Retrying a Drive create after a lost response must reuse its file ID.
      const pending = { ...previous, fileId: reservedId }
      await writeSyncLink(ledger.id, session.provider, previous, pending)
      previous = pending
    }
  }
  const savedFile = write ? await publish(storage, previous.cloudId, name, version, entries, target, reservedId) : file!
  signal.throwIfAborted()
  if (!incoming && previous.fileId === savedFile.id && previous.head === version && previous.revision === saved.revision) {
    return { synced: Date.now() }
  }
  await writeSyncLink(ledger.id, session.provider, previous, {
    cloudId: previous.cloudId, fileId: savedFile.id, head: version, revision: saved.revision,
  }, incoming)
  return { synced: Date.now() }
}

export async function findCloudLedgers(storage: Remote) {
  const books = new Map<string, CloudSyncFile[]>()
  for (const file of await storage.listSync()) {
    const versions = books.get(file.cloudId)
    if (versions) versions.push(file)
    else books.set(file.cloudId, [file])
  }
  const result = []
  for (const [id, versions] of books) {
    const { heads, snapshot } = await remoteState(storage, versions)
    const { name } = snapshot ?? await readSyncSnapshot(storage, heads[0])
    result.push({ id, name, heads })
  }
  return result
}
