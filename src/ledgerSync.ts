import { createBackup, parseBackup } from './backup.ts'
import { cloudId, cloudStorage, syncFileName, type CloudSession, type CloudSyncFile } from './cloud.ts'
import { maxLedgerName, readPortfolio, writeSyncLink, type Ledger, type SyncLink } from './storage.ts'
import type { Entry } from './types.ts'

type Remote = ReturnType<typeof cloudStorage>
export type SyncMode = 'sync' | 'save' | 'load'
export type SyncChoice = { source: 'local' | 'cloud'; version: string }
export type SyncResult = { synced: number } | { conflict: { version: string; modified: number } }

const comparisonDate = new Date(0)
export function syncAction(localRevision: number, baseRevision: number, head: string, base: string,
  local: Entry[], remote: Entry[], mode: SyncMode = 'sync') {
  if (localRevision === baseRevision && head === base) return 'current'
  if (createBackup(local, comparisonDate) === createBackup(remote, comparisonDate)) return 'same'
  if (mode !== 'load' && head === base) return 'push'
  if (mode !== 'save' && localRevision === baseRevision) return 'pull'
  return 'conflict'
}

export async function readSyncSnapshot(storage: Remote, file: CloudSyncFile) {
  const text = await storage.download(file)
  const payload = JSON.parse(text.replace(/^\uFEFF/, '')) as { ledger?: Record<string, unknown> } | null
  const ledger = payload?.ledger
  if (ledger?.id !== file.cloudId || typeof ledger?.version !== 'string' || !/^[a-f0-9]{32}$/.test(ledger.version) ||
    (file.legacyVersion && ledger.version !== file.legacyVersion) ||
    typeof ledger?.name !== 'string' || !ledger.name.trim() || ledger.name.length > maxLedgerName) {
    throw Error('이 파일의 동기화 장부 정보를 확인하지 못했어요.')
  }
  return { name: ledger.name, version: ledger.version, ...parseBackup(text) }
}

async function linkedFile(storage: Remote, provider: CloudSession['provider'], link: SyncLink) {
  if (provider === 'dropbox') {
    const current = await storage.getSyncFile('/' + syncFileName(link.cloudId))
    if (current) return current
  }
  return link.fileId ? storage.getSyncFile(link.fileId) : null
}

export async function syncLedger(ledger: Ledger, session: CloudSession, signal: AbortSignal,
  { mode = 'sync', choice }: { mode?: SyncMode; choice?: SyncChoice } = {}): Promise<SyncResult | undefined> {
  const saved = await readPortfolio(ledger.id)
  let previous = saved?.links?.[session.provider]
  if (!saved || !previous) return
  const storage = cloudStorage(session, signal)
  const file = await linkedFile(storage, session.provider, previous)
  if (file && file.cloudId !== previous.cloudId) throw Error('이 장부에 연결된 파일이 아니에요.')
  if (!file && (previous.head || mode === 'load' || choice)) {
    throw Error('연결한 장부 파일을 찾을 수 없어요. 로그인한 계정이나 아래의 파일 연결 정보를 확인해 주세요.')
  }

  const remote = file && await readSyncSnapshot(storage, file)
  const conflict = file && remote ? { conflict: { version: remote.version, modified: file.modified } } : undefined
  let write = !file || (!!file.legacyVersion && mode !== 'load')
  let entries = saved.data
  let incoming: Entry[] | undefined
  let version: string | undefined
  let name = ledger.name
  if (remote) {
    if (choice && choice.version !== remote.version) return conflict
    const action = choice
      ? (choice.source === 'local' ? 'push' : 'pull')
      : syncAction(saved.revision, previous.revision, remote.version, previous.head, entries, remote.entries, mode)
    if (action === 'conflict') return conflict
    if (action === 'push') {
      write = true
    } else {
      version = remote.version
      name = remote.name
      if (action === 'pull') incoming = entries = remote.entries
    }
  }

  let savedFile = file
  if (write) {
    let reservedId: string | undefined
    if (!file) {
      reservedId = previous.fileId ?? await storage.reserveSyncId()
      if (reservedId && !previous.fileId) {
        // Retrying a Drive create after a lost response must reuse its file ID.
        const pending = { ...previous, fileId: reservedId }
        await writeSyncLink(ledger.id, session.provider, previous, pending)
        previous = pending
      }
    }
    version ??= cloudId()
    const backup = JSON.parse(createBackup(entries))
    savedFile = await storage.saveSync(previous.cloudId, JSON.stringify({
      ...backup, ledger: { id: previous.cloudId, version, name },
    }), file ?? undefined, reservedId)
  }
  signal.throwIfAborted()
  if (savedFile && version &&
    (incoming || previous.fileId !== savedFile.id || previous.head !== version || previous.revision !== saved.revision)) {
    await writeSyncLink(ledger.id, session.provider, previous, {
      cloudId: previous.cloudId, fileId: savedFile.id, head: version, revision: saved.revision,
    }, incoming)
  }
  return { synced: Date.now() }
}
