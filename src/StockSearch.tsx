import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { searchInstruments, searchMycors, type Instrument } from './mycors'
import type { Quote } from './types'
import { dateTime, pct, won } from './ui'

export function StockSearch({ select }: { select?: (stock: Instrument) => void }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<(Instrument & { quote?: Quote; change?: number })[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  function reset(value: string) {
    active.current?.abort()
    active.current = null
    setBusy(false)
    setResults([])
    setMessage('')
    setQuery(value)
  }

  async function search() {
    if (!query.trim() || active.current) return
    reset(query)
    if (!navigator.onLine) { setMessage('인터넷 연결을 확인해 주세요.'); return }
    const controller = new AbortController()
    active.current = controller
    const timer = window.setTimeout(() => controller.abort(), 12_000)
    setBusy(true)
    try {
      const lookup = select ? searchInstruments : searchMycors
      const stocks = await lookup(query, controller.signal)
      if (active.current !== controller) return
      setResults(stocks)
      if (!stocks.length) setMessage('일치하는 국내·미국 종목이 없어요.')
    } catch {
      if (active.current === controller) setMessage(controller.signal.aborted ? '요청 시간이 초과됐어요.' : '검색 결과를 불러오지 못했어요. 다시 시도해 주세요.')
    } finally {
      window.clearTimeout(timer)
      if (active.current === controller) { active.current = null; setBusy(false) }
    }
  }

  return <section className="stock-search" aria-label={select ? '종목 검색' : '종목 시세 검색'}>
    {select && <strong>종목 검색</strong>}
    <div className="split">
      <input type="search" aria-label="종목명 또는 코드" placeholder="삼성전자, 005930, AAPL" autoComplete="off" maxLength={40}
        value={query} onChange={e => reset(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void search() }
        }} />
      <button type="button" className="btn primary" disabled={!query.trim() || busy} onClick={search}><Search size={16}/>{busy ? '조회 중' : '검색'}</button>
    </div>
    <small className="muted">mycors · Alpha Square에 검색어를 보내요. {select ? '선택하면 종목명, 코드와 거래 통화가 입력돼요.' : '정규장 시세는 지연될 수 있어요.'}</small>
    <div role="status" className="small-text">{message || (results.length ? '검색 결과 ' + results.length + '건' + (select ? '' : ' · 전일 대비') : '')}</div>
    {results.length > 0 && <div className="stock-results">
      {results.map(stock => {
        const { quote, change, currency } = stock
        const content = <>
          <span><strong>{stock.name}</strong><small>{stock.code} · {stock.market.toUpperCase()}</small></span>
          <span>{select ? <span className="badge">{currency} · 선택</span> : quote ? <>
            <strong>{won(quote.price, currency)}</strong>
            {change !== undefined && <small className={change > 0 ? 'positive' : change < 0 ? 'negative' : ''}>{pct(change)}</small>}
            <small>{quote.source === 'delayed' && '참고 · '}{dateTime(quote.at)}</small>
          </> : '시세 없음'}</span>
        </>
        return select
          ? <button key={stock.key} type="button" className="split" onClick={() => { select(stock); reset('') }}>{content}</button>
          : <div key={stock.key} className="split">{content}</div>
      })}
    </div>}
  </section>
}
