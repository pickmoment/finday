import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Book, Commit } from './types'
import { publicFeedUrl, readFeed, requestFeed, trackedCodes } from './feed'
import { isMycorsUrl, mycorsUrl, requestMycors } from './mycors'

const intervalMs = 5 * 60_000
const sample = JSON.stringify({ quotes: [
  { code: '005930', price: 74000, at: '2026-12-29T15:30:00+09:00', delayed: false },
  { code: 'ABC', currency: 'USD', price: 120.55, at: '2026-12-29T10:00:00-05:00', delayed: false }
] }, null, 2)

export function FeedSettings({ url, change }: { url: string; change: (url: string) => void }) {
  const custom = isMycorsUrl(url) ? '' : url
  const [draft, setDraft] = useState(custom)
  const [error, setError] = useState('')
  useEffect(() => { setDraft(custom); setError('') }, [custom])
  function submit(e: FormEvent) {
    e.preventDefault()
    try {
      const next = publicFeedUrl(draft)
      setDraft(isMycorsUrl(next) ? '' : next)
      change(isMycorsUrl(next) ? mycorsUrl : next)
      setError('')
    } catch (err) { setError(err instanceof Error ? err.message : '주소를 확인해 주세요.') }
  }
  return <section className="stack">
    <div className="split"><h3>자동 시세 조회</h3><span className="badge">{custom ? '공개 JSON' : url ? 'mycors' : '꺼짐'}</span></div>
    <div><strong>mycors · Alpha Square</strong>
      <p className="muted small-text">화면을 보는 동안 5분마다 국내·미국 보유 및 관심 종목의 시세를 조회해요. mycors에 종목 코드와 ID만 보내요. 정규장 가격은 지연될 수 있어요.</p>
    </div>
    <div className="actions">
      {!isMycorsUrl(url) && <button type="button" className="btn small primary" onClick={() => change(mycorsUrl)}>{custom ? 'mycors로 변경' : 'mycors 연결'}</button>}
      {url && <button className="btn small" type="button" onClick={() => change('')}>연결 해제</button>}
    </div>
    <details className="small-text" open={!!custom}><summary>공개 JSON 파일로 자동 조회</summary>
    <form className="stack" onSubmit={submit}><label className="field">공개 HTTPS 주소<input type="url" required autoComplete="off" spellCheck={false} placeholder="https://example.com/quotes.json" value={draft} onChange={e => setDraft(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn small" disabled={!draft.trim() || draft.trim() === custom}>{custom ? '주소 저장' : 'JSON 연결'}</button>
    </form>
    <div className="callout">
      <p>브라우저의 교차 출처 읽기(CORS)를 허용하는 공개 HTTPS 주소가 필요해요. 계좌 정보나 종목 목록은 전송하지 않아요.</p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 }}>{sample}</pre>
      <p>통화와 종목 코드별로 한 건씩, 현지 통화 가격과 기준 시각을 제공하세요. currency를 생략하면 원화로 처리해요. 시각은 시간대가 포함된 ISO 8601 또는 Unix 밀리초를 사용해요. 지연 시세와 전일 종가는 delayed 값을 true로 지정하세요.</p>
    </div></details>
  </section>
}

export function useFeed(book: Book, url: string, commit: Commit, paused: boolean) {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [verified, setVerified] = useState<ReadonlyMap<string, number>>(() => new Map())
  const active = useRef<AbortController | null>(null)
  const latest = useRef({ book, url, commit, paused })
  useLayoutEffect(() => { latest.current = { book, url, commit, paused } }, [book, url, commit, paused])
  const codeKey = Array.from(trackedCodes(book)).sort().join(',')

  const cancel = useCallback(() => {
    const controller = active.current
    active.current = null
    controller?.abort()
  }, [])

  const run = useCallback(async (manual: boolean) => {
    const context = latest.current
    if (active.current || document.hidden || (!manual && (!context.url || context.paused))) return
    if (!navigator.onLine) {
      setVerified(new Map())
      setStatus('오프라인이에요. 마지막 시세를 표시해요.')
      return
    }
    const requested = trackedCodes(context.book)
    if (!requested.size) { setStatus('코드를 등록한 보유·관심 종목이 없어요.'); return }
    const controller = new AbortController()
    active.current = controller
    let timedOut = false
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort() }, 12_000)
    const current = () => active.current === controller && latest.current.url === context.url
    setStatus('시세를 확인하고 있어요.')
    setBusy(true)
    try {
      const mycors = !context.url || isMycorsUrl(context.url)
        ? await requestMycors(requested, controller.signal) : null
      const payload = mycors ?? await requestFeed(context.url, controller.signal)
      window.clearTimeout(timeout)
      if (!current() || document.hidden || !navigator.onLine || (!manual && latest.current.paused)) return
      const snapshot = latest.current
      const codes = trackedCodes(snapshot.book)
      const result = readFeed(payload, codes, snapshot.book.quotes, Date.now())
      if (result.quotes.length) await snapshot.commit({ type: 'quotes', quotes: result.quotes })
      if (!current()) return
      setVerified(result.verified)
      const missing = codes.size - result.verified.size - result.older
      setStatus([
        mycors?.failed ? '일부 요청 실패' : '',
        `시세 확인 ${result.verified.size}종목`,
        result.quotes.length ? `새로 반영 ${result.quotes.length}종목` : '',
        result.older ? `조회값이 더 이전이라 기존 시세 유지 ${result.older}종목` : '',
        missing ? `확인 필요 ${missing}종목` : '',
        new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }),
      ].filter(Boolean).join(' · '))
    } catch (err) {
      if (!current()) return
      setVerified(new Map())
      const message = timedOut ? '시세 요청 시간이 초과됐어요.' : err instanceof TypeError ? '시세 주소와 서버의 CORS 설정을 확인해 주세요.' : err instanceof Error ? err.message : '시세를 확인하지 못했어요.'
      setStatus(message)
    } finally {
      window.clearTimeout(timeout)
      if (current()) { active.current = null; setBusy(false) }
    }
  }, [])

  useEffect(() => {
    setVerified(new Map())
    setStatus(url ? '시세 확인 대기' : '자동 조회 꺼짐')
  }, [url, codeKey])

  useEffect(() => {
    setBusy(false)
    if (!codeKey) {
      if (url) setStatus('코드를 등록한 보유·관심 종목이 없어요.')
      return
    }
    function onAvailability() {
      if (!navigator.onLine || document.hidden) {
        cancel()
        setBusy(false)
        if (!navigator.onLine) { setVerified(new Map()); setStatus('오프라인이에요. 마지막 시세를 표시해요.') }
      } else if (url && !paused) void run(false)
    }
    onAvailability()
    const timer = paused || !url ? undefined : window.setInterval(() => { void run(false) }, intervalMs)
    document.addEventListener('visibilitychange', onAvailability)
    window.addEventListener('online', onAvailability)
    window.addEventListener('offline', onAvailability)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onAvailability)
      window.removeEventListener('online', onAvailability)
      window.removeEventListener('offline', onAvailability)
      cancel()
    }
  }, [url, codeKey, paused, run, cancel])

  const staleKeys = useMemo(() => {
    const result = new Set<string>()
    for (const code of trackedCodes(book)) {
      const quote = book.quotes.get(code)
      if (quote?.source === 'auto' && verified.get(code) !== quote.at) result.add(code)
    }
    return result
  }, [book, verified])
  const refresh = useCallback(() => { void run(true) }, [run])
  return { status, refresh, busy, staleKeys, mycors: !url || isMycorsUrl(url) }
}
