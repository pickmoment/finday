import type { Entry } from './types'

import type { Provider } from './cloud'

export type StorageSlot = 'personal' | 'demo' | `book-${string}`
export type Ledger = { id: StorageSlot; name: string }
export type SyncLink = { cloudId: string; fileId?: string; head: string; revision: number }
type SyncLinks = Partial<Record<Provider, SyncLink>>
export type StoredPortfolio = { revision: number; data: Entry[]; links?: SyncLinks }

export const defaultLedger: Ledger = { id: 'personal', name: '내 장부' }
export const demoLedger: Ledger = { id: 'demo', name: '예시 장부' }

const databaseName = 'finday'
const storeName = 'portfolios'
const notificationKey = 'finday-storage-change'
const catalogKey = 'ledger-catalog'
const localNotifications = new EventTarget()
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

async function read<T>(key: string): Promise<T | null> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readonly')
    const request = transaction.objectStore(storeName).get(key)
    transaction.oncomplete = () => resolve(request.result ?? null)
    transaction.onabort = () => reject(transaction.error ?? new Error('저장된 자료를 읽지 못했어요.'))
  })
}

export const readPortfolio = (slot: StorageSlot) => read<StoredPortfolio>(slot)
export async function readLedgers() { return await read<Ledger[]>(catalogKey) ?? [defaultLedger] }

function notifications() {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    try { channel = new BroadcastChannel(notificationKey) } catch { /* Storage events provide a fallback. */ }
  }
  return channel
}

function notify(key: string) {
  localNotifications.dispatchEvent(new Event(key))
  const bus = notifications()
  if (bus) {
    try { bus.postMessage(key); return } catch { /* Storage events provide a fallback. */ }
  }
  try { localStorage.setItem(notificationKey, JSON.stringify([key, Date.now(), Math.random()])) } catch { /* Reload on visibility change. */ }
}

async function change<T>(update: (store: IDBObjectStore, catalog: Ledger[], done: (value: T) => void, abort: (error: unknown) => void) => void): Promise<T> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    const request = store.get(catalogKey)
    let result: T
    let failure: unknown
    const done = (value: T) => { result = value }
    const abort = (error: unknown) => { failure = error; transaction.abort() }
    request.onsuccess = () => {
      try { update(store, request.result ?? [defaultLedger], done, abort) }
      catch (error) { abort(error) }
    }
    transaction.oncomplete = () => resolve(result)
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('자료를 저장하지 못했어요.'))
  })
}

export const maxLedgerName = 40
function ledgerName(name: string) {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > maxLedgerName) throw Error('장부 이름을 1~40자로 입력해 주세요.')
  return trimmed
}

export async function createLedger(name: string, source?: { provider: Provider; cloudId: string; fileId?: string; head: string; data: Entry[] }) {
  const ledger: Ledger = { id: `book-${crypto.randomUUID()}`, name: ledgerName(name) }
  await change<void>((store, catalog, done, abort) => {
    if (!source) {
      store.put([...catalog, ledger], catalogKey)
      done()
      return
    }
    const request = store.getAll()
    request.onsuccess = () => {
      try {
        if (request.result.some(row => row?.links?.[source.provider]?.cloudId === source.cloudId)) {
          throw Error('이미 이 브라우저의 장부에 연결되어 있어요.')
        }
        const link = { cloudId: source.cloudId, fileId: source.fileId, head: source.head, revision: 1 }
        store.put({ revision: 1, data: source.data, links: { [source.provider]: link } } satisfies StoredPortfolio, ledger.id)
        store.put([...catalog, ledger], catalogKey)
        done()
      } catch (error) { abort(error) }
    }
  })
  notify(catalogKey)
  return ledger
}

export async function renameLedger(slot: StorageSlot, name: string) {
  const trimmed = ledgerName(name)
  await change<void>((store, catalog, done) => {
    if (!catalog.some(ledger => ledger.id === slot)) throw new StorageConflictError()
    store.put(catalog.map(ledger => ledger.id === slot ? { ...ledger, name: trimmed } : ledger), catalogKey)
    done()
  })
  notify(catalogKey)
}

export async function deleteLedger(slot: StorageSlot) {
  await change<void>((store, catalog, done) => {
    if (!catalog.some(ledger => ledger.id === slot)) throw new StorageConflictError()
    if (catalog.length < 2) throw Error('최소 한 개의 장부는 남겨야 해요.')
    store.delete(slot)
    store.put(catalog.filter(ledger => ledger.id !== slot), catalogKey)
    done()
  })
  notify(catalogKey)
  notify(slot)
}

function updatePortfolio<T>(slot: StorageSlot, update: (saved: StoredPortfolio, store: IDBObjectStore) => T) {
  return change<T>((store, catalog, done, abort) => {
    if (slot !== 'demo' && !catalog.some(ledger => ledger.id === slot)) throw new StorageConflictError()
    const request = store.get(slot)
    request.onsuccess = () => {
      try { done(update(request.result ?? { revision: 0, data: [] }, store)) }
      catch (error) { abort(error) }
    }
  })
}

export async function writePortfolio(slot: StorageSlot, data: Entry[], expectedRevision: number): Promise<number> {
  const revision = await updatePortfolio(slot, (saved, store) => {
    if (saved.revision !== expectedRevision) throw new StorageConflictError()
    const revision = saved.revision + 1
    store.put({ ...saved, revision, data }, slot)
    return revision
  })
  notify(slot)
  return revision
}

export async function writeSyncLink(slot: StorageSlot, provider: Provider, expected: SyncLink | undefined,
  next: SyncLink | undefined, incoming?: Entry[]) {
  await updatePortfolio(slot, (saved, store) => {
    const previous = saved.links?.[provider]
    if (previous?.cloudId !== expected?.cloudId || previous?.fileId !== expected?.fileId || previous?.head !== expected?.head ||
      previous?.revision !== expected?.revision || (incoming && saved.revision !== next?.revision)) {
      throw new StorageConflictError()
    }
    const links = { ...saved.links }
    if (next) links[provider] = { ...next, revision: next.revision + (incoming ? 1 : 0) }
    else delete links[provider]
    store.put({ revision: saved.revision + (incoming ? 1 : 0), data: incoming ?? saved.data, links }, slot)
  })
  notify(slot)
}

function subscribe(key: string, callback: () => void) {
  const bus = notifications()
  const onMessage = (event: MessageEvent) => { if (event.data === key) callback() }
  const onStorage = (event: StorageEvent) => {
    if (event.key === notificationKey && event.newValue?.startsWith('[' + JSON.stringify(key) + ',')) callback()
  }
  const onVisible = () => { if (!document.hidden) callback() }
  localNotifications.addEventListener(key, callback)
  bus?.addEventListener('message', onMessage)
  window.addEventListener('storage', onStorage)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    localNotifications.removeEventListener(key, callback)
    bus?.removeEventListener('message', onMessage)
    window.removeEventListener('storage', onStorage)
    document.removeEventListener('visibilitychange', onVisible)
  }
}

export const subscribeLedgers = (callback: () => void) => subscribe(catalogKey, callback)
export const subscribePortfolio = (slot: StorageSlot, callback: () => void) => subscribe(slot, callback)
