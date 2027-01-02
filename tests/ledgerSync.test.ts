import test from 'node:test'
import assert from 'node:assert/strict'
import { findCloudLedgers, legacyHeads, syncAction } from '../src/ledgerSync.ts'
import { cloudStorage, type CloudSyncFile } from '../src/cloud.ts'
import { createBackup } from '../src/backup.ts'
import type { Entry } from '../src/types.ts'

const account: Entry = { type: 'account', id: 'cash', name: '여행', kind: 'cash', cash: 43000, at: 100, recordedAt: 100 }
const newer: Entry = { type: 'deposit', id: 'deposit', accountId: account.id, amount: 1000, reason: '예산 추가', at: 200, recordedAt: 200 }

test('장부 동기화는 한쪽만 바뀌면 갱신하고 양쪽의 기록이 다르면 충돌을 표시한다', () => {
  assert.equal(syncAction(2, 1, 'original', 'original', [account, newer], [account]), 'push')
  assert.equal(syncAction(1, 1, 'remote', 'original', [account], [account, newer]), 'pull')
  assert.equal(syncAction(2, 1, 'remote', 'original', [account], [account, newer]), 'conflict')
  assert.equal(syncAction(2, 1, 'remote', 'original', [account, newer], [account, newer]), 'same')
  assert.equal(syncAction(2, 1, 'original', 'original', [], [account]), 'push')
})

const revision = (version: string, parents: string[], modified: number): CloudSyncFile =>
  ({ id: version, name: version, cloudId: 'trip', legacy: { version, parents }, modified })

test('늦게 업로드된 다른 기기의 기록을 유지하고 두 버전을 명시적으로 선택한 뒤에만 갱신한다', () => {
  const root = revision('root', [], 1)
  const first = revision('first', ['root'], 2)
  const latest = revision('latest', ['first'], 4)
  const concurrent = revision('concurrent', ['root'], 3)
  const files = [latest, concurrent, first, root]

  assert.deepEqual(legacyHeads(files).map(file => file.version), ['latest', 'concurrent'])
  const resolved = revision('resolved', ['latest', 'concurrent'], 5)
  assert.deepEqual(legacyHeads([resolved, ...files]).map(file => file.version), ['resolved'])
  assert.throws(() => legacyHeads([latest, concurrent, root]), /누락/)
})

test('클라우드 장부 찾기는 같은 장부의 이전 버전 파일보다 현재 파일을 우선한다', async () => {
  const id = 'a'.repeat(32)
  const version = 'b'.repeat(32)
  const legacyName = `finday-sync-${id}-${'c'.repeat(32)}-${'d'.repeat(32)}.json`
  const fixedName = `finday-sync-${id}.json`
  const modified = new Date('2026-12-31T01:00:00Z').toISOString()
  const storage = cloudStorage({ provider: 'google', token: 'test-only', expires: Infinity }, 'personal',
    new AbortController().signal, async input => {
      const url = new URL(String(input))
      if (url.searchParams.get('alt') === 'media') {
        assert.ok(url.pathname.endsWith('/current'))
        return Response.json({ ...JSON.parse(createBackup([account])), ledger: { id, version, name: '여행' } })
      }
      return Response.json({ files: [
        { id: 'legacy', name: legacyName, modifiedTime: modified },
        { id: 'current', name: fixedName, modifiedTime: modified, version: '9' },
      ] })
    })
  const [ledger] = await findCloudLedgers(storage)
  assert.equal(ledger.name, '여행')
  assert.deepEqual(ledger.heads.map(file => file.version), [version])
})
