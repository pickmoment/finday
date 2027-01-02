import { useEffect, useRef, useState } from 'react'
import { cloudId, SessionExpired, type Provider } from './cloud'
import { currentSession, disconnect } from './cloudAuth'
import { syncLedger, type SyncChoice, type SyncMode, type SyncResult } from './ledgerSync'
import { readPortfolio, subscribePortfolio, writePortfolio, writeSyncLink, type Ledger, type SyncLink } from './storage'
import type { Entry } from './types'

type Status = SyncResult | { running: true } | { error: string }

export function useLedgerSync(ledger: Ledger, entries: Entry[] | undefined) {
  const [links, setLinks] = useState<Partial<Record<Provider, SyncLink>>>()
  const [status, setStatus] = useState<Partial<Record<Provider, Status>>>({})
  const active = useRef(new Map<Provider, AbortController>())
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    let disposed = false
    const refresh = () => {
      void readPortfolio(ledger.id).then(saved => {
        if (!disposed) setLinks(saved?.links ?? {})
      }).catch(error => {
        if (!disposed) setStatus({ dropbox: { error: error.message }, google: { error: error.message } })
      })
    }
    const unsubscribe = subscribePortfolio(ledger.id, refresh)
    refresh()
    return () => {
      disposed = true
      mounted.current = false
      for (const controller of active.current.values()) controller.abort()
      unsubscribe()
    }
  }, [ledger.id])

  function report(provider: Provider, next?: Status) {
    if (mounted.current) setStatus(previous => ({ ...previous, [provider]: next }))
  }

  async function run(provider: Provider, options: { choice?: SyncChoice; mode?: SyncMode; start?: boolean } = {}) {
    if (!entries || active.current.has(provider)) return
    const session = currentSession(provider)
    if (!session) { report(provider, { error: new SessionExpired().message }); return }
    if (!navigator.onLine) { report(provider, { error: '인터넷 연결을 확인해 주세요.' }); return }
    const controller = new AbortController()
    const { signal } = controller
    active.current.set(provider, controller)
    report(provider, { running: true })
    let timeout: number | undefined
    async function perform() {
      signal.throwIfAborted()
      timeout = window.setTimeout(() => controller.abort(), 45000)
      if (options.start) {
        const saved = await readPortfolio(ledger.id)
        if (saved?.links?.[provider]) throw Error('이미 동기화가 설정된 장부예요.')
        if (!saved && ledger.id === 'demo') await writePortfolio(ledger.id, entries!, 0)
        await writeSyncLink(ledger.id, provider, undefined, { cloudId: cloudId(), head: '', revision: -1 })
      }
      report(provider, await syncLedger(ledger, session!, signal, options))
    }
    try {
      if (navigator.locks) await navigator.locks.request('finday-sync:' + ledger.id, { signal }, perform)
      else await perform()
    } catch (error) {
      if (error instanceof SessionExpired && currentSession(provider) === session) disconnect(provider)
      report(provider, { error: signal.aborted ? '동기화 시간이 초과됐어요. 다시 시도해 주세요.'
        : error instanceof TypeError ? '클라우드 서비스에 연결하지 못했어요.' : error instanceof Error ? error.message : '장부를 동기화하지 못했어요.' })
    } finally {
      window.clearTimeout(timeout)
      active.current.delete(provider)
    }
  }

  async function unlink(provider: Provider) {
    const previous = links?.[provider]
    if (!previous || active.current.has(provider)) return
    try {
      await writeSyncLink(ledger.id, provider, previous, undefined)
      report(provider)
    } catch (error) {
      report(provider, { error: error instanceof Error ? error.message : '동기화 설정을 해제하지 못했어요.' })
    }
  }

  return { links, status, run, unlink }
}

export type LedgerSync = ReturnType<typeof useLedgerSync>
