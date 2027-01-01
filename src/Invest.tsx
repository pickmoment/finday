import { lazy, Suspense, useId, useRef, useState } from 'react'
import type { ChangeEvent, ComponentPropsWithoutRef, FormEvent, PropsWithChildren, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDownLeft, ArrowUpRight, BookOpen, CalendarDays, ChartCandlestick, Check, ChevronRight, CircleAlert,
  ClipboardList, Pencil, Plus, Search, Trash2, X,
} from 'lucide-react'
import { keyFor, soldCost, threshold } from './ledger'
import { convertMoney, currencyNames, inputAmount, parseAmount, scale, unit } from './money'
import { addQuantity, inputQuantity, parseQuantity, quantityDigits, shareAmount } from './quantity'
import { isForeignTicker, isStockCode, normalizeStockCode } from './stockCode'
import { resolveRate, supportsAutomaticRate } from './exchangeRates'
import type { Account, Action, Book, Commit, Currency, Entry, InvestmentRoute, JournalEntry, Plan, Position, Quote, Stage } from './types'
import { dateTime, fmtQty, Modal, pct, signed, won } from './ui'
import { AccountFilter, useAccountFilter } from './AccountFilter'
import { BrokerAccountPicker } from './BrokerAccountPicker'
import { ListSort } from './ListSort'
import { StockSearch } from './StockSearch'
import { supportsStockChart } from './stockChartData'
import './invest.css'

const StockChart = lazy(() => import('./StockChart'))

type NoteFilter = 'all' | Position['status']
const noteSorts = { latest: '최근 기록순', oldest: '오래된 기록순', name: '종목명순', account: '계좌명순' }
type NoteSort = keyof typeof noteSorts

const noteFilters: { key: NoteFilter; label: string }[] = [
  { key: 'all', label: '전체' },
  { key: 'open', label: '보유 중' },
  { key: 'watch', label: '매수 계획' },
  { key: 'closed', label: '종료' },
]

const quoteSources: Record<Quote['source'], string> = {
  manual: '직접 입력', demo: '예시 시세', auto: '자동 조회', delayed: '지연 시세',
}

const thresholdBadges = {
  stop: ['손절 도달', 'stop'],
  goal: ['익절 도달', 'goal'],
  inside: ['범위 내', 'hold'],
  stale: ['시세 확인 필요', 'review'],
  missing: ['시세 미입력', 'neutral'],
  unplanned: ['계획 미작성', 'neutral'],
} as const

const initialEntry = (position: Position) => position.events.find((event) => event.type === 'open')
const latestAt = (position: Position) => position.events.at(-1)?.at ?? 0
const hasLevels = (plan: Plan) => plan.stop > 0 && plan.goal > 0
const reformatDate = (date: string) => date.replaceAll('-', '.')
const signClass = (amount: number) => amount > 0 ? 'invest-gain' : amount < 0 ? 'invest-loss' : undefined
const stageTitle = (side: Stage['side']) => side === 'buy' ? '분할 매수' : '분할 매도'

function Symbol({ name }: { name: string }) {
  const initial = Array.from(name)[0] ?? '?'
  return <span className="invest-symbol" data-tone={(initial.codePointAt(0) ?? 0) % 4} aria-hidden="true">{initial}</span>
}

function NoteBadge({ position, quote }: { position: Position; quote: Quote | undefined }) {
  if (position.status === 'closed') return <span className="invest-badge">종료</span>
  if (position.status === 'watch') return <span className="invest-badge" data-tone="planned">매수 계획</span>
  const [label, tone] = thresholdBadges[threshold(position, quote)]
  const Icon = tone === 'stop' ? ArrowDownLeft : tone === 'goal' ? ArrowUpRight : tone === 'review' ? CircleAlert : null
  return <span className="invest-badge" data-tone={tone}>{Icon && <Icon size={13} aria-hidden="true" />}{label}</span>
}

function matchesNote(position: Position, accountName: string, query: string) {
  const searchText = [position.name, position.code, position.currency, accountName, position.plan.idea, position.plan.invalidation, ...position.events.flatMap((event) => {
    switch (event.type) {
      case 'open': return [event.plan.idea, event.plan.invalidation]
      case 'plan': return [event.plan.idea, event.plan.invalidation, event.reason]
      case 'buy': case 'sell': case 'hold': return [event.reason]
      default: return []
    }
  })].join(' ').toLocaleLowerCase('ko-KR')
  return query.split(/\s+/).every((term) => searchText.includes(term))
}

export function NotesPage({ book, open }: { book: Book; open: (route: InvestmentRoute) => void }) {
  const [filter, setFilter] = useState<NoteFilter>('all')
  const [sort, setSort] = useState<NoteSort>('latest')
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const term = query.trim().toLocaleLowerCase('ko-KR')
  const noteAccountIds = new Set(book.positions.map(position => position.accountId))
  const accountFilter = useAccountFilter(book.accounts.filter(account => account.kind === 'broker' && (!account.archived || noteAccountIds.has(account.id))))
  const accounts = new Map(book.accounts.map((account) => [account.id, account.name]))
  const accountNotes = book.positions.filter(position => accountFilter.matches(position.accountId))
  const counts: Record<NoteFilter, number> = { all: accountNotes.length, open: 0, watch: 0, closed: 0 }
  for (const position of accountNotes) counts[position.status] += 1
  const emptyAccounts = book.positions.length > 0 && accountNotes.length === 0
  const notes = accountNotes
    .filter((position) => (filter === 'all' || filter === position.status) && matchesNote(position, accounts.get(position.accountId) ?? '', term))
    .sort((left, right) => {
      if (sort === 'oldest') return latestAt(left) - latestAt(right)
      if (sort === 'name') return left.name.localeCompare(right.name, 'ko-KR')
      if (sort === 'account') {
        const leftName = accounts.get(left.accountId) ?? ''
        const rightName = accounts.get(right.accountId) ?? ''
        return leftName.localeCompare(rightName, 'ko-KR') || latestAt(right) - latestAt(left)
      }
      return latestAt(right) - latestAt(left)
    })

  return <section aria-labelledby="investment-notes-title">
    <div className="page-head">
      <div>
        <h1 id="investment-notes-title">투자 노트</h1>
        <p className="muted">매수할 때 세운 계획과 이후의 판단을 돌아보세요.</p>
      </div>
      <div className="actions">
        <button className="btn primary" onClick={() => open({ mode: 'new' })}><Plus size={16} aria-hidden="true" /> 기록 추가</button>
      </div>
    </div>
    <div className="invest-toolbar">
      <div className="invest-filters" role="group" aria-label="투자 노트 상태">
        {noteFilters.map(({ key, label }) => <button key={key} className="invest-filter" aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {label} <small>{counts[key]}</small>
        </button>)}
      </div>
      <div className="invest-list-tools">
        <div className="invest-search" role="search">
          <Search size={16} aria-hidden="true" />
          <input ref={search} type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="투자 노트 검색" placeholder="종목명·코드·메모" />
          {query && <button type="button" aria-label="검색어 지우기" onClick={() => { setQuery(''); search.current?.focus() }}><X size={15} aria-hidden="true" /></button>}
        </div>
        {(book.positions.length > 0 || accountFilter.accounts.length > 0) && <div className="list-controls">
          {book.positions.length > 0 && <ListSort label="투자 노트 정렬" options={noteSorts} value={sort} onChange={setSort} />}
          <AccountFilter filter={accountFilter} />
        </div>}
      </div>
    </div>
    <div className="invest-notes">
      {notes.length === 0 && <div className="invest-empty">
        <span className="invest-empty-icon">{term && !emptyAccounts ? <Search size={22} aria-hidden="true" /> : <BookOpen size={22} aria-hidden="true" />}</span>
        {emptyAccounts ? <>
          <h3>선택한 계좌에 투자 노트가 없어요</h3>
          <button className="btn small" onClick={accountFilter.clear}>전체 계좌 보기</button>
        </> : <>
          <h3>{term ? '검색 결과가 없어요' : accountNotes.length ? '이 상태의 투자 노트가 없어요' : '아직 투자 노트가 없어요'}</h3>
          {term ? <p>검색어를 바꾸거나 필터를 조정해 보세요.</p> : accountNotes.length ?
            <button className="btn small" onClick={() => setFilter('all')}>상태 필터 해제</button> : <>
              <p>기존 보유분을 등록하거나 다음 매수 계획을 적어보세요.</p>
              <button className="btn" onClick={() => open({ mode: 'existing' })}>기존 보유분 등록</button>
            </>}
        </>}
      </div>}
      {notes.map((position) => {
        const { plan, currency } = position
        const accountName = accounts.get(position.accountId)
        return <button key={position.id} className="invest-note" onClick={() => open({ mode: 'detail', id: position.id })}>
          <span className="invest-note-body">
            <span className="invest-note-top">
              <span className="invest-note-heading"><Symbol name={position.name} /><span className="invest-note-name">
                <strong>{position.name}</strong>
                <small>{[position.code, accountName, currency].filter(Boolean).join(' · ')}</small>
              </span></span>
              <NoteBadge position={position} quote={book.quotes.get(position.key)} />
            </span>
            <span className="invest-idea">{plan.idea || '아직 기록한 투자 아이디어가 없어요.'}</span>
            <span className="invest-note-meta">
              {hasLevels(plan) ? <><span>손절 <b>{won(plan.stop, currency)}</b></span><span>익절 <b>{won(plan.goal, currency)}</b></span></> :
                position.status === 'open' && threshold(position, book.quotes.get(position.key)) !== 'unplanned' && <span>계획 미작성</span>}
              {position.status === 'open' && <span>보유 <b>{fmtQty(position.qty)}주</b></span>}
              {position.status === 'closed' && <span>실현손익 <b className={signClass(position.realized)}>{signed(position.realized, currency)}</b></span>}
              {position.status !== 'closed' && plan.review && <span>검토일 <b>{reformatDate(plan.review)}</b></span>}
            </span>
          </span>
          <ChevronRight className="invest-note-arrow" size={18} aria-hidden="true" />
        </button>
      })}
    </div>
  </section>
}

function PriceRange({ position, quote }: { position: Position; quote: Quote | undefined }) {
  const { currency } = position
  const { stop, goal } = position.plan
  const state = threshold(position, quote)
  const hasCurrent = quote && state !== 'stale' && state !== 'missing'
  const progress = hasCurrent ? Math.min(100, Math.max(0, 10 + 80 * (quote.price - stop) / (goal - stop))) : null

  return <div className="invest-range">
    <span className="invest-range-track" aria-hidden="true">
      {progress !== null && <span className="invest-range-current" data-tone={state} style={{ left: `${progress}%` }} />}
    </span>
    <div className="invest-range-labels"><span>손절 <b>{won(stop, currency)}</b></span><span>익절 <b>{won(goal, currency)}</b></span></div>
  </div>
}

function InvestmentHistory({ position, accountCurrency, edit }: { position: Position; accountCurrency: Currency; edit?: (entryId: string) => void }) {
  const { currency } = position
  const entries: { entry: JournalEntry; title: string; memo: string; info?: string; changes?: ReactNode }[] = []
  let priorPlan: Plan | undefined
  let remainingQty = 0
  for (const entry of position.events) {
    switch (entry.type) {
      case 'open':
        priorPlan = entry.plan
        remainingQty = entry.qty
        entries.push({ entry, title: entry.mode === 'watch' ? '매수 계획 작성' : entry.mode === 'existing' ? '기존 보유 등록' : '첫 매수', memo: entry.plan.idea,
          info: entry.mode === 'watch' ? undefined : tradeDescription(entry, currency) })
        break
      case 'buy':
        entries.push({ entry, title: remainingQty ? '추가 매수' : '첫 매수', memo: entry.reason, info: tradeDescription(entry, currency),
          changes: entry.plan ? <PlanChanges previous={priorPlan} current={entry.plan} currency={currency} /> : undefined })
        if (entry.plan) priorPlan = entry.plan
        remainingQty = addQuantity(remainingQty, entry.qty)
        break
      case 'sell':
        remainingQty = addQuantity(remainingQty, -entry.qty)
        entries.push({ entry, title: remainingQty ? '부분 매도' : '전량 매도', memo: entry.reason, info: tradeDescription(entry, currency) })
        break
      case 'hold':
        entries.push({ entry, title: '계속 보유', memo: entry.reason })
        break
      case 'plan':
        entries.push({ entry, title: '계획 변경', memo: entry.reason, changes: <PlanChanges previous={priorPlan} current={entry.plan} currency={currency} /> })
        priorPlan = entry.plan
        break
    }
  }

  return <section className="invest-panel">
    <h3>판단 및 체결 이력</h3>
    <ol className="invest-history">
      {entries.reverse().map(({ entry, title, memo, info, changes }) => <li key={entry.id}>
        <div className="invest-history-heading">
          <h4>{title}{entry.investmentEditedAt !== undefined && <span className="invest-history-edited" title={dateTime(entry.investmentEditedAt)}>수정됨</span>}</h4>
          <div className="invest-history-controls">
            <time dateTime={new Date(entry.at).toISOString()}>{dateTime(entry.at)}</time>
            {edit && <button className="invest-inline-button" type="button" aria-label={`${title} 기록 수정`} onClick={() => edit(entry.id)}><Pencil size={14} aria-hidden="true" />수정</button>}
          </div>
        </div>
        {(info || entry.observed !== undefined) && <p className="invest-subtle">{[info, entry.observed === undefined ? '' : `판단 시세 ${won(entry.observed, currency)}`].filter(Boolean).join(' · ')}</p>}
        {memo && <p className="invest-plan-text">{memo}</p>}
        {'settlement' in entry && entry.settlement !== undefined && <p className="invest-subtle">계좌 {entry.type==='sell'?'입금':'출금'} {won(entry.settlement, entry.settlementCurrency ?? accountCurrency)}</p>}
        {changes}
      </li>)}
    </ol>
  </section>
}

function PlanChanges({ previous, current, currency }: { previous: Plan | undefined; current: Plan; currency: Currency }) {
  const changes = [
    previous?.stop !== current.stop && <span key="stop">손절가 {previous?.stop ? won(previous.stop, currency) : '미설정'} → <b>{current.stop ? won(current.stop, currency) : '미설정'}</b></span>,
    previous?.goal !== current.goal && <span key="goal">익절가 {previous?.goal ? won(previous.goal, currency) : '미설정'} → <b>{current.goal ? won(current.goal, currency) : '미설정'}</b></span>,
    previous?.review !== current.review && <span key="review">검토일 {previous?.review ? reformatDate(previous.review) : '미설정'} → <b>{current.review ? reformatDate(current.review) : '미설정'}</b></span>,
    previous?.idea !== current.idea && <span key="idea">투자 아이디어 변경 · <b>{current.idea || '미작성'}</b></span>,
    (previous?.invalidation ?? '') !== (current.invalidation ?? '') && <span key="invalidation">판단 재검토 조건 변경 · <b>{current.invalidation || '미작성'}</b></span>,
    JSON.stringify(previous?.stages) !== JSON.stringify(current.stages) && <span key="stages">분할 매매 계획 변경</span>,
  ].filter(Boolean)
  return changes.length > 0 && <div className="invest-history-changes">{changes}</div>
}

function tradeDescription({ qty, price, fee, stageId }: { qty: number; price: number; fee: number; stageId?: string }, currency: Currency) {
  return [`${fmtQty(qty)}주 × ${won(price, currency)}`, fee ? `비용 ${won(fee, currency)}` : '', stageId ? '분할 매매 단계 완료' : ''].filter(Boolean).join(' · ')
}

function InvestmentDetail({ book, position, open, editQuotes }: {
  book: Book; position: Position; open: (route: InvestmentRoute) => void; editQuotes: () => void;
}) {
  const { currency, plan } = position
  const account = book.accounts.find(({ id }) => id === position.accountId)
  const quote = book.quotes.get(position.key)
  const quoteIsStale = threshold(position, quote) === 'stale'
  const gain = quote && shareAmount(quote.price, position.qty) - position.cost
  const canTrade = position.status !== 'closed' && account && !account.archived
  const original = initialEntry(position)
  const initial = original?.plan
  const latestHold = [...position.events].reverse().find((event) => event.type === 'hold')
  const planChanged = position.events.some((event) => event.type === 'plan' || (event.type === 'buy' && event.plan))

  return <div className="invest-detail">
    <div className="invest-detail-title">
      <div className="invest-detail-name">
        <Symbol name={position.name} />
        <div><h2>{position.name}</h2><p className="invest-subtle">{[position.code, account?.name, currency].filter(Boolean).join(' · ')}</p></div>
      </div>
      <NoteBadge position={position} quote={quote} />
    </div>

    {position.status !== 'closed' && <section className="invest-summary" aria-label="보유 및 시세 정보">
      <div className="invest-section-title">
        <h3>{position.status === 'watch' ? '종목 시세' : '보유 현황'}</h3>
        <div className="actions">
          <button type="button" className="invest-inline-button" onClick={() => open({ mode: 'chart', id: position.id })}>
            <ChartCandlestick size={15} aria-hidden="true" /> 차트 보기
          </button>
          <button type="button" className="invest-inline-button" onClick={editQuotes}><Search size={14} aria-hidden="true" /> 시세 조회</button>
        </div>
      </div>
      <dl className="invest-data">
        <div>
          <dt>{quoteIsStale ? '마지막 시세' : '현재가'}</dt>
          <dd>{quote ? won(quote.price, currency) : '미입력'}{quote && <span className="invest-quote-source">{quoteSources[quote.source]} · {dateTime(quote.at)}</span>}</dd>
        </div>
        {position.status === 'open' && <>
          <div><dt>평균단가</dt><dd>{won(position.avg, currency)} <span className="invest-subtle">· {fmtQty(position.qty)}주</span></dd></div>
          <div><dt>{quoteIsStale ? '참고 평가손익' : '평가손익'}</dt><dd className={gain === undefined ? undefined : signClass(gain)}>{gain === undefined ? '—' : signed(gain, currency)}</dd></div>
          <div><dt>수익률</dt><dd className={gain === undefined ? undefined : signClass(gain)}>{!position.cost ? '계산 불가' : gain === undefined ? '—' : pct(gain / position.cost)}</dd></div>
        </>}
      </dl>
    </section>}

    {(position.status === 'closed' || position.realized !== 0 || position.events.some((event) => event.type === 'sell')) &&
      <section className="invest-summary"><dl className="invest-data"><div><dt>누적 실현손익</dt><dd className={signClass(position.realized)}>{signed(position.realized, currency)}</dd></div></dl></section>}

    {canTrade && <div className="invest-detail-actions" role="group" aria-label="투자 기록 추가">
      {position.status === 'open' && <button type="button" className="btn" onClick={() => open({ mode: 'hold', id: position.id })}>계속 보유</button>}
      <button type="button" className={`btn${position.status === 'watch' ? ' primary' : ''}`} onClick={() => open({ mode: 'buy', id: position.id })}>
        <Plus size={16} aria-hidden="true" /> {position.status === 'watch' ? '첫 매수 기록' : '추가 매수'}
      </button>
      {position.status === 'open' && <button type="button" className="btn primary" onClick={() => open({ mode: 'sell', id: position.id })}>매도 기록</button>}
    </div>}

    <section className="invest-panel">
      <div className="invest-section-title">
        <h3>{position.status === 'closed' ? '마지막 투자 계획' : '현재 투자 계획'}</h3>
        {canTrade && <button type="button" className="invest-inline-button" onClick={() => open({ mode: 'plan', id: position.id })}>
          <Pencil size={14} aria-hidden="true" /> {hasLevels(plan) ? '계획 변경' : '계획 작성'}
        </button>}
      </div>
      <p className="invest-plan-text">{plan.idea || '기록한 투자 아이디어가 없어요.'}</p>
      {plan.invalidation && <p className="invest-plan-text"><b>판단 재검토 조건</b> · {plan.invalidation}</p>}
      {plan.review && <p className="invest-subtle invest-review-date"><CalendarDays size={13} aria-hidden="true" /> 검토일 {reformatDate(plan.review)}</p>}
      {hasLevels(plan) ? <>
        <PriceRange position={position} quote={position.status === 'closed' ? undefined : quote} />
        {position.status === 'open' && <p className="invest-subtle">기준가 예상 손익 {signed(shareAmount(plan.stop, position.qty) - position.cost, currency)} / {signed(shareAmount(plan.goal, position.qty) - position.cost, currency)}</p>}
      </> : <p className="invest-subtle">손절가와 익절가를 아직 정하지 않았어요.</p>}
      {latestHold && position.status === 'open' && <p className="invest-subtle">마지막 보유 판단 {dateTime(latestHold.at)}</p>}
    </section>

    {planChanged && initial && <section className="invest-panel">
      <h3>최초 투자 계획</h3>
      <p className="invest-plan-text">{initial.idea || '기록한 투자 아이디어가 없어요.'}</p>
      {initial.invalidation && <p className="invest-plan-text"><b>판단 재검토 조건</b> · {initial.invalidation}</p>}
      {hasLevels(initial) && <p className="invest-subtle">손절 {won(initial.stop, currency)} · 익절 {won(initial.goal, currency)}</p>}
      {initial.review && <p className="invest-subtle">검토일 {reformatDate(initial.review)}</p>}
    </section>}

    {plan.stages.length > 0 && <section className="invest-panel">
      <div className="invest-section-title"><h3>분할 매매 계획</h3><span className="invest-subtle">{plan.stages.filter((stage) => stage.done).length}/{plan.stages.length} 완료</span></div>
      <ul className="invest-stage-list">
        {plan.stages.map((stage) => <li key={stage.id} className="invest-stage">
          <div><h4>{stageTitle(stage.side)}</h4><p className="invest-subtle">{won(stage.price, currency)} · {fmtQty(stage.qty)}주</p></div>
          {stage.done ? <span className="invest-badge" data-tone="hold"><Check size={13} aria-hidden="true" /> 완료</span> :
            canTrade && (stage.side === 'buy' || position.qty > 0) ? <button type="button" className="btn small" onClick={() => open({ mode: stage.side, id: position.id, stageId: stage.id })}>체결 기록</button> :
            <span className="invest-badge">대기</span>}
        </li>)}
      </ul>
    </section>}

    <InvestmentHistory position={position} accountCurrency={account?.currency ?? currency}
      edit={account && !account.archived ? entryId => open({ mode: 'edit', id: position.id, entryId }) : undefined} />
    <div className="actions">
      {account && !account.archived && <button type="button" className="btn small" onClick={() => open({ mode: 'move', id: position.id })}>계좌 변경</button>}
      <button type="button" className="btn small danger" onClick={() => open({ mode: 'delete', id: position.id })}>
        <Trash2 size={15} aria-hidden="true" /> 투자 노트 삭제
      </button>
    </div>
  </div>
}

type OpenMode = 'new' | 'existing' | 'watch'
type StageDraft = Omit<Stage, 'price' | 'qty'> & { price: string; qty: string }
type PlanDraft = Omit<Plan, 'stop' | 'goal' | 'stages'> & { stop: string; goal: string; unit: 'price' | 'percent'; stages: StageDraft[] }

function checkTradeQuantity(qty: number) {
  if (!(qty > 0)) throw new Error(`수량을 0보다 크게 소수점 아래 ${quantityDigits}자리까지 입력해 주세요.`)
}

function draftFromPlan(currency: Currency, plan?: Plan): PlanDraft {
  return {
    idea: plan?.idea ?? '',
    invalidation: plan?.invalidation ?? '',
    stop: plan?.stop ? inputAmount(plan.stop, currency) : '',
    goal: plan?.goal ? inputAmount(plan.goal, currency) : '',
    review: plan?.review ?? '',
    unit: 'price',
    stages: plan?.stages.map((stage) => ({ ...stage, price: inputAmount(stage.price, currency), qty: inputQuantity(stage.qty) })) ?? [],
  }
}

function resolveLevel(draft: PlanDraft, field: 'stop' | 'goal', basis: number, currency: Currency) {
  const value = draft[field]
  if (!value) return 0
  return draft.unit === 'percent' ? Math.round(basis * (1 + Number(value) / 100)) : parseAmount(value, currency)
}

function toPriceDraft(draft: PlanDraft, basis: number, currency: Currency): PlanDraft {
  const asPrice = (field: 'stop' | 'goal') => {
    const value = resolveLevel(draft, field, basis, currency)
    return Number.isSafeInteger(value) && value > 0 ? inputAmount(value, currency) : ''
  }
  return { ...draft, unit: 'price', stop: asPrice('stop'), goal: asPrice('goal') }
}

function buildPlan(draft: PlanDraft, basis: number, currency: Currency, required: { idea: boolean; levels: boolean; aroundBasis?: boolean }): Plan {
  const idea = draft.idea.trim()
  const stop = resolveLevel(draft, 'stop', basis, currency)
  const goal = resolveLevel(draft, 'goal', basis, currency)
  if (required.idea && !idea) throw new Error('투자 아이디어를 입력해 주세요.')
  if (draft.unit === 'percent' && (draft.stop || draft.goal) && !(basis > 0)) throw new Error('단가를 먼저 입력해 주세요.')
  if (required.levels || draft.stop || draft.goal) {
    if (!draft.stop || !draft.goal) throw new Error('손절 기준과 익절 기준을 모두 입력해 주세요.')
    if (!Number.isSafeInteger(stop) || !Number.isSafeInteger(goal) || stop <= 0 || stop >= goal) {
      throw new Error('0보다 큰 가격을 입력하고, 익절가는 손절가보다 높게 정해 주세요.')
    }
    if (required.aroundBasis && (stop >= basis || goal <= basis)) throw new Error('손절가는 평균단가보다 낮게, 익절가는 평균단가보다 높게 입력해 주세요.')
  }
  const stages = draft.stages.map(({ price, qty, ...stage }) => {
    const priceValue = parseAmount(price, currency)
    const qtyValue = parseQuantity(qty)
    if (!Number.isSafeInteger(priceValue) || priceValue <= 0 || !(qtyValue > 0)) {
      throw new Error(`분할 매매 계획에 0보다 큰 가격과 수량을 입력해 주세요. 수량은 소수점 아래 ${quantityDigits}자리까지 입력할 수 있어요.`)
    }
    return { ...stage, price: priceValue, qty: qtyValue }
  })
  const invalidation = draft.invalidation?.trim()
  return { idea, stop, goal, review: draft.review, stages, ...(invalidation ? { invalidation } : {}) }
}

function Field({ label, optional, children, hint }: PropsWithChildren<{ label: string; optional?: boolean; hint?: string }>) {
  return <label className="field">
    <span>{label}{optional && <span className="invest-field-optional">선택</span>}</span>
    {children}
    {hint && <small>{hint}</small>}
  </label>
}

function QuantityField({ value, onChange, max }: {
  value: string; onChange: (value: string) => void; max?: number;
}) {
  return <Field label="수량 (주)" hint={`소수점 아래 ${quantityDigits}자리까지 입력할 수 있어요.`}>
    <input type="number" inputMode="decimal" min={10 ** -quantityDigits} max={max} step="any" required value={value} onChange={(event) => onChange(event.target.value)} />
  </Field>
}

function CurrencyInput({ currency, allowZero, ...props }: ComponentPropsWithoutRef<'input'> & { currency: Currency; allowZero?: boolean }) {
  const step = 1 / scale(currency)
  return <input type="number" inputMode={step === 1 ? 'numeric' : 'decimal'} min={allowZero ? 0 : step} step={step} {...props} />
}

function AmountField({ label, currency, value, onChange, allowZero, optional }: {
  label: string; currency: Currency; value: string; onChange: (value: string) => void; allowZero?: boolean; optional?: boolean;
}) {
  return <Field label={`${label} (${unit(currency)})`} optional={optional}>
    <CurrencyInput currency={currency} allowZero={allowZero} required={!optional} value={value} placeholder={optional ? (scale(currency) === 1 ? '0' : '0.00') : undefined} onChange={(event) => onChange(event.target.value)} />
  </Field>
}

function PlanFields({ draft, onChange, basis, currency, ideaRequired, levelsRequired, stageId, chartStock }: {
  draft: PlanDraft; onChange: (draft: PlanDraft) => void; basis: number; currency: Currency; ideaRequired: boolean; levelsRequired: boolean; stageId?: string;
  chartStock?: Pick<Position, 'name' | 'code'>
}) {
  const unitName = useId()
  const [showChart, setShowChart] = useState(false)
  const percent = draft.unit === 'percent'
  const canChart = chartStock?.code && supportsStockChart(currency) && isStockCode(chartStock.code, currency)
  const set = <K extends keyof PlanDraft,>(key: K, value: PlanDraft[K]) => onChange({ ...draft, [key]: value })
  const setStage = (id: string, changes: Partial<StageDraft>) => set('stages', draft.stages.map((stage) => stage.id === id ? { ...stage, ...changes } : stage))
  const asPercent = (amount: number) => String(Number(((amount / basis - 1) * 100).toPrecision(15)))
  const toPercent = () => {
    if (percent || !(basis > 0)) return
    const convert = (field: 'stop' | 'goal') => {
      const minorAmount = resolveLevel(draft, field, basis, currency)
      return minorAmount > 0 ? asPercent(minorAmount) : ''
    }
    onChange({ ...draft, unit: 'percent', stop: convert('stop'), goal: convert('goal') })
  }

  return <section className="invest-form-section invest-plan-section">
    <div className="invest-section-title">
      <h3>투자 계획</h3>
      {canChart && <button type="button" className="invest-inline-button" onClick={() => setShowChart(true)}>
        <ChartCandlestick size={15} aria-hidden="true" /> 차트 참고
      </button>}
    </div>
    {showChart && canChart && chartStock && createPortal(
      <Modal title={(chartStock.name || chartStock.code) + ' 가격 차트'} close={() => setShowChart(false)} wide className="stock-chart-modal">
        <Suspense fallback={<p role="status">차트를 불러오는 중이에요.</p>}>
          <StockChart stock={{ ...chartStock, currency }}
            levels={{ avg: basis, stop: resolveLevel(draft, 'stop', basis, currency), goal: resolveLevel(draft, 'goal', basis, currency) }}
            onUsePrice={!percent || basis > 0 ? (field, minorPrice) => set(field, percent ? asPercent(minorPrice) : inputAmount(minorPrice, currency)) : undefined} />
        </Suspense>
      </Modal>, document.body
    )}
    <Field label="투자 아이디어" optional={!ideaRequired}>
      <textarea value={draft.idea} onChange={(event) => set('idea', event.target.value)} maxLength={500} required={ideaRequired} placeholder="이 종목에 투자하는 이유를 적어 주세요." />
    </Field>
    {(basis > 0 || percent) && <fieldset className="invest-mode-select">
      <legend className="invest-visually-hidden">손절과 익절 기준 입력 단위</legend>
      <label className="invest-mode-choice"><input type="radio" name={unitName} checked={!percent} onChange={() => onChange(toPriceDraft(draft, basis, currency))} /><span>가격 ({unit(currency)})</span></label>
      <label className="invest-mode-choice"><input type="radio" name={unitName} checked={percent} onChange={toPercent} /><span>평균단가 대비 (%)</span></label>
    </fieldset>}
    <div className="invest-fields">
      {(['stop', 'goal'] as const).map((field) => {
        const stop = field === 'stop'
        const caption = stop ? '손절' : '익절'
        const level = resolveLevel(draft, field, basis, currency)
        const props = {
          required: levelsRequired || Boolean(draft[stop ? 'goal' : 'stop']),
          value: draft[field],
          onChange: (event: ChangeEvent<HTMLInputElement>) => set(field, event.target.value),
        }
        return <Field key={field} label={percent ? `${caption} 기준 (%)` : `${caption}가 (${unit(currency)})`} optional={!levelsRequired} hint={percent && draft[field] && level > 0 ? `${caption}가 ${won(level, currency)}` : undefined}>
          {percent ? <input type="number" inputMode="decimal" step="any" placeholder={stop ? '예: -10' : '예: 20'} {...props} /> : <CurrencyInput currency={currency} {...props} />}
        </Field>
      })}
    </div>
    <Field label="판단을 다시 점검할 조건" optional>
      <textarea value={draft.invalidation} onChange={(event) => set('invalidation', event.target.value)} maxLength={500} placeholder="어떤 변화가 생기면 투자 판단을 다시 살펴볼까요?" />
    </Field>
    <Field label="다시 확인할 날짜" optional>
      <input type="date" value={draft.review} onChange={(event) => set('review', event.target.value)} />
    </Field>
    <div className="invest-section-title">
      <h4>분할 매매 계획 <span className="invest-field-optional">선택</span></h4>
      <button type="button" className="invest-inline-button" onClick={() => set('stages', [...draft.stages, { id: crypto.randomUUID(), side: 'buy', price: '', qty: '', done: false }])}>
        <Plus size={15} aria-hidden="true" /> 단계 추가
      </button>
    </div>
    {draft.stages.map((stage, index) => stage.done ? <div className="invest-stage" key={stage.id}>
      <div><h4>{stageTitle(stage.side)}</h4><p className="invest-subtle">{won(parseAmount(stage.price, currency), currency)} · {fmtQty(parseQuantity(stage.qty))}주</p></div>
      <span className="invest-badge" data-tone="hold"><Check size={13} aria-hidden="true" /> 완료</span>
    </div> : <div className="invest-stage-editor" key={stage.id}>
      <div className="invest-stage-editor-heading"><b>{index + 1}단계</b>{stage.id !== stageId && <button type="button" className="invest-icon-button" aria-label={`${index + 1}단계 삭제`} onClick={() => set('stages', draft.stages.filter(({ id }) => id !== stage.id))}><Trash2 size={16} aria-hidden="true" /></button>}</div>
      <div className="invest-fields">
        <Field label="구분"><select value={stage.side} disabled={stage.id === stageId} onChange={(event) => setStage(stage.id, { side: event.target.value === 'sell' ? 'sell' : 'buy' })}><option value="buy">매수</option><option value="sell">매도</option></select></Field>
        <AmountField label="가격" currency={currency} value={stage.price} onChange={(price) => setStage(stage.id, { price })} />
        <QuantityField value={stage.qty} onChange={(qty) => setStage(stage.id, { qty })} />
      </div>
    </div>)}
  </section>
}

function SubmitForm({ commit, action, onBack, onSuccess, submit, effectiveTime = false, danger = false, children }: PropsWithChildren<{
  commit: Commit; action: () => Action | Promise<Action>; onBack: () => void; onSuccess: () => void; submit: string; effectiveTime?: boolean; danger?: boolean;
}>) {
  const [error, setError] = useState('')
  const [effectiveAt, setEffectiveAt] = useState('')
  const [pending, setPending] = useState(false)
  const saving = useRef(false)
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving.current) return
    const form = event.currentTarget
    saving.current = true
    setPending(true)
    setError('')
    try {
      const time = effectiveAt ? new Date(effectiveAt).getTime() : undefined
      if (time !== undefined && (!Number.isFinite(time) || time > Date.now())) throw new Error('적용 시각은 현재 시각 이내로 입력해 주세요.')
      const next = await action()
      if (!form.isConnected) return
      await commit(next, time)
      if (form.isConnected) onSuccess()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '저장하지 못했어요. 다시 시도해 주세요.')
    } finally {
      saving.current = false
      setPending(false)
    }
  }

  return <form onSubmit={onSubmit} className="invest-form">
    {children}
    {effectiveTime && <Field label="적용 시각" optional hint="비워 두면 현재 시각으로 저장돼요. 같은 계좌의 기록은 시간순으로 입력해 주세요.">
      <input type="datetime-local" value={effectiveAt} onChange={(event) => setEffectiveAt(event.target.value)} />
    </Field>}
    {error && <p role="alert" className="invest-error">{error}</p>}
    <div className="invest-form-actions">
      <button type="button" className="btn" onClick={onBack} disabled={pending}>취소</button>
      <button type="submit" className={danger ? 'btn danger' : 'btn primary'} disabled={pending}>{pending ? (danger ? '삭제 중…' : '저장 중…') : submit}</button>
    </div>
  </form>
}

const openOptions: { mode: OpenMode; label: string; description: string }[] = [
  { mode: 'new', label: '신규 매수', description: '입력한 체결 금액과 비용을 계좌 예수금에서 차감합니다.' },
  { mode: 'existing', label: '기존 보유분', description: '현재 보유 수량과 평균단가를 등록합니다. 계좌 예수금은 그대로 유지됩니다.' },
  { mode: 'watch', label: '매수 계획', description: '매수할 종목의 아이디어와 목표를 미리 기록합니다.' },
]

function rateSummary(rates: Book['rates'], ...currencies: Currency[]) {
  return [...new Set(currencies)].flatMap(c => {
    const fx = rates.get(c)
    return fx ? [`1 ${c} = ${fx.rate.toLocaleString('ko-KR', {maximumFractionDigits:6})}원`] : []
  }).join(' · ')
}

// Both forms use the same calculation for the displayed cash and saved settlement.
function useSettlement(account: Account | undefined, currency: Currency, rates: Book['rates'], net: number, selling = false, pendingRate = false) {
  const [actual, setActual] = useState('')
  const [selected, select] = useState<Currency>()
  const payment = selected ?? (account?.balances.has(currency) ? currency : account?.currency ?? currency)
  const balance = account?.balances.get(payment)
  const cross = currency !== payment
  let estimate: number | undefined
  let error = ''
  if (account && !pendingRate && net >= 0 && Number.isSafeInteger(net)) {
    try { estimate = convertMoney(net, currency, payment, rates) }
    catch (reason) { error = reason instanceof Error ? reason.message : '환율을 확인해 주세요.' }
  }
  const value = cross && actual ? parseAmount(actual, payment) : estimate
  const validSettlement = (amount: number | undefined): amount is number =>
    amount !== undefined && Number.isSafeInteger(amount) && (net === 0 ? amount === 0 : amount > 0)
  const valid = validSettlement(value)
  const after = balance !== undefined && valid ? balance + (selling ? value : -value) : undefined
  return {
    payment,
    current: balance !== undefined ? won(balance, payment) : '—',
    reset: () => { setActual(''); select(undefined) },
    fields: (resolvedRates = rates) => {
      const resolved = cross && !actual && resolvedRates !== rates ? convertMoney(net, currency, payment, resolvedRates) : value
      if (cross && !validSettlement(resolved)) throw Error(error || '계좌 결제 금액을 확인해 주세요.')
      return {
        ...(payment !== account?.currency ? { settlementCurrency: payment } : {}),
        ...(cross ? { settlement: resolved } : {}),
      }
    },
    input: account && <>
      {account.balances.size > 1 && <Field label="결제 통화">
        <select value={payment} onChange={e => { select(e.target.value as Currency); setActual('') }}>
          {[...account.balances].map(([c, cash]) => <option key={c} value={c}>{c} · 예수금 {won(cash,c)}</option>)}
        </select>
      </Field>}
      {cross && <Field label={`실제 ${selling?'입금':'출금'}액 (${unit(payment)})`} optional
        hint="비워 두면 수수료를 반영한 금액에 기준 환율을 적용해요. 저장 후 환율을 수정해도 결제액은 유지돼요.">
        <CurrencyInput currency={payment} allowZero={net===0} value={actual} onChange={e=>setActual(e.target.value)}
          placeholder={estimate ? '자동 계산 · '+won(estimate,payment) : '자동 계산'} />
      </Field>}
    </>,
    preview: account && <>
      {cross && <div><dt>{selling?'계좌 입금':'계좌 출금'}</dt><dd>{valid ? won(value, payment) : pendingRate ? '저장 시 최신 환율 적용' : error || '결제액 확인 필요'}</dd></div>}
      <div><dt>예상 예수금</dt><dd className={after !== undefined && after < 0 ? 'invest-loss' : undefined}>{after === undefined ? '—' : won(after, payment)}</dd></div>
    </>,
  }
}

function OpenForm({ mode, book, open, commit, close, addAccount, lastAccountId, rememberAccount }: {
  mode: OpenMode; book: Book; open: (route: InvestmentRoute) => void; commit: Commit; close: () => void; addAccount: () => void;
  lastAccountId: string; rememberAccount: (id: string) => void;
}) {
  const accounts = book.accounts.filter((account) => account.kind === 'broker' && !account.archived)
  const initialAccount = accounts.find(account => account.id === lastAccountId) ?? accounts[0]
  const [kind, setKind] = useState(mode)
  const [accountId, setAccountId] = useState(initialAccount?.id ?? '')
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [qty, setQty] = useState('')
  const [price, setPrice] = useState('')
  const [fee, setFee] = useState('')
  const [plan, setPlan] = useState(() => draftFromPlan(initialAccount?.currency ?? 'KRW'))
  const [currencyChanged, setCurrencyChanged] = useState(false)
  const account = accounts.find((item) => item.id === accountId)
  const [currency, setCurrency] = useState<Currency>(initialAccount?.currency ?? 'KRW')
  const [currencyChoice, setCurrencyChoice] = useState<'account' | 'manual' | 'ticker'>('account')
  const [rate, setRate] = useState('')
  const firstRate = currency !== 'KRW' && !book.rates.has(currency)
  const autoRate = firstRate && supportsAutomaticRate(currency)
  const rates = firstRate && rate.trim() ? new Map(book.rates).set(currency,{rate:Number(rate),at:0}) : book.rates
  const watch = kind === 'watch'
  const existing = kind === 'existing'
  const units = parseQuantity(qty)
  const priceMinor = parseAmount(price, currency)
  const feeMinor = existing ? 0 : parseAmount(fee, currency)
  const paid = shareAmount(priceMinor, units) + feeMinor
  const settlement = useSettlement(account, currency, rates, paid, false, autoRate && !rate.trim())
  const basis = units > 0 ? priceMinor + feeMinor / units : 0
  const stop = resolveLevel(plan, 'stop', basis, currency)
  const stockCode = normalizeStockCode(code)
  const needsForeignCurrency = currency === 'KRW' && isForeignTicker(stockCode)
  const hasCurrencyAmounts = Boolean(price || fee || plan.stop || plan.goal || plan.stages.some(stage => stage.price))
  const key = keyFor(stockCode, name.trim(), currency)
  const duplicate = book.positions.find((position) => position.accountId === accountId && position.key === key && position.status !== 'closed')
  const description = openOptions.find((option) => option.mode === kind)?.description
  const submit = watch ? '매수 계획 저장' : existing ? '보유분 등록' : '매수 기록 저장'

  const chooseCurrency = (next: Currency) => {
    settlement.reset()
    if (next === currency) return
    setCurrency(next)
    setRate('')
    setCurrencyChanged(hasCurrencyAmounts)
    setPrice('')
    setFee('')
    setPlan({ ...plan, unit: 'price', stop: '', goal: '', stages: plan.stages.map((stage) => ({ ...stage, price: '' })) })
  }

  function selectCurrency(next: Currency) {
    setCurrencyChoice('manual')
    if (next !== currency) chooseCurrency(next)
  }

  if (!accounts.length) return <div className="invest-empty">
    <span className="invest-empty-icon"><ClipboardList size={22} aria-hidden="true" /></span>
    <h3>증권 계좌를 먼저 등록해 주세요</h3>
    <p>투자 기록을 저장할 증권 계좌가 필요해요.</p>
    <button type="button" className="btn primary" onClick={addAccount}><Plus size={16} aria-hidden="true" /> 계좌 추가</button>
  </div>

  const buildAction = async (): Promise<Action> => {
    const stock = name.trim()
    if (!stock) throw new Error('종목명을 입력해 주세요.')
    if (!account) throw new Error('증권 계좌를 선택해 주세요.')
    if (stockCode && !isStockCode(stockCode, currency)) {
      throw new Error(needsForeignCurrency ? '미국 종목 티커라면 거래 통화를 USD로 선택해 주세요.'
        : currency === 'KRW' ? '국내 종목 코드는 영문·숫자 6자리로 입력해 주세요.' : '해외 종목 코드를 확인해 주세요.')
    }
    if (duplicate) throw new Error('같은 계좌에 진행 중인 투자 노트가 있어요. 기존 노트에서 기록을 추가해 주세요.')
    if (!watch) checkTradeQuantity(units)
    const planData = buildPlan(plan, watch ? 0 : basis, currency, { idea: !existing, levels: kind === 'new', aroundBasis: kind === 'new' })
    const resolvedRate = firstRate ? await resolveRate(currency, rate) : undefined
    const resolvedRates = resolvedRate === undefined ? rates : new Map(book.rates).set(currency, { rate: resolvedRate, at: 0 })
    return {
      type: 'open', accountId, name: stock, code: stockCode, mode: watch ? 'watch' : existing ? 'existing' : 'buy',
      ...(currency !== account.currency ? {currency} : {}), ...(resolvedRate === undefined ? {} : {rate:resolvedRate}),
      ...(kind === 'new' ? settlement.fields(resolvedRates) : {}),
      qty: watch ? 0 : units, price: watch ? 0 : priceMinor, fee: watch ? 0 : feeMinor,
      plan: planData,
    }
  }

  return <SubmitForm commit={commit} action={buildAction} onBack={close} onSuccess={() => { rememberAccount(accountId); close() }} submit={submit} effectiveTime>
    <fieldset className="invest-mode-select">
      <legend className="invest-visually-hidden">투자 기록 종류</legend>
      {openOptions.map((option) => <label className="invest-mode-choice" key={option.mode}>
        <input type="radio" name="invest-open-mode" value={option.mode} checked={kind === option.mode} onChange={() => {
          if (option.mode === 'watch' && plan.unit === 'percent') {
            setPlan(toPriceDraft(plan, basis, currency))
          }
          setKind(option.mode)
        }} />
        <span>{option.label}</span>
      </label>)}
    </fieldset>
    <p className="invest-subtle">{description}</p>
    <BrokerAccountPicker accounts={accounts} selected={account} balance={settlement.current} onSelect={next => {
      rememberAccount(next.id)
      if (next.id === accountId) return
      setAccountId(next.id)
      if (currencyChoice === 'account') chooseCurrency(next.currency)
      else settlement.reset()
    }} />
    <StockSearch select={stock => {
      selectCurrency(stock.currency)
      setName(stock.name.slice(0, 60))
      setCode(stock.code)
    }}/>
    <div className="invest-fields">
      <Field label="종목명"><input required value={name} onChange={(event) => setName(event.target.value)} maxLength={60} placeholder="예: 삼성전자" /></Field>
      <Field label="종목 코드" optional><input value={code} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={15}
        onChange={event => setCode(event.target.value)} onBlur={event => {
          const normalized = normalizeStockCode(event.currentTarget.value)
          setCode(normalized)
          if (hasCurrencyAmounts) return
          if (currency === 'KRW' && currencyChoice === 'account' && isForeignTicker(normalized)) {
            setCurrencyChoice('ticker')
            chooseCurrency('USD')
          } else if (currencyChoice === 'ticker' && (!normalized || isStockCode(normalized, 'KRW'))) {
            setCurrencyChoice('account')
            chooseCurrency(account?.currency ?? 'KRW')
          }
        }} placeholder={currency === 'KRW' ? '예: 005930, AAPL' : '예: AAPL, BRK.B'} /></Field>
    </div>
    <Field label="거래 통화" hint={needsForeignCurrency ? '미국 종목 티커라면 USD를 선택해 주세요.' : '체결가, 수수료, 시세와 손절·익절 기준에 적용돼요.'}>
      <select value={currency} onChange={event => selectCurrency(event.target.value as Currency)}>
        {Object.entries(currencyNames).map(([code,title])=><option key={code} value={code}>{title} ({code}){account?.balances.has(code as Currency) ? ' · 계좌 통화' : ''}</option>)}
      </select>
    </Field>
    {firstRate ? <Field label={`기준 환율 · 1 ${currency}당 원화`} optional={autoRate} hint={autoRate ? '비워 두면 저장할 때 Frankfurter에서 최신 기준 환율을 가져와요.' : '같은 통화의 모든 계좌와 종목에 적용돼요. 계좌 화면에서 수정할 수 있어요.'}>
      <input type="number" inputMode="decimal" required={!autoRate} min="0.000001" step="0.000001" placeholder={autoRate ? '비워 두면 최신 기준 환율 적용' : '원화 환율 입력'} value={rate} onChange={e=>setRate(e.target.value)} />
    </Field> : account && kind === 'new' && currency!==settlement.payment && <p className="invest-subtle">{rateSummary(rates,currency,settlement.payment)} · 계좌에서 환율 수정</p>}
    {currencyChanged && <p className="invest-subtle" role="status">거래 통화가 바뀌어 이전 금액을 지웠어요. {currency} 기준으로 다시 입력해 주세요.</p>}
    {duplicate && <div className="invest-summary">
      <p className="invest-subtle">이 계좌에서 {duplicate.name} 투자 노트를 작성 중이에요.</p>
      <button type="button" className="invest-inline-button" onClick={() => open({ mode: 'detail', id: duplicate.id })}>기존 노트 열기 <ChevronRight size={15} aria-hidden="true" /></button>
    </div>}
    {!watch && <>
      <div className="invest-fields">
        <AmountField label={existing ? '평균단가' : '체결가'} currency={currency} value={price} onChange={setPrice} allowZero={existing} />
        <QuantityField value={qty} onChange={setQty} />
      </div>
      {!existing && <AmountField label="수수료" currency={currency} value={fee} onChange={setFee} allowZero optional />}
      {!existing && settlement.input}
      {!existing && account && units > 0 && priceMinor > 0 && Number.isSafeInteger(paid) && <dl className="invest-estimates">
        {settlement.preview}
        {stop > 0 && <div><dt>손절 기준 예상 손익</dt><dd className={signClass(shareAmount(stop, units) - paid)}>{signed(shareAmount(stop, units) - paid, currency)}</dd></div>}
      </dl>}
    </>}
    <PlanFields draft={plan} onChange={setPlan} basis={watch ? 0 : basis} currency={currency} ideaRequired={!existing} levelsRequired={kind === 'new'}
      chartStock={{ name: name.trim(), code: stockCode }} />
  </SubmitForm>
}

function TradeForm({ mode, book, position, selectedStageId, commit, close, back }: {
  mode: 'buy' | 'sell'; book: Book; position: Position; selectedStageId?: string; commit: Commit; close: () => void; back: () => void;
}) {
  const { currency } = position
  const selling = mode === 'sell'
  const first = !selling && position.status === 'watch'
  const account = book.accounts.find(({ id }) => id === position.accountId)
  const pendingStages = position.plan.stages.filter((stage) => stage.side === mode && !stage.done)
  const selected = pendingStages.find((stage) => stage.id === selectedStageId)
  const [stageId, setStageId] = useState(selected?.id ?? '')
  const [rebase, setRebase] = useState(false)
  const [price, setPrice] = useState(selected ? inputAmount(selected.price, currency) : '')
  const [qty, setQty] = useState(selected ? inputQuantity(selling ? Math.min(selected.qty, position.qty) : selected.qty) : '')
  const [fee, setFee] = useState('')
  const [reason, setReason] = useState('')
  const [plan, setPlan] = useState(() => draftFromPlan(currency, position.plan))
  const units = parseQuantity(qty)
  const priceMinor = parseAmount(price, currency)
  const proceeds = shareAmount(priceMinor, units)
  const fees = parseAmount(fee, currency)
  const cashEffect = selling ? proceeds - fees : -(proceeds + fees)
  const settlement = useSettlement(account, currency, book.rates, selling ? cashEffect : -cashEffect, selling)
  const remaining = addQuantity(position.qty, selling ? -units : units)
  const basis = !selling && units > 0 ? (position.cost + proceeds + fees) / remaining : 0
  const firstBasis = units > 0 ? priceMinor + fees / units : 0
  const canRebase = !selling && !first && position.avg > 0 && hasLevels(position.plan) && !!position.plan.idea
  const rebased = canRebase && rebase
  const level = (price: number) => rebased ? Math.round(price * basis / position.avg) : price
  const stop = first ? resolveLevel(plan, 'stop', firstBasis, currency) : level(position.plan.stop)
  const goal = level(position.plan.goal)
  const canEstimate = units > 0 && priceMinor > 0 && Number.isSafeInteger(cashEffect) && Number.isFinite(remaining)
  const realized = selling && canEstimate ? cashEffect - soldCost(position, units) : undefined
  const title = selling ? '매도' : first ? '첫 매수' : '추가 매수'

  const selectStage = (id: string) => {
    setStageId(id)
    const stage = pendingStages.find((item) => item.id === id)
    if (!stage) return
    setQty(inputQuantity(selling ? Math.min(stage.qty, position.qty) : stage.qty))
    setPrice(inputAmount(stage.price, currency))
  }

  const buildAction = (): Action => {
    if (position.status === 'closed' || !account || account.archived) throw new Error('기록을 추가할 수 없는 투자 노트예요.')
    checkTradeQuantity(units)
    const updatedPlan = first ? buildPlan(plan, firstBasis, currency, { idea: true, levels: true, aroundBasis: true })
      : rebased ? { ...position.plan, stop, goal } : undefined
    const memo = reason.trim() || (first ? updatedPlan?.idea : '')
    if (!memo) throw new Error(selling ? '매도 이유를 입력해 주세요.' : '추가 매수 이유를 입력해 주세요.')
    return {
      type: mode, positionId: position.id, qty: units, price: priceMinor, fee: fees, reason: memo,
      ...settlement.fields(),
      ...(stageId ? { stageId } : {}), ...(updatedPlan ? { plan: updatedPlan } : {}),
    }
  }

  return <SubmitForm commit={commit} action={buildAction} onBack={back} onSuccess={close} submit={`${title} 기록 저장`} effectiveTime>
    <div className="invest-summary">
      <div className="invest-section-title"><h3>{position.name}</h3><span className="invest-badge">{currency}</span></div>
      <dl className="invest-data">
        <div><dt>{account?.name ?? '증권 계좌'} 예수금</dt><dd>{settlement.current}</dd></div>
        {position.qty > 0 && <div><dt>보유 수량</dt><dd>{fmtQty(position.qty)}주</dd></div>}
      </dl>
    </div>
    {pendingStages.length > 0 && <Field label="분할 매매 계획과 연결" optional hint={stageId ? '저장하면 선택한 단계가 완료로 표시돼요.' : undefined}>
      <select value={stageId} onChange={(event) => selectStage(event.target.value)}>
        <option value="">연결하지 않음</option>
        {pendingStages.map((stage, index) => <option key={stage.id} value={stage.id}>{index + 1}단계 · {won(stage.price, currency)} · {fmtQty(stage.qty)}주</option>)}
      </select>
    </Field>}
    {selling && <fieldset className="invest-mode-select">
      <legend className="invest-visually-hidden">매도 수량 선택</legend>
      <label className="invest-mode-choice"><input type="radio" name="invest-sell-size" checked={units !== position.qty} onChange={() => setQty('')} /><span>직접 입력</span></label>
      <label className="invest-mode-choice"><input type="radio" name="invest-sell-size" checked={units === position.qty} onChange={() => setQty(inputQuantity(position.qty))} /><span>전량 매도</span></label>
    </fieldset>}
    <div className="invest-fields">
      <AmountField label="체결가" currency={currency} value={price} onChange={setPrice} />
      <QuantityField value={qty} onChange={setQty} max={selling ? position.qty : undefined} />
    </div>
    <AmountField label={selling ? '수수료·세금' : '수수료'} currency={currency} value={fee} onChange={setFee} allowZero optional />
    {account && currency!==settlement.payment && <p className="invest-subtle">{rateSummary(book.rates,currency,settlement.payment)} · 계좌에서 환율 수정</p>}
    {settlement.input}
    {canRebase && <Field label="추가 매수 후 손절·익절 기준" hint="매수·매도 단계별 가격은 그대로 유지됩니다.">
      <select value={rebase ? 'rate' : 'price'} onChange={e=>setRebase(e.target.value==='rate')}>
        <option value="price">기존 손절가와 익절가 유지</option>
        <option value="rate">기존 손익률을 새 평균단가에 적용</option>
      </select>
    </Field>}
    {canEstimate && <dl className="invest-estimates">
      {settlement.preview}
      <div><dt>{selling ? '잔여 수량' : '예상 평균단가'}</dt><dd>{selling ? `${fmtQty(remaining)}주` : won(basis, currency)}</dd></div>
      {realized !== undefined && <div><dt>이 매도의 실현손익</dt><dd className={signClass(realized)}>{signed(realized, currency)}</dd></div>}
      {canRebase && <div><dt>손절가 / 익절가</dt><dd>{won(stop, currency)} / {won(goal, currency)}</dd></div>}
      {!selling && stop > 0 && <div><dt>손절 기준 예상 손익</dt><dd className={signClass(shareAmount(stop, remaining) + cashEffect - position.cost)}>{signed(shareAmount(stop, remaining) + cashEffect - position.cost, currency)}</dd></div>}
      {selling && remaining === 0 && <div><dt>저장 후 노트 상태</dt><dd>종료</dd></div>}
    </dl>}
    <Field label={selling ? '매도 이유 및 회고' : '매수 이유'} optional={first}>
      <textarea required={!first} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} placeholder={selling ? '매도한 이유와 이후 참고할 점을 적어 주세요.' : '이번 매수 결정을 내린 이유를 적어 주세요.'} />
    </Field>
    {first && <PlanFields draft={plan} onChange={setPlan} basis={firstBasis} currency={currency} ideaRequired levelsRequired stageId={stageId} />}
  </SubmitForm>
}

function DecisionForm({ mode, position, quote, commit, close, back }: {
  mode: 'plan' | 'hold'; position: Position; quote: Quote | undefined; commit: Commit; close: () => void; back: () => void;
}) {
  const { currency } = position
  const [reason, setReason] = useState('')
  const [draft, setDraft] = useState(() => draftFromPlan(currency, position.plan))
  const updatePlan = mode === 'plan'
  const hasCurrentQuote = quote && threshold(position, quote) !== 'stale'
  const buildAction = (): Action => {
    const memo = reason.trim()
    if (!memo) throw new Error(updatePlan ? '계획을 변경하는 이유를 입력해 주세요.' : '계속 보유하는 이유를 입력해 주세요.')
    return updatePlan
      ? { type: 'plan', positionId: position.id, plan: buildPlan(draft, position.avg, currency, { idea: true, levels: position.status === 'open' }), reason: memo }
      : { type: 'hold', positionId: position.id, reason: memo }
  }

  return <SubmitForm commit={commit} action={buildAction} onBack={back} onSuccess={close} submit={updatePlan ? '투자 계획 저장' : '보유 판단 저장'}>
    <div className="invest-summary">
      <div className="invest-section-title"><h3>{position.name}</h3><NoteBadge position={position} quote={quote} /></div>
      <p className="invest-subtle">{quote ? `${hasCurrentQuote ? '현재가' : '마지막 시세'} ${won(quote.price, currency)} · ${dateTime(quote.at)}` : `시세 미입력 · ${currency}`}</p>
      {!updatePlan && position.plan.idea && <p className="invest-plan-text">{position.plan.idea}</p>}
    </div>
    {!updatePlan && <p className="invest-subtle">계속 보유로 기록한 뒤에도 현재 기준에 따른 상태를 확인할 수 있어요.</p>}
    {updatePlan && <PlanFields draft={draft} onChange={setDraft} basis={position.avg} currency={currency} ideaRequired levelsRequired={position.status === 'open'} chartStock={position} />}
    <Field label={updatePlan ? '계획 변경 사유' : '계속 보유하는 이유'}>
      <textarea required value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder={updatePlan ? '어떤 변화로 계획을 다시 정했나요?' : '처음 세운 판단 기준이 지금도 유효한가요?'} />
    </Field>
  </SubmitForm>
}

type InvestmentEntry = Extract<JournalEntry, { type: 'open' | 'buy' | 'sell' | 'plan' | 'hold' }>

function InvestmentEditForm({ position, entry, account, commit, back }: {
  position: Position; entry: InvestmentEntry; account: Account; commit: Commit; back: () => void;
}) {
  const { currency } = position
  const trade = ((entry.type === 'open' && entry.mode !== 'watch') || entry.type === 'buy' || entry.type === 'sell') ? entry : undefined
  const existing = entry.type === 'open' && entry.mode === 'existing'
  const payment = trade?.settlementCurrency ?? account.currency
  const hasActualSettlement = trade?.settlement !== undefined && !trade.syntheticSettlement
  const previous = position.events.slice(0, position.events.indexOf(entry))
  const wasHeld = previous.some(event => event.type === 'buy' || (event.type === 'open' && event.mode !== 'watch'))
  const originalPlan = 'plan' in entry ? entry.plan : undefined
  const hasReason = 'reason' in entry
  const [qty, setQty] = useState(trade ? inputQuantity(trade.qty) : '')
  const [price, setPrice] = useState(trade ? inputAmount(trade.price, currency) : '')
  const [fee, setFee] = useState(trade ? inputAmount(trade.fee, currency) : '')
  const [actual, setActual] = useState(hasActualSettlement ? inputAmount(trade.settlement!, payment) : '')
  const [reason, setReason] = useState(hasReason ? entry.reason : '')
  const [plan, setPlan] = useState(() => draftFromPlan(currency, originalPlan))
  const units = parseQuantity(qty)
  const basis = trade && !wasHeld && units > 0 ? parseAmount(price, currency) + parseAmount(fee, currency) / units : 0
  const levels = entry.type === 'buy' || (entry.type === 'open' && entry.mode === 'buy') || (entry.type === 'plan' && wasHeld)

  function buildAction(): Action {
    if (trade) checkTradeQuantity(units)
    return {
      type: 'editInvestment', ref: entry.id, currency,
      ...(trade && { trade: {
        qty: units, price: parseAmount(price, currency), fee: existing ? 0 : parseAmount(fee, currency),
        ...(hasActualSettlement && { settlement: parseAmount(actual, payment), settlementCurrency: payment }),
      }}),
      ...(hasReason && { reason: reason.trim() }),
      ...(originalPlan && { plan: buildPlan(plan, basis, currency, { idea: !existing, levels }) }),
    }
  }

  return <SubmitForm commit={commit} action={buildAction} onBack={back} onSuccess={back} submit="수정 저장">
    <div className="invest-summary">
      <h3>{position.name}</h3>
      <p className="invest-subtle">{account.name} · {dateTime(entry.at)}</p>
      <p className="muted small-text">원래 기록 시점부터 예수금, 보유 수량과 손익을 다시 계산해요.</p>
    </div>
    {trade && <>
      <div className="invest-fields">
        <AmountField label={existing ? '평균단가' : '체결가'} currency={currency} value={price} onChange={setPrice} allowZero={existing} />
        <QuantityField value={qty} onChange={setQty} />
      </div>
      {!existing && <AmountField label={entry.type === 'sell' ? '수수료·세금' : '수수료'} currency={currency} value={fee} onChange={setFee} allowZero optional />}
      {hasActualSettlement && <AmountField label={entry.type === 'sell' ? '실제 입금액' : '실제 출금액'} currency={payment} value={actual} onChange={setActual} allowZero />}
    </>}
    {hasReason && <Field label={trade ? '매매 이유' : '판단 이유'}>
      <textarea required value={reason} maxLength={500} onChange={event => setReason(event.target.value)} />
    </Field>}
    {originalPlan && <PlanFields draft={plan} onChange={setPlan} basis={basis} currency={currency} ideaRequired={!existing} levelsRequired={levels} />}
  </SubmitForm>
}

function MoveInvestmentForm({ book, position, commit, back }: { book: Book; position: Position; commit: Commit; back: () => void }) {
  const [accountId, selectAccount] = useState('')
  const source = book.accounts.find(account => account.id === position.accountId)
  const accounts = book.accounts.filter(account => account.kind === 'broker' && !account.archived && account.id !== position.accountId)
  if (!source || source.archived || !accounts.length) return <div className="invest-empty">
    <p>변경할 수 있는 다른 증권 계좌가 필요해요.</p>
    <button type="button" className="btn" onClick={back}>돌아가기</button>
  </div>

  return <SubmitForm commit={commit} action={() => ({ type: 'moveInvestment', positionId: position.id, fromAccountId: position.accountId, accountId })}
    onBack={back} onSuccess={back} submit="계좌 변경">
    <div className="invest-summary"><h3>{position.name}</h3><p className="invest-subtle">현재 계좌 {source.name}</p></div>
    <Field label="변경할 증권 계좌">
      <select required value={accountId} onChange={event => selectAccount(event.target.value)}>
        <option value="">증권 계좌 선택</option>
        {accounts.map(account => <option key={account.id} value={account.id}>{account.name} · {account.currency}</option>)}
      </select>
    </Field>
    <p>기존 매매 내역도 선택한 계좌에 반영돼요. 원래 거래일부터 두 계좌의 예수금과 보유 내역을 다시 계산해요.</p>
  </SubmitForm>
}

export function InvestmentOverlay({ book, route, open, close, commit, addAccount, editQuotes, lastAccountId, rememberAccount }: {
  book: Book; route: InvestmentRoute; open: (route: InvestmentRoute) => void; close: () => void;
  commit: Commit; addAccount: () => void; editQuotes: () => void;
  lastAccountId: string; rememberAccount: (id: string) => void;
}) {
  if (!('id' in route)) {
    return <Modal title="투자 기록 추가" close={close} wide>
      <OpenForm key={route.mode} mode={route.mode} book={book} open={open} commit={commit} close={close} addAccount={addAccount}
        lastAccountId={lastAccountId} rememberAccount={rememberAccount} />
    </Modal>
  }

  const position = book.positions.find(({ id }) => id === route.id)
  if (!position) return <Modal title="투자 노트" close={close}><p className="invest-subtle">투자 노트를 찾을 수 없어요.</p></Modal>
  const back = () => open({ mode: 'detail', id: position.id })
  if (route.mode === 'chart') return <Modal key={`chart:${position.id}`} title={position.name + ' 가격 차트'} close={back} wide className="stock-chart-modal">
    <Suspense fallback={<p role="status">차트를 불러오는 중이에요.</p>}>
      <StockChart stock={position} levels={{ avg: position.avg, stop: position.plan.stop, goal: position.plan.goal }} />
    </Suspense>
  </Modal>
  if (route.mode === 'move') return <Modal key={`move:${position.id}`} title="투자 노트 계좌 변경" close={back}>
    <MoveInvestmentForm book={book} position={position} commit={commit} back={back} />
  </Modal>
  if (route.mode === 'delete') return <Modal key={`delete:${position.id}`} title="투자 노트 삭제" close={back}>
    <SubmitForm commit={commit} action={() => ({ type: 'deleteInvestment', positionId: position.id })}
      onBack={back} onSuccess={close} submit="삭제" danger>
      <h3>{position.name}</h3>
      <p>투자 계획과 판단, 매수·매도 기록을 장부에서 삭제해요. 예수금, 보유 수량과 손익이 다시 계산돼요.</p>
      <p className="invest-subtle">백업 파일에는 원본 기록과 삭제 이력이 함께 남아요.</p>
    </SubmitForm>
  </Modal>
  if (route.mode === 'edit') {
    const account = book.accounts.find(item => item.id === position.accountId)
    const entry = position.events.find(item => item.id === route.entryId)
    return <Modal key={route.entryId} title="투자 기록 수정" close={back} wide>
      {account && !account.archived && entry &&
        (entry.type === 'open' || entry.type === 'buy' || entry.type === 'sell' || entry.type === 'plan' || entry.type === 'hold')
        ? <InvestmentEditForm position={position} entry={entry} account={account} commit={commit} back={back} />
        : <p className="invest-subtle">수정할 수 있는 투자 기록을 찾을 수 없어요.</p>}
    </Modal>
  }
  const quote = book.quotes.get(position.key)
  const title = {
    detail: '투자 노트 상세', buy: position.status === 'watch' ? '첫 매수 기록' : '추가 매수 기록',
    sell: '매도 기록', plan: hasLevels(position.plan) ? '투자 계획 변경' : '투자 계획 작성', hold: '보유 판단 기록',
  }[route.mode]

  return <Modal key={`${route.mode}:${route.id}:${route.stageId ?? ''}`} title={title} close={close} wide>
    {route.mode === 'detail' ? <InvestmentDetail book={book} position={position} open={open} editQuotes={editQuotes} /> :
      route.mode === 'buy' || route.mode === 'sell' ? <TradeForm mode={route.mode} book={book} position={position} selectedStageId={route.stageId} commit={commit} close={close} back={back} /> :
      <DecisionForm mode={route.mode} position={position} quote={quote} commit={commit} close={close} back={back} />}
  </Modal>
}
