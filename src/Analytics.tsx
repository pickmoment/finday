import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { Book, InvestmentRoute } from './types'
import type { StorageSlot } from './storage'
import { analysisScope, monthlyAssets, performance, type Month } from './metrics'
import { AccountFilter, useAccountFilter } from './AccountFilter'
import { InvestmentPlanning, PortfolioAllocation } from './InvestmentPlanning'
import { pct, signed, won } from './ui'
import './analytics.css'

const color = (value: number) => value > 0 ? 'positive' : value < 0 ? 'negative' : ''
const rate = (value: number) => (100 * value).toFixed(1) + '%'
const label = (month: number) => `${Math.floor(month / 12)}년 ${month % 12 + 1}월`

function AmountRow({ label, value }: { label: string; value: number }) {
  return <div className="split"><span>{label}</span><b className={color(value)}>{signed(value)}</b></div>
}

function History({ rows, scoped }: { rows: Month[]; scoped: boolean }) {
  const [selection, select] = useState<number>()
  const found = rows.findIndex(row => row.month === selection)
  const index = found < 0 ? rows.length - 1 : found
  const row = rows[index]
  if (!row) return <section className="card metric-empty"><h2>월별 총자산</h2>
    <p className="muted">계좌를 등록하면 이곳에서 월별 자산 변화를 볼 수 있어요.</p></section>
  const start = Math.max(0, Math.min(index - 2, rows.length - 6))
  const shown = rows.slice(start, start + 6)
  const peak = Math.max(...shown.map(m => m.total), 1)
  return <section className="card metric-history">
    <div className="metric-chart">
      <div className="split">
        <h2>월별 총자산</h2>
        <div className="actions">
          <button className="icon-btn" aria-label="이전 기록 월" disabled={!index} onClick={() => select(rows[index - 1].month)}><ChevronLeft size={20}/></button>
          <strong>{label(row.month)}</strong>
          <button className="icon-btn" aria-label="다음 기록 월" disabled={index === rows.length - 1} onClick={() => select(rows[index + 1].month)}><ChevronRight size={20}/></button>
        </div>
      </div>
      <div className="metric-total" aria-live="polite">{won(row.total)} {row.missing > 0 && <span className="badge">시세 미입력 {row.missing}건 제외</span>}</div>
      <div className="metric-bars" role="group" aria-label="기록이 있는 달의 총자산">
        {shown.map(m => <button key={m.month} type="button" aria-pressed={row === m}
          aria-label={label(m.month) + ' ' + won(m.total) + (m.missing ? ' 일부 제외' : '')}
          onClick={() => select(m.month)}>
          <span><i style={{ height: `${m.total / peak * 100}%` }} /></span>
          <b>{Math.floor(m.month / 12) !== Math.floor(row.month / 12) && `${String(Math.floor(m.month / 12)).slice(-2)}.`}{m.month % 12 + 1}월{m.missing ? '*' : ''}</b>
        </button>)}
      </div>
      <p className="metric-note">기록이 있는 달만 표시해요. 해당 월에 시세가 없으면 이전 달의 마지막 시세를 사용해요.
        {shown.some(m => m.missing > 0) && ' * 시세가 없는 종목은 제외했어요.'}</p>
    </div>
    <div className="metric-breakdown">
      <h3>{label(row.month)} 변동 내역</h3>
      <AmountRow label="초기 등록액" value={row.initial} />
      <AmountRow label="순자금 유입" value={row.net + row.boundaryTransfer} />
      {scoped && <p className="metric-flow-detail">입출금 {signed(row.net)} · 범위 밖 계좌와 이체 {signed(row.boundaryTransfer)}</p>}
      <AmountRow label="잔액 조정·정정" value={row.adjustment} />
      {!!row.transferDifference && <AmountRow label="외화 이체 차액" value={row.transferDifference} />}
      {!!row.settlementDifference && <AmountRow label="매매 결제 차액" value={row.settlementDifference} />}
      <AmountRow label="실현손익" value={row.realized} />
      <AmountRow label="평가손익 변동" value={row.unrealizedChange} />
      {!!row.excludedChange && <AmountRow label="시세 누락 원가 반영" value={row.excludedChange} />}
      {!!row.rounding && <AmountRow label="원화 환산 반올림" value={row.rounding} />}
      <AmountRow label={index ? '직전 기록 월 대비' : '첫 달 변동액'} value={row.change} />
      <details><summary>계산 방법</summary>
        <p>초기 등록액은 통화별 시작 잔액과 기존 보유분 원가예요. 순자금 유입은 입금에서 출금을 뺀 값{scoped ? '에 선택한 계좌 범위를 드나든 이체를 더해요. 선택한 계좌끼리의 이체는 순자금 유입에서 제외해요.' : '이에요.'}</p>
        {Boolean(row.transferDifference || row.rounding) && <p>외화 이체 차액은 받은 금액과 보낸 금액을 각각 원화로 환산한 차이예요. 이체 차액과 원 단위 반올림 차이는 투자손익에서 제외해요.</p>}
        {!!row.settlementDifference && <p>매매 결제 차액은 계좌에 기록한 결제액과 현재 기준 환율로 환산한 매매 대금의 차이예요. 투자손익에서 제외해요.</p>}
        <p>실현손익과 평가손익 변동을 더하면 월 투자손익이에요. 시세가 없는 종목은 원가만큼 총자산에서 빼고, 시세를 입력한 달에 다시 더해요.</p>
      </details>
    </div>
  </section>
}

export function Analytics({ book, now, slot, open }: {
  book: Book; now: number; slot: StorageSlot; open: (route: InvestmentRoute) => void
}) {
  const filter = useAccountFilter(book.accounts)
  const scope = useMemo(() => analysisScope(book, filter.selected), [book, filter.selected])
  const scoped = scope !== book
  const draftKey = 'finday:investment-plan:' + slot + ':' + (scoped ? JSON.stringify(scope.accounts.map(a => a.id).sort()) : 'all')
  const rows = useMemo(() => {
    // A new FX rate may put a historical balance outside the supported range
    // even if all current balances fit.
    try { return monthlyAssets(scope) }
    catch (error) {
      if (error instanceof Error && /환산/.test(error.message)) return null
      throw error
    }
  }, [scope])
  const stats = useMemo(() => performance(scope, now), [scope, now])
  const hasForeign = stats.allocations.byCurrency.some(row => row.id !== 'KRW')
  const sales = stats.stopped + stats.targeted + stats.inside
  const held = scope.positions.filter(p => p.status === 'open').length
  return <>
    <div className="page-head metric-head">
      <div><h1>분석</h1><p>{scoped ? scope.accounts.map(a => a.name).join(' · ') : '자산 배분과 투자손익을 확인하고 다음 투자 계획을 세워보세요.'}</p></div>
      <AccountFilter filter={filter} label="분석 계좌 필터" />
    </div>
    <div className="stack metrics">
      {hasForeign && <p className="callout">외화 자산과 손익은 과거 기록까지 모두 현재 등록된 환율로 원화 환산해요. 환율을 바꾸면 과거 월의 금액도 바뀌며, 환율 변동에 따른 손익은 따로 계산하지 않아요.</p>}
      <PortfolioAllocation stats={stats} />
      <InvestmentPlanning key={draftKey} draftKey={draftKey} stats={stats} />
      {rows ? <History rows={rows} scoped={scoped} /> : <p className="callout" role="alert">과거 금액이 원화 환산 범위를 넘어 월별 총자산을 표시할 수 없어요. 계좌에서 등록한 환율을 확인해 주세요.</p>}
      <div className="duo">
        <section className="card metric-panel">
          <h2>누적 투자손익</h2>
          <div className={'metric-total ' + color(stats.realized + stats.unrealized)}>{signed(stats.realized + stats.unrealized)}</div>
          <AmountRow label="실현손익" value={stats.realized} />
          <AmountRow label="보유 평가손익" value={stats.unrealized} />
          <div className="split"><span>보유 수익률</span><b className={color(stats.unrealized)}>{stats.cost ? pct(stats.unrealized / stats.cost) : '계산 불가'}</b></div>
          <p className="metric-note">실현손익에는 부분 매도를 포함해요. 보유 수익률은 평가손익을 시세가 있는 보유 종목의 원가로 나눈 값이에요.</p>
          {Boolean(stats.missing || stats.stale) && <p className="metric-note">시세 미입력 {stats.missing}건 제외 · 이전 시세 {stats.stale}건 반영</p>}
        </section>
        <section className="card metric-panel">
          <div className="split"><h2>종료한 투자</h2><span className="badge">{stats.closed}건</span></div>
          <div className="metric-total">{stats.winRate === null ? '—' : rate(stats.winRate)} <small>승률</small></div>
          <div className="split"><span>이익 {stats.wins}건 · 평균</span><b className="positive">{stats.avgWin === null ? '—' : signed(Math.round(stats.avgWin))}</b></div>
          <div className="split"><span>손실 {stats.losses}건 · 평균</span><b className="negative">{stats.avgLoss === null ? '—' : signed(Math.round(stats.avgLoss))}</b></div>
          <div className="split"><span>평균 이익률 / 손실률</span><b>{stats.avgGainRate === null ? '—' : pct(stats.avgGainRate)} / {stats.avgLossRate === null ? '—' : pct(stats.avgLossRate)}</b></div>
          <div className="split"><span>평균 보유 기간</span><b>{stats.avgDays === null ? '—' : stats.avgDays.toFixed(1) + '일'}</b></div>
          <p className="metric-note">승률은 전량 매도한 노트 중 이익이 난 비율이에요. 이익률과 손실률은 각 노트의 거래 통화로 실현손익을 누적 매수 원가로 나누어 평균해요. 보유 기간은 첫 매수 또는 기존 보유 등록일부터 전량 매도일까지 계산해요.</p>
        </section>
      </div>
      <section className="card metric-panel">
        <h2>보유 위험</h2>
        <div className="duo metric-risk">
          <div>
            <p>손절가까지 추가 하락 가능액</p>
            <strong>{stats.risks.length ? won(stats.downside) : '—'}</strong>
            {stats.total > 0 && stats.risks.length > 0 && <p>확인된 총자산의 {rate(stats.downside / stats.total)}</p>}
            <p className="metric-note">시세와 손절가가 모두 있는 {stats.risks.length}건을 합산했어요. 이미 손절가 이하인 종목은 추가 하락액을 0원으로 계산해요. 실제 매도 손실은 더 클 수 있어요.</p>
          </div>
          <div>
            <p>평가액 비중이 가장 큰 종목</p>
            <strong>{stats.largest ? `${stats.largest.name} · ${rate(stats.largest.value / stats.value)}` : '—'}</strong>
            <p className="metric-note">계좌가 달라도 거래 통화와 종목이 같으면 합산해요. 시세가 있는 보유 종목의 총평가액을 기준으로 계산해요.</p>
          </div>
        </div>
        {held > 0 && <p className="metric-note">전체 {held}건 · 이전 시세 {stats.stale}건 포함 · 시세 미입력 {stats.missing}건 제외</p>}
        {stats.risks.map(({ position: p, downside }) => <button key={p.id} className="metric-position" onClick={() => open({ mode: 'detail', id: p.id })}>
          <span><b>{p.name}</b><small>{scope.accounts.find(a => a.id === p.accountId)?.name}{hasForeign && ' · ' + p.currency}</small></span>
          <span className="metric-track"><i style={{ width: `${stats.downside ? 100 * downside / stats.downside : 0}%` }}/></span>
          <b>{won(downside)}</b><ChevronRight size={16} />
        </button>)}
      </section>
      {sales > 0 && <section className="card metric-panel">
        <h2>매도 당시의 기준과 체결가</h2>
        <div className="metric-exits"><span>손절가 이하 <b>{stats.stopped}건</b></span><span>범위 내 <b>{stats.inside}건</b></span><span>익절가 이상 <b>{stats.targeted}건</b></span></div>
        <p className="metric-note">기준이 있던 매도 {sales}건을 부분 매도까지 각각 집계했어요. 체결가만으로 기준에 도달한 시점이나 매도 이유를 판단할 수 없어요.</p>
      </section>}
    </div>
  </>
}
