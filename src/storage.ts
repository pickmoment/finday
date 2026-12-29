import type { Entry } from './types'

export type StorageSlot = 'personal' | 'demo'
export type StoredPortfolio = { revision: number; data: Entry[] }

const databaseName = 'finday'
const storeName = 'portfolios'
const notificationKey = 'finday-storage-change'
let opening: Promise<IDBDatabase> | undefined
let channel: BroadcastChannel | undefined

function database(): Promise<IDBDatabase> {
  if (opening) return opening
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) request.result.createObjectStore(storeName)
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); opening = undefined }
      db.onclose = () => { opening = undefined }
      resolve(db)
    }
  }).catch(error => { opening = undefined; throw error })
  return opening
}

export class StorageConflictError extends Error {
  constructor() {
    super('다른 탭에서 자료를 변경했어요. 최신 내용을 확인하고 다시 저장해 주세요.')
    this.name = 'StorageConflictError'
  }
}

export async function readPortfolio(slot: StorageSlot): Promise<StoredPortfolio | null> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readonly')
    const request = transaction.objectStore(storeName).get(slot)
    transaction.oncomplete = () => resolve(request.result ?? null)
    transaction.onabort = () => reject(transaction.error ?? new Error('저장된 자료를 읽지 못했어요.'))
  })
}

function notifications() {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    try { channel = new BroadcastChannel(notificationKey) } catch { /* Storage events provide a fallback. */ }
  }
  return channel
}

function notify(slot: StorageSlot, revision: number) {
  const bus = notifications()
  if (bus) {
    try { bus.postMessage(slot); return } catch { /* Storage events provide a fallback. */ }
  }
  try { localStorage.setItem(notificationKey, JSON.stringify([slot, revision])) } catch { /* Reload on visibility change. */ }
}

export async function writePortfolio(slot: StorageSlot, data: Entry[], expectedRevision: number): Promise<number> {
  const db = await database()
  const nextRevision = expectedRevision + 1
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    const request = store.get(slot)
    let failure: Error | undefined
    request.onsuccess = () => {
      if ((request.result?.revision ?? 0) !== expectedRevision) {
        failure = new StorageConflictError()
        transaction.abort()
        return
      }
      try { store.put({ revision: nextRevision, data } satisfies StoredPortfolio, slot) }
      catch (error) { failure = error instanceof Error ? error : new Error('자료를 저장하지 못했어요.'); transaction.abort() }
    }
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('자료를 저장하지 못했어요.'))
  })
  notify(slot, nextRevision)
  return nextRevision
}

export function subscribePortfolio(slot: StorageSlot, callback: () => void) {
  const bus = notifications()
  const onMessage = (event: MessageEvent) => { if (event.data === slot) callback() }
  const onStorage = (event: StorageEvent) => { if (event.key === notificationKey) callback() }
  const onVisible = () => { if (!document.hidden) callback() }
  bus?.addEventListener('message', onMessage)
  window.addEventListener('storage', onStorage)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    bus?.removeEventListener('message', onMessage)
    window.removeEventListener('storage', onStorage)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
