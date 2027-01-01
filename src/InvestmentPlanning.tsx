import { useId, useState } from 'react'
import { parseAmount } from './money'
import { allocationTargets, projectAssets } from './planningMath'
import type { performance } from './metrics'
import { isPrivate, pct, signed, won } from './ui'

type Stats = ReturnType<typeof performance>
const defaults = { cash: '', limit: '', goal: '', months: '60', contribution: '0', annualRate: '0' }
type Draft = typeof defaults
type Field = keyof Draft

function loadDraft(key: string): Draft {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (saved && Object.keys(defaults).every(field => typeof saved[field] === 'string')) return saved
  } catch { /* Storage can be unavailable in private browsing. */ }
  return defaults
}

const weight = (text: string) => {
  if (!text.trim()) return null
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text.trim())) return NaN
  const value = Number(text)
  return value <= 100 ? Math.round(value * 100) : NaN
}

export function InvestmentPlanning({ stats, draftKey }: { stats: Stats; draftKey: string }) {
  const [draft, setDraft] = useState(() => loadDraft(draftKey))
  const headingId = useId()
  function update(field: Field, value: string) {
    const next = { ...draft, [field]: value }
    setDraft(next)
    try { localStorage.setItem(draftKey, JSON.stringify(next)) } catch { /* Keep the draft in memory. */ }
  }

  function input(field: Field, label: string, options: { money?: boolean; decimal?: boolean; placeholder?: string } = {}) {
    return <label className="field">{label}
      <input
        type={options.money && isPrivate() ? 'password' : 'text'}
        inputMode={options.decimal ? 'decimal' : 'numeric'}
        autoComplete="off"
        value={draft[field]}
        placeholder={options.placeholder}
        onChange={event => update(field, event.target.value)}
      />
    </label>
  }

  const cashWeight = weight(draft.cash)
  const positionLimit = weight(draft.limit)
  const weightsValid = !Number.isNaN(cashWeight) && !Number.isNaN(positionLimit)
  const instruments = stats.allocations.byInstrument
  const targets = weightsValid && stats.total > 0
    ? allocationTargets(stats.total, stats.cash, cashWeight, positionLimit, instruments)
    : null
  const goal = draft.goal.trim() ? parseAmount(draft.goal.replaceAll(',', ''), 'KRW') : undefined
  const contribution = parseAmount(draft.contribution.replaceAll(',', ''), 'KRW')
  const months = Number(draft.months)
  const annual = Number(draft.annualRate)
  const projectionValid = /^\d+$/.test(draft.months.trim()) && months >= 1 && months <= 600
    && /^-?(?:\d+\.?\d*|\.\d+)$/.test(draft.annualRate.trim()) && annual > -100 && annual <= 100
    && Number.isSafeInteger(contribution) && (goal === undefined || Number.isSafeInteger(goal) && goal > 0)
  const projection = projectionValid ? projectAssets(stats.total, contribution, months, annual / 100, goal) : null

  return <section className="stack metric-planning" aria-labelledby={headingId}>
    <h2 id={headingId}>투자 계획</h2>
    <div className="duo">
      <section className="card metric-panel">
        <h3>자산 배분 목표</h3>
        <div className="duo metric-inputs">
          {input('cash', '목표 현금 비중 (%)', { decimal: true })}
          {input('limit', '종목당 최대 비중 (%)', { decimal: true })}
        </div>
        {!weightsValid && <p className="error" role="status">비중은 0~100%에서 소수점 둘째 자리까지 입력해 주세요.</p>}
        {stats.total === 0 && <p className="metric-note">확인된 자산이 생기면 목표 비중과 비교할 수 있어요.</p>}
        {targets?.cash && <>
          <div className="split"><span>목표 현금</span><b>{won(targets.cash.target)}</b></div>
          <div className="split"><span>{targets.cash.difference >= 0 ? '목표보다 많은 현금' : '추가로 확보할 현금'}</span>
            <b>{won(Math.abs(targets.cash.difference))}</b></div>
        </>}
        {targets && positionLimit !== null && <>
          <div className="split"><span>최대 비중을 넘는 종목</span><b>{targets.aboveLimit.length}개</b></div>
          {targets.aboveLimit.length > 0 && <ul className="metric-limit-list">
            {targets.aboveLimit.map(({ id, name, code, currency, excess }) => <li key={id}>
              <span>{[name, code, currency !== 'KRW' ? currency : undefined].filter(Boolean).join(' · ')}</span>
              <b>{won(excess)} 초과</b>
            </li>)}
          </ul>}
        </>}
        <p className="metric-note">확인된 총자산을 기준으로 계산해요. 현금은 선택한 계좌의 예수금과 현금 잔액을 합한 금액이에요.</p>
      </section>
      <section className="card metric-panel">
        <h3>목표 자산 시뮬레이션</h3>
        <div className="duo metric-inputs">
          {input('goal', '목표 자산 (원)', { money: true, placeholder: '선택 입력' })}
          {input('months', '기간 (개월)')}
          {input('contribution', '월 납입액 (원)', { money: true })}
          {input('annualRate', '가정 연수익률 (%)', { decimal: true })}
        </div>
        {!projectionValid && <p className="error" role="status">금액은 원 단위로 입력해 주세요. 기간은 1~600개월, 연수익률은 -100% 초과 100% 이하예요.</p>}
        {projectionValid && !projection && <p className="error" role="status">계산할 수 있는 금액 범위를 넘었어요.</p>}
        {projection && <div className="metric-projection" aria-live="polite">
          <div className="split"><span>만기 예상 자산</span><b>{won(projection.projected)}</b></div>
          <div className="split"><span>시작 자산 + 납입 원금</span><b>{won(projection.principal)}</b></div>
          {projection.required !== null && projection.gap !== null && <>
            <div className="split"><span>목표 달성에 필요한 월 납입액</span><b>{won(projection.required)}</b></div>
            <div className="split"><span>목표 대비 차이</span><b>{signed(projection.gap)}</b></div>
          </>}
        </div>}
        <p className="metric-note">확인된 총자산에서 시작해 매월 말 납입하고 일정한 수익률로 복리 계산해요. 세금과 수수료는 제외해요.</p>
      </section>
    </div>
  </section>
}

export function PortfolioAllocation({ stats }: { stats: Stats }) {
  const options = [['byInstrument', '종목별'], ['byAccount', '계좌별'], ['byCurrency', '통화별']] as const
  const [view, setView] = useState<(typeof options)[number][0]>('byInstrument')
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const rows = stats.allocations[view].filter(row => row.cash + row.market > 0)
  if (view === 'byInstrument' && stats.cash > 0) rows.unshift({ id: 'cash', name: '현금', cash: stats.cash, market: 0 })
  const visible = expanded ? rows : rows.slice(0, 6)
  const percent = (amount: number) => stats.total ? pct(amount / stats.total).replace(/^\+/, '') : '—'
  return <section className="card metric-panel metric-allocation">
    <div className="split metric-allocation-head"><h2>현재 자산 배분</h2>
      <div className="tabs" role="group" aria-label="자산 배분 기준">
        {options.map(([id, name]) => <button key={id} type="button" aria-pressed={id === view}
          className={id === view ? 'active' : ''} onClick={() => { setView(id); setExpanded(false) }}>{name}</button>)}
      </div>
    </div>
    <div className="metric-balances">
      <div><span>{stats.missing ? '확인된 총자산' : '총자산'}</span><strong>{won(stats.total)}</strong></div>
      <div><span>현금 · {percent(stats.cash)}</span><strong>{won(stats.cash)}</strong></div>
      <div><span>투자 평가액 · {percent(stats.value)}</span><strong>{won(stats.value)}</strong></div>
    </div>
    {stats.total > 0 && <ul className="metric-allocations" id={listId}>
      {visible.map(row => {
        const total = row.cash + row.market
        const detail = [row.code, row.currency === 'KRW' ? undefined : row.currency].filter(Boolean).join(' · ')
        return <li key={row.id}>
          <span>{row.name}{detail && <small>{detail}</small>}</span>
          <span className="metric-track" aria-hidden="true">
            <i className="metric-cash-bar" style={{ width: percent(row.cash) }} />
            <i style={{ width: percent(row.market) }} />
          </span>
          <b>{won(total)}</b><span className="metric-share">{percent(total)}</span>
        </li>
      })}
    </ul>}
    {rows.length > 6 && <button type="button" className="btn small metric-more" aria-expanded={expanded}
      aria-controls={listId} onClick={() => setExpanded(!expanded)}>{expanded ? '접기' : `${rows.length - 6}개 더 보기`}</button>}
    {stats.total === 0 && <p className="metric-note">표시할 자산이 없어요.</p>}
    {Boolean(stats.missing || stats.stale) && <p className="metric-note">
      {stats.missing > 0 && `시세 미입력 ${stats.missing}건은 배분과 계획 계산에서 제외해요. `}
      {stats.stale > 0 && `이전 시세 ${stats.stale}건을 반영했어요.`}
    </p>}
  </section>
}
