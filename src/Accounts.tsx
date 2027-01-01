import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Archive, ArrowDownLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, Check, ChevronRight, CirclePlus, Eye, EyeOff, History, Landmark, Pencil, Plus, RefreshCw, SlidersHorizontal, Table2, TrendingUp, Undo2, Wallet } from 'lucide-react'
import type { Account, AccountRoute, Action, Book, Commit, Currency, Movement, OpeningBalance } from './types'
import { accountCash, convertMoney, currencyNames, inputAmount, parseAmount, relabelAmount, scale, toKrw, unit } from './money'
import { resolveRate, supportsAutomaticRate } from './exchangeRates'
import { quantityDigits, shareAmount } from './quantity'
import { dateTime, isPrivate, maskedAccountNumber, Modal, signed, won } from './ui'
import { AccountSummary } from './AccountSummary'
import { accountItems, accountSorts, sortAccountGroups, type AccountSort } from './accountItems'
import { ListSort } from './ListSort'
import './accounts.css'

const titles: Record<AccountRoute['mode'], string> = {
  account: '계좌 추가', addCurrency: '통화 추가', editAmount: '금액 수정', editAccount: '계좌 정보 수정', rate: '기준 환율 수정', deposit: '입금 기록', withdraw: '출금 기록', transfer: '계좌 간 이체', exchange: '계좌 내 환전', adjust: '잔액 조정', reverse: '조정 정정', archive: '계좌 보관',
}

const allCurrencies = Object.keys(currencyNames) as Currency[]
const currencyLabel = (a: Account) => a.balances.size > 1 ? `${a.currency} 외 ${a.balances.size - 1}개` : a.currency
const kindName = (account: Account) => account.kind === 'broker' ? '증권 계좌' : '현금 계좌'
const cashName = (account: Account) => account.kind === 'broker' ? '예수금' : '현금 잔액'
const formatRate = (rate: number) => rate.toLocaleString('ko-KR', { maximumFractionDigits: 6 })

function AccountNumber({ number }: { number: string }) {
  const [shown, setShown] = useState(false)
  const hidden = isPrivate()
  return <div className="acc-number"><span>계좌번호</span><strong>{shown && !hidden ? number : maskedAccountNumber(number)}</strong>
    {!hidden && <button type="button" className="acc-inline" aria-label={shown ? '계좌번호 숨기기' : '계좌번호 보기'} aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? <EyeOff size={15} /> : <Eye size={15} />}</button>}
  </div>
}

function holdings(book: Book, account: Account) {
  const positions = book.positions.filter(p => p.accountId === account.id && p.status === 'open')
  const unit = account.balances.size > 1 ? 'KRW' : account.currency
  const cash = accountCash(account, book.rates, unit)
  let value = 0
  let missing = 0
  let valueKrw = 0
  for (const position of positions) {
    const quote = book.quotes.get(position.key)
    if (quote) {
      const marketValue = shareAmount(quote.price, position.qty)
      value += convertMoney(marketValue, position.currency, unit, book.rates)
      valueKrw += toKrw(marketValue, position.currency, book.rates)
    }
    else missing++
  }
  return { positions, unit, cash, value, valueKrw, missing }
}

function movementName(movement: Movement) {
  switch (movement.event.type) {
    case 'account': return '계좌 개설'
    case 'addCurrency': return '통화 추가'
    case 'editAccount': return '통화 단위 변경'
    case 'transfer':
      if (movement.event.to === movement.accountId && movement.event.accountId === movement.accountId) return movement.after < movement.before ? '환전 출금' : '환전 입금'
      return movement.after < movement.before ? '이체 출금' : '이체 입금'
    case 'deposit': return '입금'
    case 'withdraw': return '출금'
    case 'adjust': return '잔액 조정'
    case 'reverse': return '조정 정정'
    case 'buy': case 'open': return '매수'
    case 'sell': return '매도'
    default: return '계좌 변동'
  }
}

function HistoryList({ book, account, open }: { book: Book; account: Account; open: (r: AccountRoute) => void }) {
  const movements = book.movements.filter(m => m.accountId === account.id).reverse()
  const corrected = new Set(movements.flatMap(m => m.event.type === 'reverse' ? [m.event.ref] : []))
  return <div className="acc-history">
    <div className="acc-history-heading"><h3><History size={17} /> 변동 이력</h3><span>{movements.length}건</span></div>
    {movements.map(m => {
      const delta = m.after - m.before
      const type = m.event.type
      const name = movementName(m)
      const otherId = type === 'transfer' ? (m.event.accountId === account.id ? m.event.to : m.event.accountId) : null
      const other = otherId && otherId !== account.id ? book.accounts.find(a => a.id === otherId) : undefined
      const editable = !account.archived && !other?.archived && !corrected.has(m.event.id)
        && ['account','addCurrency','deposit','withdraw','transfer','adjust'].includes(type)
      const originalId = type === 'reverse' ? m.event.ref : null
      const original = originalId ? movements.find(item => item.event.id === originalId) : undefined
      const Icon = type === 'editAccount' ? RefreshCw : type === 'transfer' ? ArrowLeftRight : type === 'reverse' ? Undo2 : type === 'adjust' ? SlidersHorizontal : type === 'account' ? Wallet : delta < 0 ? ArrowUpRight : ArrowDownLeft
      return <div className="acc-movement" key={m.event.id + '/' + m.currency}>
        <span className={'acc-movement-icon ' + (delta >= 0 ? 'inflow' : 'outflow')}><Icon size={16} /></span>
        <div className="acc-movement-info"><strong>{name}</strong>{corrected.has(m.event.id) && <span className="acc-tag">정정됨</span>}
          {m.editedAt !== undefined && <span className="acc-tag" title={dateTime(m.editedAt)}>수정됨</span>}
          {other && <span className="acc-peer"> · {other.name}</span>}
          {type !== 'adjust' && type !== 'reverse' && <small>{dateTime(m.event.at)}</small>}
          {type!=='editAccount' && m.reason && m.reason !== name && <p>{m.reason}</p>}
          {other && m.event.type === 'transfer' && m.event.received !== undefined && <small>{account.id === m.event.accountId
            ? '상대 계좌 입금 ' + won(m.event.received, m.event.toCurrency ?? other.currency)
            : '상대 계좌 출금 ' + won(m.event.amount, m.event.currency ?? other.currency)}</small>}
          {original && <small>원본 조정 · {dateTime(original.event.at)} · {signed(original.after - original.before, original.currency)}</small>}
          {(type === 'adjust' || type === 'reverse') && <small>적용 {dateTime(m.event.at)} · 기록 {dateTime(m.event.recordedAt)}</small>}
        </div>
        <div className="acc-movement-value"><strong>{type==='editAccount' ? m.reason : signed(delta, m.currency)}</strong><small>{type === 'adjust' || type === 'reverse' ? <>{won(m.before, m.currency)} → {won(m.after, m.currency)}</> : <>잔액 {won(m.after, m.currency)}</>}</small>
          {editable && <div className="acc-edit-actions">
            <button className="acc-inline" onClick={() => open({ mode: 'editAmount', id: account.id, ref: m.event.id, currency: m.currency })}><Pencil size={12} /> 금액 수정</button>
            {type === 'adjust' && delta !== 0 && <button className="acc-inline" onClick={() => open({ mode: 'reverse', id: account.id, ref: m.event.id })}><Undo2 size={13} /> 정정</button>}
          </div>}
        </div>
      </div>
    })}
  </div>
}

type AccountsPageProps = { book: Book; open: (r: AccountRoute) => void; invest: (id: string) => void; summary: boolean }

export function AccountsPage({ book, open, invest, summary }: AccountsPageProps) {
  const [selected, setSelected] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [sort, setSort] = useState<AccountSort>('registered')
  const [summarySort, setSummarySort] = useState<AccountSort>('registered')
  const groups = useMemo(() => accountItems(book), [book])
  const active = book.accounts.filter(a => !a.archived)
  const archivedCount = book.accounts.length - active.length
  const includeArchived = showArchived || !active.length
  const accounts = includeArchived ? book.accounts : active
  const current = accounts.find(a => a.id === selected) ?? accounts[0]
  const portfolio = !summary && current && holdings(book, current)
  const rows = summary ? [] : sortAccountGroups(groups.filter(({ account }) => includeArchived || !account.archived), sort)
  const rate = current && book.rates.get(current.currency)
  return <div className="acc-page">
    <div className="page-head"><div><h1>{summary ? '계좌 전체 합산' : '계좌'}</h1><p className="acc-subtitle">{summary ? '계좌나 개별 항목을 체크해 원화로 합산하세요.' : '계좌별 자산과 자금의 흐름을 확인하세요.'}</p></div><div className="actions">
      {active.length >= 2 && <button className="btn" onClick={() => open({ mode: 'transfer', id: current && !current.archived ? current.id : active[0].id })}><ArrowLeftRight size={16} /> 계좌 이체</button>}
      <button className="btn primary" onClick={() => open({ mode: 'account' })}><Plus size={17} /> 계좌 추가</button>
    </div></div>
    <nav className="acc-views" aria-label="계좌 보기">
      <a href="#accounts" aria-current={summary ? undefined : 'page'}><Wallet size={16} aria-hidden="true" />계좌별 보기</a>
      <a href="#account-summary" aria-current={summary ? 'page' : undefined}><Table2 size={16} aria-hidden="true" />전체 합산</a>
    </nav>
    {summary ? <AccountSummary groups={groups} sort={summarySort} onSortChange={setSummarySort} /> : !current || !portfolio ? <section className="card acc-empty"><span className="acc-bank-icon"><Wallet /></span><h2>첫 계좌를 만들어 보세요</h2><p>별명과 현재 잔액을 입력하면 자산 기록을 시작할 수 있어요.</p>
      <button className="btn primary" onClick={() => open({ mode: 'account' })}><CirclePlus size={16} /> 첫 계좌 만들기</button>
    </section> : <div className="acc-layout">
      <section className="card acc-selector" aria-label="내 계좌 목록"><div className="acc-panel-title">
        <div className="acc-panel-heading"><h2>내 계좌</h2><span>{rows.length}개</span></div>
        <ListSort label="내 계좌 정렬" options={accountSorts} value={sort} onChange={setSort} />
      </div>
        <div className="acc-account-list">{rows.map(({ account, items, totals }) => {
          const currency = account.balances.size > 1 ? 'KRW' : account.currency
          const amount = currency === 'KRW' ? totals.total : items.reduce((sum, item) =>
            item.amount === null ? sum : sum + convertMoney(item.amount, item.currency, currency, book.rates), 0)
          const Icon = account.kind === 'broker' ? TrendingUp : Landmark
          return <button className={'acc-choice ' + (current.id === account.id ? 'is-selected' : '')} key={account.id} aria-pressed={current.id === account.id} onClick={() => setSelected(account.id)}>
            <span className={'acc-bank-icon ' + account.kind}><Icon size={19} /></span>
            <span className="acc-choice-body"><small>{kindName(account)} · {currencyLabel(account)}{account.archived && ' · 보관됨'}</small><strong>{account.name}</strong><span>{won(amount, currency)}{totals.missing ? ' *' : ''}</span></span>
            <ChevronRight size={15} className="acc-chevron" />
          </button>
        })}</div>
        {archivedCount > 0 && active.length > 0 && <label className="acc-archived-toggle"><input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />보관 계좌 {archivedCount}개 포함</label>}
        {book.rates.size>0 && <div className="acc-rates">
          <h3>계좌·투자 기준 환율</h3>
          {[...book.rates].map(([currency,fx])=><button key={currency} className="acc-inline" onClick={()=>open({mode:'rate',currency})}>
            <span>1 {currency} = {formatRate(fx.rate)}원</span><span>환율 수정</span>
          </button>)}
        </div>}
      </section>
      <section className="card acc-details"><header className="acc-detail-head"><div className="acc-title-line"><span>{kindName(current)} · {currencyLabel(current)}{current.archived && ' · 보관됨'}</span>
        <div className="acc-tools"><button className="acc-inline" onClick={() => open({ mode: 'editAccount', id: current.id })}><Pencil size={13} /> 정보 수정</button>
          {!current.archived && <button className="acc-inline" onClick={() => open({ mode: 'archive', id: current.id })}><Archive size={14} /> 보관</button>}</div></div>
        <h2>{current.name}</h2>{current.accountNumber && <AccountNumber key={[current.id, current.accountNumber, isPrivate()].join('/')} number={current.accountNumber} />}
        <div className="acc-total">{won(portfolio.cash + portfolio.value, portfolio.unit)}{current.balances.size > 1 && <small>원화 환산</small>}</div>
        {current.kind === 'broker' && <><div className="acc-composition"><span>{cashName(current)} <b>{won(portfolio.cash, portfolio.unit)}</b></span><span>보유 평가액 <b>{won(portfolio.value, portfolio.unit)}</b></span></div>
          {portfolio.missing > 0 && <small className="acc-missing">시세 미입력 {portfolio.missing}종목 제외</small>}</>}
        {current.balances.size > 1 && <div className="acc-balances">
          <h3>통화별 {cashName(current)}</h3>
          {[...current.balances].map(([currency, balance]) => <div key={currency}>
            <span>{currency}{currency === current.currency && <small className="acc-tag">기본</small>}</span>
            <strong>{won(balance, currency)}</strong>
            {currency !== 'KRW' && <small>≈ {won(toKrw(balance, currency, book.rates))}</small>}
          </div>)}
        </div>}
        {current.balances.size === 1 && current.currency !== 'KRW' && <div className="acc-fx"><div><span>원화 환산</span><strong>{rate ? won(toKrw(current.cash, current.currency, book.rates) + portfolio.valueKrw) : '환율 미입력'}</strong></div>
          {rate && <small>1 {current.currency} = {formatRate(rate.rate)}원 · {dateTime(rate.at)} 기준</small>}
          {!current.archived && <button className="acc-inline" onClick={() => open({ mode: 'rate', id: current.id })}><RefreshCw size={13} /> 환율 수정</button>}
        </div>}
      </header>
      {!current.archived && <div className="acc-actions">
        <button className="btn small" onClick={() => open({ mode: 'deposit', id: current.id })}><ArrowDownLeft size={15} /> 입금</button>
        <button className="btn small" onClick={() => open({ mode: 'withdraw', id: current.id })}><ArrowUpRight size={15} /> 출금</button>
        {current.balances.size > 1 && <button className="btn small" onClick={() => open({ mode: 'exchange', id: current.id })}><ArrowLeftRight size={15} /> 환전</button>}
        {current.balances.size < allCurrencies.length && <button className="btn small" onClick={() => open({ mode: 'addCurrency', id: current.id })}><Plus size={15} /> 통화 추가</button>}
        <button className="btn small" onClick={() => open({ mode: 'adjust', id: current.id })}><SlidersHorizontal size={14} /> 잔액 조정</button>
      </div>}
      {portfolio.positions.length > 0 && <div className="acc-holdings"><h3>보유 종목</h3><div>{portfolio.positions.map(p => <button key={p.id} onClick={() => invest(p.id)}>{p.name} <small>{p.currency} · {p.qty.toLocaleString('ko-KR', { maximumFractionDigits: quantityDigits })}주</small><ChevronRight size={12} /></button>)}</div></div>}
      <HistoryList book={book} account={current} open={open} />
      </section>
    </div>}
  </div>
}

export type AccountOverlayProps = { book: Book; route: AccountRoute; close: () => void; commit: Commit }

export function AccountOverlay(props: AccountOverlayProps) {
  return <AccountForm key={[props.route.mode, props.route.id, props.route.ref].join('/')} {...props} />
}

function localTime(value: number) {
  const date = new Date(value)
  return new Date(value - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}

type EntryFormProps = {
  close: () => void; commit: Commit; action: () => Action | Promise<Action>; effectiveAt?: string; label?: string; disabled?: boolean; children: ReactNode
}

function EntryForm({ close, commit, action, effectiveAt, label = '저장', disabled, children }: EntryFormProps) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (pending.current || disabled) return
    const form = e.currentTarget
    pending.current = true
    setSaving(true)
    setError('')
    try {
      const time = effectiveAt ? new Date(effectiveAt).getTime() : undefined
      if (time !== undefined && (!Number.isFinite(time) || time > Date.now())) throw new Error('현재 또는 이전의 적용 시각을 입력해 주세요.')
      const next = await action()
      if (!form.isConnected) return
      await commit(next, time)
      if (form.isConnected) close()
    } catch (err) { setError(err instanceof Error ? err.message : '저장하지 못했어요. 다시 시도해 주세요.') }
    finally { pending.current = false; setSaving(false) }
  }
  return <form className="stack acc-form" onSubmit={submit}>{children}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="acc-form-footer"><button type="button" className="btn" onClick={close}>취소</button><button className="btn primary" type="submit" disabled={saving || disabled}>{saving ? '저장 중…' : label}</button></div>
  </form>
}

function AmountField({ label, currency, value, change, zero = false }: { label: string; currency: Currency; value: string; change: (v: string) => void; zero?: boolean }) {
  const step = 1 / scale(currency)
  return <label className="field">{label} ({unit(currency)})<input type="number" inputMode={step === 1 ? 'numeric' : 'decimal'} min={zero ? 0 : step} step={step} required value={value} placeholder={step === 1 ? '0' : '0.00'} onChange={e => change(e.target.value)} /></label>
}

function readAmount(value: string, currency: Currency, allowZero = false) {
  const result = parseAmount(value, currency)
  if (!value.trim() || !Number.isSafeInteger(result) || result < (allowZero ? 0 : 1)) {
    throw new Error(currency + ' 금액을 ' + (scale(currency) === 1 ? '정수로' : '소수점 둘째 자리까지') + ' 입력해 주세요.')
  }
  return result
}

function RateField({ currency, value, change }: { currency: Currency; value: string; change: (v: string) => void }) {
  const automatic = supportsAutomaticRate(currency)
  return <label className="field">기준 환율 · 1 {currency}당 원화{automatic && ' (선택)'}<input type="number" inputMode="decimal" min="0.000001" step="0.000001" required={!automatic} value={value} placeholder={automatic ? '비워 두면 최신 기준 환율 적용' : '원화 환율 입력'} onChange={e => change(e.target.value)} /><small>{automatic && '비워 두면 저장할 때 Frankfurter에서 최신 기준 환율을 가져와요. '}같은 통화의 모든 계좌와 종목 평가, 새 거래의 결제액 계산에 적용돼요. 이미 저장한 결제액은 유지돼요.</small></label>
}

type BalanceDraft = { currency: Currency; cash: string; rate: string }
const emptyBalance = (currency: Currency): BalanceDraft => ({ currency, cash: '0', rate: '' })

async function openingBalance(book: Book, draft: BalanceDraft): Promise<OpeningBalance> {
  const { currency } = draft
  return { currency, cash: readAmount(draft.cash, currency, true),
    ...(currency !== 'KRW' && !book.rates.has(currency) ? { rate: await resolveRate(currency, draft.rate) } : {}) }
}

function BalanceFields({ book, draft, available, change }: {
  book: Book; draft: BalanceDraft; available: Currency[]; change: (v: BalanceDraft) => void
}) {
  const { currency } = draft
  const shared = book.rates.get(currency)
  return <>
    <div className="duo">
      <label className="field">추가 통화<select value={currency} onChange={e => change(emptyBalance(e.target.value as Currency))}>
        {available.map(c => <option key={c} value={c}>{currencyNames[c]} ({c})</option>)}
      </select></label>
      <AmountField label="시작 잔액" currency={currency} value={draft.cash} change={cash => change({ ...draft, cash })} zero />
    </div>
    {currency !== 'KRW' && (shared
      ? <div className="acc-shared-rate">기준 환율 <strong>1 {currency} = {formatRate(shared.rate)}원</strong></div>
      : <RateField currency={currency} value={draft.rate} change={rate => change({ ...draft, rate })} />)}
  </>
}

function AddCurrencyForm({ book, account, close, commit }: AccountOverlayProps & { account: Account }) {
  const available = allCurrencies.filter(c => !account.balances.has(c))
  const [draft, change] = useState(() => emptyBalance(available[0]))
  const [effectiveAt, setEffectiveAt] = useState('')
  return <EntryForm commit={commit} close={close} effectiveAt={effectiveAt} label="통화 추가"
    action={async () => ({ type: 'addCurrency', accountId: account.id, ...await openingBalance(book, draft) })}>
    <p className="acc-form-note">{account.name}에 이미 보유한 금액을 입력하세요. 새로 입금하거나 환전하려면 시작 잔액을 0으로 두세요.</p>
    <BalanceFields book={book} draft={draft} available={available} change={change} />
    <details className="acc-date"><summary>기록 시작일 {effectiveAt ? '지정됨' : '· 현재 시각'}</summary>
      <label className="field">시작 시각<input type="datetime-local" value={effectiveAt} onChange={e => setEffectiveAt(e.target.value)} /></label>
    </details>
  </EntryForm>
}

function AccountProfile({ book, route, close, commit }: AccountOverlayProps) {
  const editing = route.mode === 'editAccount'
  const account = editing ? book.accounts.find(a => a.id === route.id) : undefined
  const [name, setName] = useState(account?.name ?? '')
  const [kind, setKind] = useState<Account['kind']>(account?.kind ?? route.kind ?? 'cash')
  const [currency, setCurrency] = useState<Currency>(account?.currency ?? 'KRW')
  const [cash, setCash] = useState('0')
  const [additional, setAdditional] = useState<BalanceDraft[]>([])
  const available = allCurrencies.filter(c => !additional.some(d => d.currency === c) && (!account?.balances.has(c) || c === account.currency))
  const unused = available.filter(c => c !== currency)
  const [rate, setRate] = useState('')
  const [effectiveAt, setEffectiveAt] = useState('')
  const [number, setNumber] = useState('')
  const [numberMode, setNumberMode] = useState<'keep' | 'replace' | 'remove'>(account?.accountNumber ? 'keep' : 'replace')
  const shared = book.rates.get(currency)
  const changing = account && account.currency !== currency
  const changingKind = account && account.kind !== kind
  const kindBlocked = changingKind && kind === 'cash' && book.positions.some(p => p.accountId === account.id)
  const firstRate = currency !== 'KRW' && !shared
  let preview = '', blocked = ''
  if (changing) {
    try { preview = won(relabelAmount(account.cash,account.currency,currency),currency) }
    catch (err) { blocked = (err as Error).message }
  }
  async function action(): Promise<Action> {
    const nextName = name.trim()
    if (!nextName) throw new Error('계좌 별명을 입력해 주세요.')
    if (nextName !== account?.name.trim() && book.accounts.some(a => !a.archived && a.id !== account?.id && a.name.trim() === nextName)) throw new Error('이미 사용 중인 계좌 별명이에요.')
    const accountNumber = numberMode === 'keep' ? account?.accountNumber ?? '' : numberMode === 'remove' ? '' : number
    if (accountNumber && (!/^[0-9 -]{1,40}$/.test(accountNumber) || !/\d/.test(accountNumber))) throw new Error('계좌번호는 숫자를 포함해 40자 이내로 입력하세요. 공백과 하이픈을 사용할 수 있어요.')
    if (editing) {
      if (!account) throw new Error('수정할 계좌를 찾을 수 없어요.')
      return { type: 'editAccount', accountId: account.id, name: nextName, accountNumber,
        ...(changingKind ? { kind } : {}),
        ...(changing ? {unitChange:{from:account.currency, to:currency, ...(firstRate?{rate:await resolveRate(currency, rate)}:{})}} : {}) }
    }
    return { type: 'account', name: nextName, kind, cash: readAmount(cash, currency, true), currency, accountNumber,
      ...(additional.length ? { additional: await Promise.all(additional.map(d => openingBalance(book, d))) } : {}), ...(firstRate ? { rate: await resolveRate(currency, rate) } : {}) }
  }
  return <EntryForm commit={commit} close={close} action={action} effectiveAt={effectiveAt} disabled={!!blocked || kindBlocked} label={changing?'통화 단위 변경 및 저장':'저장'}>
    <label className="field">계좌 별명<input autoFocus placeholder="생활비 통장" value={name} onChange={e => setName(e.target.value)} required /></label>
    <fieldset className="acc-kind"><legend>계좌 종류</legend><div>{(['cash', 'broker'] as const).map(k => {
      const Icon = k === 'cash' ? Landmark : TrendingUp
      return <label key={k} className={kind === k ? 'checked' : ''}><input type="radio" name="account-kind" value={k} checked={kind === k} onChange={() => setKind(k)} /><Icon size={17} />{k === 'cash' ? '현금 계좌' : '증권 계좌'}{kind === k && <Check size={14} />}</label>
    })}</div></fieldset>
    {kindBlocked && <p className="error" role="alert">이 계좌의 투자 노트를 다른 증권 계좌로 옮긴 후 변경할 수 있어요.</p>}
      <label className="field">기본 통화<select value={currency} onChange={e => { setCurrency(e.target.value as Currency); setRate('') }}>{available.map(code => <option key={code} value={code}>{currencyNames[code]} ({code})</option>)}</select></label>
      {changing && <div className="acc-unit-change" aria-live="polite">
        {blocked ? <p className="error" role="alert">{blocked}</p> : <>
          <strong>{cashName(account)}　{won(account.cash,account.currency)} <ArrowRight size={15}/> {preview}</strong>
          <p>기본 통화 잔액과 해당 통화를 따르는 종목의 가격·계획은 숫자를 유지하고 단위만 바꿔요. 추가 통화 잔액과 별도 통화 종목은 그대로예요.</p>
          {book.positions.some(p=>p.accountId===account.id) && <p>자동 시세는 새 통화 기준으로 다시 조회해야 해요.</p>}
        </>}
      </div>}
      {firstRate && <RateField currency={currency} value={rate} change={setRate} />}
      {currency !== 'KRW' && shared && (!editing || changing) && <div className="acc-shared-rate">원화 합계용 환율 <strong>1 {currency} = {formatRate(shared.rate)}원</strong><small>{dateTime(shared.at)} 기준</small></div>}
      {!editing && <><AmountField label={kind === 'broker' ? '현재 예수금' : '시작 잔액'} currency={currency} value={cash} change={setCash} zero />
      {kind === 'broker' && <small className="acc-field-note">보유 종목은 제외하고 현금만 입력하세요.</small>}</>}
    {!editing && additional.map(draft => <div className="stack acc-add-balance" key={draft.currency}>
      <BalanceFields book={book} draft={draft} available={allCurrencies.filter(c => c === draft.currency || unused.includes(c))}
        change={next => setAdditional(additional.map(d => d === draft ? next : d))} />
      <button type="button" className="acc-inline" onClick={() => setAdditional(additional.filter(d => d !== draft))}>{draft.currency} 삭제</button>
    </div>)}
    {!editing && unused.length > 0 && <button className="btn small" type="button" onClick={() => setAdditional([...additional, emptyBalance(unused[0])])}><Plus size={15} /> 통화 추가</button>}
    {numberMode === 'replace' ? <label className="field">계좌번호 (선택)<input type={isPrivate() ? 'password' : 'text'} autoComplete="off" spellCheck={false} maxLength={40} value={number} onChange={e => setNumber(e.target.value)} placeholder="숫자, 공백, 하이픈" />
      {editing && account?.accountNumber && <small>비워 두고 저장하면 기존 번호가 삭제돼요.</small>}</label> :
      <div className="acc-profile-number"><strong>계좌번호</strong>{numberMode === 'keep' ? <div><span>{maskedAccountNumber(account?.accountNumber ?? '')}</span><button className="acc-inline" type="button" onClick={() => setNumberMode('replace')}>변경</button><button className="acc-inline" type="button" onClick={() => setNumberMode('remove')}>삭제</button></div> :
        <div><span>저장하면 번호가 삭제돼요.</span><button className="acc-inline" type="button" onClick={() => setNumberMode('keep')}>삭제 취소</button></div>}</div>}
    {!editing && <details className="acc-date"><summary>기록 시작일 {effectiveAt ? '지정됨' : '· 현재 시각'}</summary>
      <label className="field">시작 시각<input type="datetime-local" value={effectiveAt} onChange={e => setEffectiveAt(e.target.value)} />
        <small>이전 거래부터 기록하려면 첫 거래 전의 시각과 당시 현금 잔액을 입력하세요.</small>
      </label></details>}
  </EntryForm>
}

function ExchangeRateForm({ book, currency, commit, close }: Pick<AccountOverlayProps, 'book' | 'commit' | 'close'> & { currency: Currency }) {
  const shared = book.rates.get(currency)
  const [value, setValue] = useState(shared ? String(shared.rate) : '')
  return <EntryForm commit={commit} close={close} action={async () => ({ type: 'rate', currency, rate: await resolveRate(currency, value) })}>
    {shared && <div className="acc-shared-rate">현재 환율 <strong>1 {currency} = {formatRate(shared.rate)}원</strong><small>{dateTime(shared.at)} 기준</small></div>}
    <RateField currency={currency} value={value} change={setValue} />
  </EntryForm>
}

function EditAmountForm({ book, route, commit, close }: AccountOverlayProps) {
  const linked = book.movements.filter(m => m.event.id === route.ref)
  const clicked = linked.find(m => m.accountId === route.id && m.currency === route.currency)!
  const transfer = clicked.event.type === 'transfer'
  const source = transfer ? linked[0] : clicked
  const target = transfer ? linked[1] : undefined
  const { currency, event } = source
  const opening = event.type === 'account' || event.type === 'addCurrency'
  const initial = opening || event.type === 'adjust' ? source.after : Math.abs(source.after - source.before)
  const incoming = target && target.after - target.before
  const separate = target && (target.currency !== currency || incoming !== initial)
  const [value, setValue] = useState(() => isPrivate() ? '' : inputAmount(initial, currency))
  const [receipt, setReceipt] = useState(() => !isPrivate() && target ? inputAmount(incoming!, target.currency) : '')
  const allowZero = opening || event.type === 'adjust'
  const accountName = (m: Movement) => book.accounts.find(a => a.id === m.accountId)?.name
  const label = opening ? '초기 금액' : event.type === 'adjust' ? '조정 후 잔액' : transfer ? '출금액' : movementName(source) + ' 금액'
  function action(): Action {
    const amount = readAmount(value, currency, allowZero)
    const received = separate ? readAmount(receipt, target.currency) : undefined
    if (event.type === 'adjust' && amount === source.before) throw Error('조정 전후 잔액이 같아요.')
    if (amount === initial && (!separate || received === incoming)) throw Error('수정 전후 금액이 같아요.')
    return { type: 'editAmount', ref: event.id, currency, amount,
      ...(target ? {toCurrency: target.currency} : {}), ...(separate ? {received} : {}) }
  }
  return <EntryForm commit={commit} close={close} action={action} label="수정 저장">
    <div className="acc-original">
      <strong>{accountName(source)} · {currency}{target && <> → {accountName(target)} · {target.currency}</>}</strong>
      <small>{dateTime(event.at)} · {movementName(clicked)}</small>
      {clicked.editedAt !== undefined && <small>마지막 수정 {dateTime(clicked.editedAt)}</small>}
      <p>기존 금액 {won(initial, currency)}{separate && <> → {won(incoming!, target.currency)}</>}</p>
    </div>
    <AmountField label={label} currency={currency} value={value} change={setValue} zero={allowZero} />
    {separate && <AmountField label="실제 입금액" currency={target.currency} value={receipt} change={setReceipt} />}
    <p className="acc-form-note">{transfer ? '출금과 입금을 함께 수정해요. ' : ''}기존 기록 시점부터 잔액과 월별 분석을 다시 계산해요. 이후 잔액 조정에서 지정한 금액은 유지돼요.</p>
  </EntryForm>
}

function AccountForm(props: AccountOverlayProps) {
  const { book, route, close, commit } = props
  const account = book.accounts.find(a => a.id === route.id)
  const currency=route.currency??account?.currency
  return <Modal title={titles[route.mode]} close={close}>
    {route.mode === 'account' || route.mode === 'editAccount' ? <AccountProfile {...props} /> :
      route.mode === 'editAmount' ? <EditAmountForm {...props} /> :
      route.mode === 'addCurrency' && account ? <AddCurrencyForm {...props} account={account} /> :
      route.mode === 'rate' ? currency && currency !== 'KRW' && <ExchangeRateForm book={book} currency={currency} commit={commit} close={close} /> : <MovementForm {...props} />}
  </Modal>
}

function MovementForm({ book, route, close, commit }: AccountOverlayProps) {
  const exchange = route.mode === 'exchange'
  const mode = route.mode === 'exchange' ? 'transfer' : route.mode
  const active = book.accounts.filter(a => !a.archived)
  const choices = active.flatMap(a => [...a.balances].map(([currency, balance]) => ({
    id: a.id, primary: a.currency, currency, balance, key: a.id + '/' + currency, name: a.name,
  })))
  const original = book.movements.find(m => m.event.id === route.ref && m.accountId === route.id && m.event.type === 'adjust')
  const sources = mode === 'transfer' && !exchange ? choices : choices.filter(c => c.id === route.id)
  const [sourceKey, setSourceKey] = useState(sources.find(c => c.id === route.id && c.currency === (original?.currency ?? route.currency))?.key
    ?? sources.find(c => c.id === route.id)?.key)
  const source = sources.find(c => c.key === sourceKey) ?? sources[0]
  const accountId = source?.id ?? route.id ?? ''
  const account = book.accounts.find(a => a.id === accountId)
  const currency = source?.currency ?? account?.currency ?? 'KRW'
  const balance = source?.balance ?? 0
  const targets = choices.filter(c => exchange ? c.id === accountId && c.currency !== currency : c.id !== accountId)
  const [targetKey, setTargetKey] = useState('')
  const target = targets.find(c => c.key === targetKey) ?? targets.find(c => c.currency === currency) ?? targets[0]
  const cross = mode === 'transfer' && target && target.currency !== currency
  const [value, setValue] = useState('')
  const [receipt, setReceipt] = useState('')
  const [reason, setReason] = useState('')
  const [effectiveAt, setEffectiveAt] = useState('')
  const amount = parseAmount(value, currency)
  const received = cross ? parseAmount(receipt, target.currency) : amount
  const delta = mode === 'adjust' ? amount - balance : mode === 'reverse' && original ? original.before - original.after : mode === 'withdraw' || mode === 'transfer' ? -amount : amount
  const after = balance + delta
  const needsAmount = mode === 'deposit' || mode === 'withdraw' || mode === 'transfer' || mode === 'adjust'
  const needsReason = mode === 'adjust' || mode === 'reverse'
  const blocked = mode === 'archive' && (account && [...account.balances.values()].some(n => n !== 0) || book.positions.some(p => p.accountId === accountId && p.status === 'open')) ? '계좌의 현금과 보유 종목을 모두 정리한 후 보관할 수 있어요.'
    : mode === 'reverse' && book.movements.some(m => m.event.type === 'reverse' && m.event.ref === route.ref) ? '이미 정정한 조정 기록이에요.' : ''
  function action(): Action {
    if (!account || account.archived) throw new Error('사용 중인 계좌를 선택해 주세요.')
    if (mode === 'archive') return { type: 'archive', accountId }
    if (mode === 'editAmount' || mode === 'account' || mode === 'addCurrency' || mode === 'editAccount' || mode === 'rate') throw new Error('입출금 기록 종류를 확인해 주세요.')
    if (needsAmount) readAmount(value, currency, mode === 'adjust')
    if (needsReason && !reason.trim()) throw new Error('변경 사유를 입력해 주세요.')
    if (after < 0) throw new Error('계좌의 현금 잔액이 부족해요.')
    if (mode === 'adjust' && delta === 0) throw new Error('입력한 잔액이 현재 잔액과 같아요.')
    if (mode === 'transfer' && !target) throw new Error('다른 입금 계좌를 선택해 주세요.')
    if (mode === 'reverse' && !original) throw new Error('원본 조정 기록을 찾을 수 없어요.')
    return { type: mode, accountId, ...(currency !== account.currency ? { currency } : {}), amount: mode === 'reverse' ? 0 : amount,
      reason: reason.trim() || ({ deposit: '입금', withdraw: '출금', transfer: exchange ? '환전' : '계좌 간 이체', adjust: '', reverse: '' })[mode],
      ...(mode === 'transfer' ? { to: target.id, ...(target.currency !== target.primary ? { toCurrency: target.currency } : {}) } : {}), ...(cross ? { received: readAmount(receipt, target.currency) } : {}), ...(mode === 'reverse' ? { ref: route.ref } : {}) }
  }

  return <EntryForm commit={commit} close={close} action={action} effectiveAt={effectiveAt} disabled={!!blocked} label={mode === 'archive' ? '계좌 보관' : mode === 'reverse' ? '정정 기록 추가' : exchange ? '환전 기록' : mode === 'transfer' ? '이체 기록' : '저장'}>
    {(mode !== 'transfer' || exchange) && account && <div className="acc-context"><span className={'acc-bank-icon ' + account.kind}>{account.kind === 'broker' ? <TrendingUp size={18} /> : <Landmark size={18} />}</span>
      <div><strong>{account.name}</strong><small>{kindName(account)}{mode !== 'archive' && <> · {cashName(account)} {won(balance, currency)}</>}</small></div></div>}
    {needsAmount && (sources.length > 1 || mode === 'transfer') && <div className={mode === 'transfer' ? 'duo' : 'stack'}>
      <label className="field">{exchange ? '출금 통화' : mode === 'transfer' ? '출금 계좌 · 통화' : '거래 통화'}
        <select value={source?.key} onChange={e => { setSourceKey(e.target.value); setTargetKey(''); setValue(''); setReceipt('') }}>
          {sources.map(c => <option key={c.key} value={c.key}>{mode === 'transfer' && !exchange ? c.name + ' · ' : ''}{c.currency} · {won(c.balance,c.currency)}</option>)}
        </select>
      </label>
      {mode === 'transfer' && <label className="field">{exchange ? '입금 통화' : '입금 계좌 · 통화'}
        <select value={target?.key} onChange={e => { setTargetKey(e.target.value); setReceipt('') }} required>
          {targets.map(c => <option key={c.key} value={c.key}>{!exchange ? c.name + ' · ' : ''}{c.currency}</option>)}
        </select>
      </label>}
    </div>}
    {needsAmount && <div className={cross ? 'duo' : 'stack'}><AmountField label={mode === 'adjust' ? '조정 후 잔액' : exchange ? '환전할 금액' : mode === 'transfer' ? '이체 금액' : mode === 'deposit' ? '입금 금액' : '출금 금액'} currency={currency} value={value} change={setValue} zero={mode === 'adjust'} />
      {cross && <AmountField label="실제 입금액" currency={target.currency} value={receipt} change={setReceipt} />}</div>}
    {cross && <small className="acc-field-note">입금 계좌에 실제로 들어온 금액을 해당 통화로 입력하세요.</small>}
    {mode === 'reverse' && original && <div className="acc-original"><strong>원본 잔액 조정</strong><small>{dateTime(original.event.at)} · {original.reason}</small><p>{won(original.before, currency)} → {won(original.after, currency)}</p></div>}
    {mode !== 'archive' && <><label className="field">{needsReason ? '사유' : '메모 (선택)'}<input value={reason} onChange={e => setReason(e.target.value)} placeholder={needsReason ? '변경하는 이유를 입력하세요' : '거래 내용을 남겨 보세요'} required={needsReason} /></label>
      <details className="acc-date"><summary>적용 시각 {effectiveAt ? '지정됨' : '· 현재 시각'}</summary><label className="field">적용 시각<input type="datetime-local" step={1} value={effectiveAt} max={localTime(Date.now())} onChange={e => setEffectiveAt(e.target.value)} /></label></details>
      {account && (value.trim() || mode === 'reverse') && Number.isSafeInteger(after) && <div className="acc-preview">
        <span>{mode === 'transfer' ? currency + ' · 출금 후 잔액' : '예상 잔액'}</span><strong>{won(balance, currency)} <ArrowRight size={13} /> {won(after, currency)}</strong>
        {needsReason && <><span>{mode === 'reverse' ? '정정액' : '조정액'}</span><strong>{signed(delta, currency)}</strong></>}
        {mode === 'transfer' && target && <><span>{target.currency} · 입금 후 잔액</span><strong>{won(target.balance, target.currency)} <ArrowRight size={13} /> {(!cross || receipt.trim()) && Number.isSafeInteger(target.balance + received) ? won(target.balance + received, target.currency) : '입금액 입력'}</strong></>}
      </div>}</>}
    {mode === 'archive' && <p className="acc-form-note">보관한 계좌는 내 계좌 목록에서 숨겨지고, 기존 거래 이력은 보관 계좌에서 확인할 수 있어요.</p>}
    {blocked && <p className="error" role="alert">{blocked}</p>}
  </EntryForm>
}
