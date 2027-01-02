import test from 'node:test'
import assert from 'node:assert/strict'
import { readSyncSnapshot, syncAction } from '../src/ledgerSync.ts'
import { cloudStorage, syncFileName } from '../src/cloud.ts'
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

test('장부의 직접 저장과 가져오기는 선택한 방향으로만 기록을 보내고 사라질 변경이 있으면 확인한다', () => {
  assert.equal(syncAction(2, 1, 'original', 'original', [account, newer], [account], 'save'), 'push')
  assert.equal(syncAction(1, 1, 'remote', 'original', [account], [account, newer], 'save'), 'conflict')
  assert.equal(syncAction(1, 1, 'remote', 'original', [account], [account, newer], 'load'), 'pull')
  assert.equal(syncAction(2, 1, 'original', 'original', [account, newer], [account], 'load'), 'conflict')
})

test('다른 기기에서는 지정한 파일 ID의 장부를 읽고 파일 이름과 내용의 장부 ID를 확인한다', async () => {
  const id = 'a'.repeat(32)
  const version = 'b'.repeat(32)
  let bodyId = id
  const storage = cloudStorage({ provider: 'google', token: 'test-only', expires: Infinity },
    new AbortController().signal, async input => {
      const url = new URL(String(input))
      assert.equal(url.pathname, '/drive/v3/files/current')
      assert.equal(url.searchParams.has('q'), false)
      if (url.searchParams.get('alt') === 'media') {
        return Response.json({ ...JSON.parse(createBackup([account])), ledger: { id: bodyId, version, name: '여행' } })
      }
      return Response.json({ id: 'current', name: syncFileName(id), modifiedTime: '2026-12-31T01:00:00Z', version: '9' })
    })
  const file = await storage.getSyncFile('current')
  const imported = await readSyncSnapshot(storage, file!)
  assert.equal(imported.name, '여행')
  assert.equal(imported.version, version)
  assert.deepEqual(imported.entries, [account])
  bodyId = 'c'.repeat(32)
  await assert.rejects(readSyncSnapshot(storage, file!), /장부 정보/)
})
