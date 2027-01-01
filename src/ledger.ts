import type { Account, Book, Currency, Entry, JournalEntry, Movement, OpeningBalance, Plan, Position, Quote } from './types.ts'
import { accountCash, convertMoney, isCurrency, relabelAmount, scale, toKrw, validRate } from './money.ts'
import { addQuantity, quantityDigits, quantityScale, quantityUnits, shareAmount } from './quantity.ts'
import { isStockCode } from './stockCode.ts'

export function keyFor(code: string, name: string, currency:Currency='KRW'): string {
  const key = code || `name:${name.trim().normalize('NFC').toUpperCase()}`
  return currency === 'KRW' ? key : currency + ':' + key
}

// Account numbers are replaceable metadata. Don't retain old values in downloaded backups.
export function latestNumbers(entries:Entry[]):Entry[] {
  const updated=new Set<string>()
  const copy=entries.slice()
  for(let i=copy.length-1;i>=0;i--){
    const e=copy[i]
    if(e.type!=='account' && e.type!=='editAccount') continue
    const id=e.type==='account'?e.id:e.accountId
    if(updated.has(id) && e.accountNumber) copy[i]={...e,accountNumber:''}
    updated.add(id)
  }
  return copy
}

export type Threshold = 'missing' | 'stale' | 'unplanned' | 'stop' | 'goal' | 'inside'
export function threshold(position: Position, quote?: Quote, now = Date.now()): Threshold {
  if (!quote) return 'missing'
  if (quote.source === 'delayed' || (quote.source !== 'demo' && now - quote.at >= 15 * 60_000)) return 'stale'
  const { stop, goal } = position.plan
  if (!stop || !goal) return 'unplanned'
  if (quote.price <= stop) return 'stop'
  if (quote.price >= goal) return 'goal'
  return 'inside'
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function safe(n: number): number {
  check(Number.isSafeInteger(n), '계산 가능한 금액 또는 수량 범위를 초과했어요.')
  return n
}

export function soldCost(position: Pick<Position, 'cost' | 'qty'> & {currency?: Currency}, qty: number, saleCurrency?: Currency): number {
  const units = quantityUnits(qty)
  const denominator = quantityUnits(position.qty)
  check(units !== undefined && denominator !== undefined && units > 0n && units <= denominator, '매도 수량은 보유 수량 이내로 입력해 주세요.')
  if (qty === position.qty) return position.cost
  // Preserve rounding at the time of the sale, even after a unit correction.
  if (saleCurrency && position.currency && saleCurrency!==position.currency) {
    const cost=relabelAmount(position.cost,position.currency,saleCurrency)
    const basis=soldCost({cost,qty:position.qty},qty)
    return relabelAmount(basis,saleCurrency,position.currency)
  }
  // Round the exact ratio once, even when cost * qty exceeds Number.MAX_SAFE_INTEGER.
  return Number((BigInt(position.cost) * units + denominator / 2n) / denominator)
}

export function tradeGross(e: { price: number; qty: number; gross?: number }): number {
  return safe(e.gross ?? shareAmount(e.price, e.qty))
}

function record(value: unknown): asserts value is Record<string, unknown> {
  check(typeof value === 'object' && value !== null && !Array.isArray(value), '기록 형식이 잘못됐어요.')
}

function fields(value: Record<string, unknown>, allowed: string[]) {
  check(Object.keys(value).every(key => allowed.includes(key)), '알 수 없는 항목이 포함된 기록이에요.')
}

function text(value: unknown, label: string, optional = false): asserts value is string {
  check(typeof value === 'string' && (optional || value.trim()), `${label} 항목을 확인해 주세요.`)
}

function amount(value: unknown, label: string, min = 0): asserts value is number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= min,
    `${label} 항목은 ${min} 이상의 정수로 입력해 주세요.`)
}

function quantity(value: unknown, label: string, allowZero = false): asserts value is number {
  check(typeof value === 'number' && (allowZero || value > 0) && quantityUnits(value) !== undefined,
    `${label}을 소수점 아래 ${quantityDigits}자리까지 입력해 주세요.`)
}

function time(value: unknown): asserts value is number {
  amount(value, '시각')
  check(Number.isFinite(new Date(value).getTime()), '기록 시각을 확인해 주세요.')
}

function validatePlan(plan: unknown): asserts plan is Plan {
  record(plan)
  fields(plan, ['idea', 'stop', 'goal', 'review', 'stages', 'invalidation'])
  if (plan.invalidation !== undefined) text(plan.invalidation, '판단 기준', true)
  text(plan.idea, '투자 아이디어', true)
  amount(plan.stop, '손절가')
  amount(plan.goal, '익절가')
  check((!plan.stop && !plan.goal) || (plan.stop > 0 && plan.stop < plan.goal),
    '손절가는 0보다 높고 익절가보다 낮아야 해요.')
  text(plan.review, '검토일', true)
  if (plan.review) {
    const date = new Date(plan.review)
    check(/^\d{4}-\d{2}-\d{2}$/.test(plan.review) && Number.isFinite(date.getTime())
      && date.toISOString().slice(0, 10) === plan.review, '검토일을 확인해 주세요.')
  }
  check(Array.isArray(plan.stages), '분할 매매 계획 형식이 잘못됐어요.')
  const ids = new Set<string>()
  for (const stage of plan.stages) {
    record(stage)
    fields(stage, ['id', 'side', 'price', 'qty', 'done'])
    text(stage.id, '분할 매매 식별자')
    check(!ids.has(stage.id), '분할 매매 단계가 중복됐어요.')
    ids.add(stage.id)
    check(stage.side === 'buy' || stage.side === 'sell', '분할 매매 종류를 확인해 주세요.')
    amount(stage.price, '계획 가격', 1)
    quantity(stage.qty, '계획 수량')
    check(typeof stage.done === 'boolean', '분할 매매 체결 여부를 확인해 주세요.')
  }
}

function validateBalance(value: unknown): asserts value is OpeningBalance {
  record(value)
  check(isCurrency(value.currency), '지원하지 않는 통화예요.')
  amount(value.cash, '잔액')
  if (value.rate !== undefined) check(validRate(value.rate), '기준 환율을 확인해 주세요.')
}

function validateEntry(e: unknown): asserts e is Entry {
  record(e)
  text(e.id, '기록 식별자')
  time(e.at)
  time(e.recordedAt)
  check(e.at <= e.recordedAt, '적용 시각은 기록 시각보다 늦을 수 없어요.')
  const shape = (...keys: string[]) => fields(e, ['id', 'type', 'at', 'recordedAt', 'observed', ...keys])
  if (e.observed !== undefined) amount(e.observed, '판단 시점 가격', 1)
  if (e.type === 'open' || e.type === 'buy' || e.type === 'sell') {
    check(e.settlementCurrency === undefined || isCurrency(e.settlementCurrency), '결제 통화를 확인해 주세요.')
  }
  switch (e.type) {
    case 'addCurrency':
      shape('accountId', 'currency', 'cash', 'rate')
      text(e.accountId, '계좌')
      validateBalance(e)
      break
    case 'editAccount':
    case 'account':
      text(e.name, '계좌 별명')
      if(e.type==='editAccount' || e.accountNumber!==undefined) {
        text(e.accountNumber,'계좌번호',true)
        check(!e.accountNumber || (e.accountNumber.length<=40 && /^[0-9 -]+$/.test(e.accountNumber) && /[0-9]/.test(e.accountNumber)), '계좌번호는 숫자, 공백, 하이픈으로 40자 이내로 입력해 주세요.')
      }
      if(e.type==='editAccount'){
        shape('accountId','name','accountNumber','kind','unitChange')
        text(e.accountId,'계좌')
        check(e.kind === undefined || e.kind === 'cash' || e.kind === 'broker', '계좌 종류를 확인해 주세요.')
        if(e.unitChange!==undefined) {
          const change=e.unitChange
          record(change)
          fields(change,['from','to','rate'])
          check(isCurrency(change.from) && isCurrency(change.to) && change.from!==change.to,'변경 전후 통화를 확인해 주세요.')
          if(change.rate!==undefined) check(validRate(change.rate),'기준 환율을 확인해 주세요.')
        }
        break
      }
      shape('kind', 'name', 'cash','accountNumber','currency','rate','additional')
      if (e.additional !== undefined) {
        check(Array.isArray(e.additional), '추가 통화 목록을 확인해 주세요.')
        for (const balance of e.additional) {
          validateBalance(balance)
          fields(balance, ['currency', 'cash', 'rate'])
        }
      }
      check(e.currency===undefined || isCurrency(e.currency),'지원하지 않는 통화예요.')
      if(e.rate!==undefined) check(validRate(e.rate),'환율은 양수로 소수점 여섯 자리까지 입력해 주세요.')
      check(e.kind === 'cash' || e.kind === 'broker', '계좌 종류를 확인해 주세요.')
      amount(e.cash, '잔액')
      break
    case 'rate':
      shape('currency','rate')
      check(isCurrency(e.currency) && e.currency!=='KRW','외화 통화를 확인해 주세요.')
      check(validRate(e.rate),'환율은 양수로 소수점 여섯 자리까지 입력해 주세요.')
      break
    case 'editAmount':
      shape('ref', 'currency', 'amount', 'toCurrency', 'received')
      text(e.ref, '수정할 기록')
      check(isCurrency(e.currency), '수정할 통화를 확인해 주세요.')
      amount(e.amount, '수정 금액')
      if (e.toCurrency !== undefined) check(isCurrency(e.toCurrency), '입금 통화를 확인해 주세요.')
      if (e.received !== undefined) amount(e.received, '입금 금액', 1)
      break
    case 'editInvestment':
      shape('ref', 'currency', 'trade', 'reason', 'plan')
      text(e.ref, '수정할 투자 기록')
      check(isCurrency(e.currency), '수정할 통화를 확인해 주세요.')
      check(e.trade !== undefined || e.reason !== undefined || e.plan !== undefined, '수정할 내용을 입력해 주세요.')
      if (e.trade !== undefined) {
        record(e.trade)
        fields(e.trade, ['qty', 'price', 'fee', 'settlement', 'settlementCurrency'])
        quantity(e.trade.qty, '수량')
        amount(e.trade.price, '가격')
        amount(e.trade.fee, '비용')
        if (e.trade.settlement !== undefined) amount(e.trade.settlement, '계좌 결제 금액')
        check(e.trade.settlementCurrency === undefined || isCurrency(e.trade.settlementCurrency), '결제 통화를 확인해 주세요.')
      }
      if (e.reason !== undefined) text(e.reason, '판단 이유')
      if (e.plan !== undefined) validatePlan(e.plan)
      break
    case 'deleteInvestment':
      shape('positionId')
      text(e.positionId, '삭제할 투자 노트')
      break
    case 'moveInvestment':
      shape('positionId', 'fromAccountId', 'accountId')
      text(e.positionId, '계좌를 변경할 투자 노트')
      text(e.fromAccountId, '기존 증권 계좌')
      text(e.accountId, '새 증권 계좌')
      check(e.fromAccountId !== e.accountId, '다른 증권 계좌를 선택해 주세요.')
      break
    case 'archive':
      shape('accountId')
      text(e.accountId, '계좌')
      break
    case 'deposit': case 'withdraw': case 'transfer': case 'adjust': case 'reverse':
      shape('accountId', 'amount', 'reason', 'to', 'ref','received','currency','toCurrency')
      check(e.currency === undefined || isCurrency(e.currency), '거래 통화를 확인해 주세요.')
      check(e.toCurrency === undefined || (e.type === 'transfer' && isCurrency(e.toCurrency)), '입금 통화를 확인해 주세요.')
      text(e.accountId, '계좌')
      text(e.reason, '사유', e.type !== 'adjust' && e.type !== 'reverse')
      amount(e.amount, '금액', e.type === 'adjust' || e.type === 'reverse' ? 0 : 1)
      if (e.type === 'transfer') {
        text(e.to, '받는 계좌')
        if(e.received!==undefined) amount(e.received,'입금 금액',1)
      } else check(e.to === undefined && e.received===undefined, '이체 외 기록에 받는 계좌가 있어요.')
      if (e.type === 'reverse') {
        text(e.ref, '조정 원본')
        check(e.amount === 0, '정정 금액은 원본에서 계산해요.')
      } else check(e.ref === undefined, '정정 외 기록에 원본 참조가 있어요.')
      break
    case 'open':
      shape('accountId', 'mode', 'name', 'code', 'price', 'qty', 'fee', 'plan', 'currency', 'rate', 'settlement', 'settlementCurrency')
      check(e.currency===undefined || isCurrency(e.currency),'지원하지 않는 거래 통화예요.')
      if(e.rate!==undefined) check(validRate(e.rate),'기준 환율을 확인해 주세요.')
      text(e.accountId, '계좌')
      text(e.name, '종목명')
      text(e.code, '종목 코드', true)
      check(e.mode === 'existing' || e.mode === 'buy' || e.mode === 'watch', '등록 방식을 확인해 주세요.')
      quantity(e.qty, '수량', e.mode === 'watch')
      amount(e.price, '가격', e.mode === 'buy' ? 1 : 0)
      amount(e.fee, '비용')
      check(e.mode === 'buy' || !e.fee, '신규 매수에만 비용을 입력할 수 있어요.')
      check(e.mode !== 'watch' || (!e.qty && !e.price), '관심 종목은 체결 기록 없이 등록해 주세요.')
      validatePlan(e.plan)
      break
    case 'buy': case 'sell':
      shape('positionId', 'price', 'qty', 'fee', 'reason', 'stageId', 'plan', 'settlement', 'settlementCurrency')
      text(e.positionId, '투자 노트')
      quantity(e.qty, '수량')
      amount(e.price, '체결가', 1)
      amount(e.fee, '비용')
      text(e.reason, '매매 이유')
      if (e.stageId !== undefined) text(e.stageId, '분할 매매 단계')
      if (e.plan !== undefined) validatePlan(e.plan)
      break
    case 'plan': case 'hold':
      if (e.type === 'plan') {
        shape('positionId', 'reason', 'plan')
        validatePlan(e.plan)
      } else shape('positionId', 'reason')
      text(e.positionId, '투자 노트')
      text(e.reason, '판단 이유')
      break
    case 'quotes': {
      shape('quotes')
      check(Array.isArray(e.quotes) && e.quotes.length > 0, '시세를 한 건 이상 입력해 주세요.')
      const keys = new Set<string>()
      for (const q of e.quotes) {
        record(q)
        fields(q, ['key', 'price', 'at', 'source'])
        text(q.key, '시세 종목')
        check(!keys.has(q.key), '같은 종목의 시세를 중복 입력했어요.')
        keys.add(q.key)
        amount(q.price, '시세', 1)
        time(q.at)
        check(q.at <= e.recordedAt, '시세 기준 시각이 기록 시각보다 늦어요.')
        check(q.source === 'manual' || q.source === 'demo' || q.source === 'auto' || q.source === 'delayed',
          '시세 출처를 확인해 주세요.')
      }
      break
    }
    default: throw new Error('알 수 없는 기록 종류예요.')
  }
}

function setPlan(plan: Plan, mode: 'buy' | 'watch' | 'existing' | 'change', previous?: Plan) {
  if (mode !== 'existing') text(plan.idea, '투자 아이디어')
  if (mode === 'change' || mode === 'buy') check(plan.stop && plan.goal, '손절가와 익절가를 입력해 주세요.')
  const completed = new Map(previous?.stages.filter(s => s.done).map(s => [s.id, s]))
  for (const stage of plan.stages) {
    if (!stage.done) continue
    const prior = completed.get(stage.id)
    check(prior && prior.price === stage.price && prior.side === stage.side && prior.qty === stage.qty,
      '체결 완료 단계는 매매 기록으로만 등록할 수 있어요.')
    completed.delete(stage.id)
  }
  check(!completed.size, '체결한 분할 매매 단계는 변경할 수 없어요.')
  return plan
}

function firstBuy(plan: Plan, { price, fee, qty }: { price: number; fee: number; qty: number }) {
  const units = quantityUnits(qty)!
  const cost = BigInt(price) * units + BigInt(fee) * quantityScale
  check(BigInt(plan.stop) * units < cost && cost < BigInt(plan.goal) * units,
    '최초 매수 시 손절가와 익절가 사이에 비용을 포함한 평균단가가 있어야 해요.')
}

function trade(position: Position, e: Extract<JournalEntry, { type: 'buy' | 'sell' }>): number {
  const initial = position.status === 'watch' && e.type === 'buy'
  check(initial || position.status === 'open', '보유 중인 종목만 매도할 수 있어요.')
  check(!e.plan || e.type === 'buy', '매도 시에는 투자 계획을 함께 바꿀 수 없어요.')
  if (initial) position.plan = setPlan(e.plan ?? position.plan, 'buy', position.plan)
  else if (e.plan) position.plan = setPlan(e.plan, 'change', position.plan)
  if (e.stageId) {
    const { stages } = position.plan
    const stage = stages.find(s => s.id === e.stageId)
    check(stage && stage.side === e.type && !stage.done, '체결할 수 있는 분할 매매 단계가 아니에요.')
    // Keep the plan attached to the original entry intact for the history view.
    position.plan = { ...position.plan, stages: stages.map(s => s === stage ? { ...s, done: true } : s) }
  }
  const gross = tradeGross(e)
  let delta: number
  if (e.type === 'buy') {
    const paid = safe(gross + e.fee)
    if (initial) firstBuy(position.plan, e)
    position.qty = addQuantity(position.qty, e.qty)
    position.cost = safe(position.cost + paid)
    position.invested = safe(position.invested + paid)
    position.status = 'open'
    delta = -paid
  } else {
    const basis = soldCost(position, e.qty, e.saleCurrency)
    check(e.fee <= gross, '매도 비용이 매도 금액을 초과할 수 없어요.')
    delta = gross - e.fee
    position.qty = addQuantity(position.qty, -e.qty)
    position.cost -= basis
    position.realized = safe(position.realized + (delta - basis))
    if (!position.qty) position.status = 'closed'
  }
  check(Number.isFinite(position.qty), '계산 가능한 수량 범위를 초과했어요.')
  position.avg = position.qty ? position.cost / position.qty : 0
  return delta
}

// Keep stored entries in their original units. Project them to the account's
// latest denomination for replay, including both legs of a historical transfer.
function projectUnits(entries:Entry[]) {
  const final=new Map<string,Currency>()
  const nativePrices=new Set<string>()
  const accountsAtMove = new Map<string, Currency>()
  const moves = new Map<string, { accountId: string; from: Currency; to: Currency }[]>()
  for(const e of entries) {
    if (e.type === 'account') {
      accountsAtMove.set(e.id, e.currency ?? 'KRW')
    }
    if(e.type==='editAccount' && e.unitChange) {
      final.set(e.accountId,e.unitChange.to)
      accountsAtMove.set(e.accountId, e.unitChange.to)
    }
    if(e.type==='quotes') for(const q of e.quotes) nativePrices.add(q.key)
    if (e.type === 'moveInvestment') {
      const from = accountsAtMove.get(e.fromAccountId), to = accountsAtMove.get(e.accountId)
      check(from && to, '변경할 증권 계좌를 찾을 수 없어요.')
      const history = moves.get(e.positionId) ?? []
      history.push({ accountId: e.accountId, from, to })
      moves.set(e.positionId, history)
    }
  }
  const current=new Map<string,Currency>()
  const accountKinds = new Map<string, Account['kind']>()
  const extra=new Map<string,Set<Currency>>()
  const rates:Book['rates']=new Map()
  const positions=new Map<string,Extract<Entry,{type:'open'}>>()
  const owners=new Map<string,Map<string,string>>()
  const journal:JournalEntry[]=[]
  const index = new Map<string, number>()
  const archived = new Set<string>()
  const reversed = new Set<string>()
  const deletedInvestments = new Set<string>()
  const appliedMoves = new Map<string, number>()
  const revisions = new Map<string, Map<Currency,number>>()
  function register(c:Currency,rate:number|undefined,at:number) {
    if(c!=='KRW' && !rates.has(c)) {
      check(rate!==undefined,'처음 등록하는 외화의 원화 환율을 입력해 주세요.')
      rates.set(c,{rate,at})
    } else check(rate===undefined,'기존 환율은 환율 수정에서 변경해 주세요.')
  }
  function addBalance(id:string, balance:OpeningBalance, at:number) {
    const currencies=extra.get(id)
    check(currencies,'연결된 계좌를 찾을 수 없어요.')
    check(current.get(id)!==balance.currency && !currencies.has(balance.currency),'이미 등록된 계좌 통화예요.')
    register(balance.currency,balance.rate,at)
    currencies.add(balance.currency)
  }
  // Only the primary balance follows historical unit corrections.
  function units(id:string, currency?:Currency) {
    const primary=current.get(id)
    check(primary,'연결된 계좌를 찾을 수 없어요.')
    const from=currency??primary
    check(from===primary || extra.get(id)?.has(from),'계좌에 등록되지 않은 통화예요.')
    const to=from===primary ? final.get(id)??from : from
    return {from,to,convert:(value:number)=>relabelAmount(value,from,to)}
  }
  type Opening = Extract<Entry, {type:'open'}>
  function tradeUnits(position: Opening) {
    const primary = units(position.accountId)
    const from = position.currency ?? primary.from
    const to = position.currency ?? moves.get(position.id)?.[0].from ?? primary.to
    return { from, to, convert: (value: number) => relabelAmount(value, from, to) }
  }
  function paymentUnits(position: Opening, currency?: Currency) {
    const primary = units(position.accountId)
    const payment = units(position.accountId, currency)
    const remaining = moves.get(position.id)?.slice(appliedMoves.get(position.id) ?? 0)
    if (!remaining?.length) return payment
    // Primary cash follows its account unit up to each correction. Additional balances keep their currency.
    let to = payment.from
    let primaryBalance = to === primary.from
    for (const move of remaining) {
      if (primaryBalance) to = move.from
      primaryBalance = to === move.to
    }
    if (primaryBalance) to = final.get(remaining.at(-1)!.accountId) ?? to
    return { from: payment.from, to, convert: (value: number) => relabelAmount(value, payment.from, to) }
  }
  function track(p:Opening) {
    const {from,to}=tradeUnits(p)
    const source=keyFor(p.code,p.name,from)
    if(!owners.has(source)) owners.set(source,new Map())
    owners.get(source)!.set(p.id,keyFor(p.code,p.name,to))
  }
  // Revisions are appended to the log. Replace only the projected copy so
  // replay checks every subsequent balance and keeps original dates and IDs.
  function applyEdit(edit: Extract<Entry, {type:'editAmount'}>) {
    const i = index.get(edit.ref)
    check(i !== undefined, '수정할 기록을 찾을 수 없어요.')
    const event = journal[i]
    check(event && event.recordedAt <= edit.recordedAt && !reversed.has(edit.ref), '수정할 수 없는 기록이에요.')
    check(event.type === 'account' || event.type === 'addCurrency' || event.type === 'deposit'
      || event.type === 'withdraw' || event.type === 'adjust' || event.type === 'transfer', '금액 수정 대상이 아니에요.')
    const id = event.type === 'account' ? event.id : event.accountId
    check(!archived.has(id) && !(event.type === 'transfer' && archived.has(event.to!)), '보관된 계좌의 기록은 수정할 수 없어요.')
    const source = units(id, edit.currency)
    const value = source.convert(edit.amount)
    const times = revisions.get(event.id) ?? new Map<Currency,number>()
    times.set(source.to, edit.recordedAt)
    revisions.set(event.id, times)
    if (event.type !== 'transfer') {
      check(edit.toCurrency === undefined && edit.received === undefined, '이체 외 기록에 입금 정보가 있어요.')
    }
    if (event.type === 'account' || event.type === 'addCurrency') {
      if (source.to === (event.currency ?? 'KRW')) journal[i] = {...event, cash: value}
      else {
        check(event.type === 'account' && event.additional?.some(b => b.currency === source.to), '개설 당시의 통화를 확인해 주세요.')
        journal[i] = {...event, additional: event.additional!.map(b => b.currency === source.to ? {...b,cash:value} : b)}
      }
      return
    }
    check(source.to === (event.currency ?? units(id).to), '원본 거래와 통화가 달라요.')
    check(event.type === 'adjust' || value > 0, '수정 금액은 0보다 커야 해요.')
    if (event.type !== 'transfer') {
      journal[i] = {...event, amount: value}
      return
    }
    const target = units(event.to!, edit.toCurrency)
    times.set(target.to, edit.recordedAt)
    check(target.to === (event.toCurrency ?? units(event.to!).to), '원본 이체와 입금 통화가 달라요.')
    // A past unit correction may have brought different amounts into the same currency.
    const different = source.from !== target.from || (event.received !== undefined &&
      relabelAmount(event.amount, source.to, source.from) !== relabelAmount(event.received, target.to, target.from))
    check(different === (edit.received !== undefined), '이체의 실제 입금 금액을 확인해 주세요.')
    const received = target.convert(edit.received ?? edit.amount)
    journal[i] = {...event, amount: value, received: source.to === target.to && value === received ? undefined : received}
  }

  function applyInvestmentEdit(edit: Extract<Entry, {type:'editInvestment'}>) {
    const i = index.get(edit.ref)
    check(i !== undefined, '수정할 투자 기록을 찾을 수 없어요.')
    const event = journal[i]
    check(event && (event.type === 'open' || event.type === 'buy' || event.type === 'sell' || event.type === 'plan' || event.type === 'hold'),
      '수정할 수 없는 투자 기록이에요.')
    check((event.investmentEditedAt ?? event.recordedAt) <= edit.recordedAt, '수정 시각을 확인해 주세요.')
    const position = positions.get(event.type === 'open' ? event.id : event.positionId)
    check(position && !archived.has(position.accountId), '보관된 계좌의 기록은 수정할 수 없어요.')
    check(!deletedInvestments.has(position.id), '삭제된 투자 노트는 수정할 수 없어요.')
    const { from: currency, to: projectedCurrency, convert } = tradeUnits(position)
    check(edit.currency === currency, '원본 기록과 거래 통화가 달라요.')
    const revised = { ...event, investmentEditedAt: edit.recordedAt }
    if (edit.reason !== undefined) {
      check('reason' in revised, '판단 이유를 수정할 수 없는 기록이에요.')
      revised.reason = edit.reason
    }
    if (edit.plan !== undefined) {
      check(revised.type === 'open' || revised.type === 'plan' || (revised.type === 'buy' && revised.plan),
        '투자 계획이 포함된 기록만 수정할 수 있어요.')
      const { stop, goal, stages } = edit.plan
      revised.plan = { ...edit.plan, stop: convert(stop), goal: convert(goal), stages: stages.map(s => ({ ...s, price: convert(s.price) })) }
    }
    if (edit.trade !== undefined) {
      check(revised.type === 'buy' || revised.type === 'sell' || (revised.type === 'open' && revised.mode !== 'watch'),
        '수량이나 가격을 수정할 수 없는 기록이에요.')
      const { qty, price, fee, settlement, settlementCurrency } = edit.trade
      const existing = revised.type === 'open' && revised.mode === 'existing'
      check(existing ? fee === 0 : price > 0, '가격과 비용을 확인해 주세요.')
      revised.qty = qty
      revised.price = convert(price)
      revised.fee = convert(fee)
      const gross = tradeGross({ price, qty })
      delete revised.gross
      if (!Number.isInteger(qty) && scale(currency) !== scale(projectedCurrency)) revised.gross = convert(gross)
      const net = safe(gross + (revised.type === 'sell' ? -fee : fee))
      if (revised.settlement !== undefined && !revised.syntheticSettlement) {
        check(settlementCurrency !== undefined, '원본 기록의 결제 통화를 입력해 주세요.')
        const payment = paymentUnits(position, settlementCurrency)
        check(payment.to === (revised.settlementCurrency ?? units(position.accountId).to), '원본 기록과 결제 통화가 달라요.')
        amount(settlement, '계좌 결제 금액', net === 0 ? 0 : 1)
        check(net !== 0 || settlement === 0, '결제 금액을 확인해 주세요.')
        revised.settlement = payment.convert(settlement)
      } else {
        check(settlement === undefined && settlementCurrency === undefined, '다른 통화로 체결한 기록에만 실제 결제액을 입력해 주세요.')
        if (revised.syntheticSettlement) {
          revised.settlement = relabelAmount(net, currency, revised.settlementCurrency ?? units(position.accountId).to)
        }
      }
    }
    journal[i] = revised
  }

  for(const e of entries) {
    index.set(e.id, journal.length)
    if (e.type === 'archive') archived.add(e.accountId)
    if (e.type === 'reverse') reversed.add(e.ref!)
    if(e.type==='account') {
      const currency=e.currency??'KRW'
      register(currency,e.rate,e.recordedAt)
      current.set(e.id,currency)
      accountKinds.set(e.id, e.kind)
      extra.set(e.id,new Set())
      for (const balance of e.additional??[]) addBalance(e.id,balance,e.recordedAt)
      const {to,convert}=units(e.id)
      journal.push(to===currency?e:{...e,currency:to,rate:undefined,cash:convert(e.cash)})
      continue
    }
    if(e.type==='editAmount') {
      applyEdit(e)
      journal.push(e)
      continue
    }
    if(e.type==='editInvestment') {
      applyInvestmentEdit(e)
      journal.push(e)
      continue
    }
    if(e.type==='deleteInvestment') {
      const position = positions.get(e.positionId)
      check(position && !deletedInvestments.has(e.positionId), '삭제할 투자 노트를 찾을 수 없어요.')
      check(e.at >= position.at && e.recordedAt >= position.recordedAt, '삭제 시각을 확인해 주세요.')
      deletedInvestments.add(e.positionId)
      journal.push(e)
      continue
    }
    if (e.type === 'moveInvestment') {
      const position = positions.get(e.positionId)
      check(position && !deletedInvestments.has(position.id), '계좌를 변경할 투자 노트를 찾을 수 없어요.')
      check(position.accountId === e.fromAccountId, '투자 노트의 기존 계좌를 확인해 주세요.')
      check(accountKinds.get(e.accountId) === 'broker', '변경할 증권 계좌를 찾을 수 없어요.')
      check(!archived.has(e.fromAccountId) && !archived.has(e.accountId), '보관된 계좌의 투자 노트는 옮길 수 없어요.')
      check(e.at >= position.at && e.recordedAt >= position.recordedAt, '계좌 변경 시각을 확인해 주세요.')
      const moved = { ...position, accountId: e.accountId, currency: tradeUnits(position).from }
      appliedMoves.set(position.id, (appliedMoves.get(position.id) ?? 0) + 1)
      positions.set(position.id, moved)
      track(moved)
      journal.push(e)
      continue
    }
    if(e.type==='addCurrency') {
      addBalance(e.accountId,e,e.recordedAt)
      journal.push(e)
      continue
    }
    if(e.type==='editAccount') {
      if (e.kind !== undefined) {
        check(accountKinds.has(e.accountId), '수정할 계좌를 찾을 수 없어요.')
        if (e.kind === 'cash') {
          for (const p of positions.values()) {
            check(p.accountId !== e.accountId || deletedInvestments.has(p.id), '이 계좌의 투자 노트를 다른 증권 계좌로 옮긴 후 변경할 수 있어요.')
          }
        }
        accountKinds.set(e.accountId, e.kind)
      }
      if (e.unitChange) {
        const {from,to,rate}=e.unitChange
        check(current.get(e.accountId)===from,'변경 전 계좌 통화가 일치하지 않아요.')
        check(!extra.get(e.accountId)?.has(to),'추가 통화와 기본 통화가 겹쳐요.')
        register(to,rate,e.recordedAt)
        current.set(e.accountId,to)
        for(const p of positions.values()) if(p.accountId===e.accountId && !p.currency) {
          owners.get(keyFor(p.code,p.name,from))?.delete(p.id)
          track(p)
        }
      }
      journal.push(e)
      continue
    }
    if(e.type==='rate') {
      const previous=rates.get(e.currency)
      check(previous && previous.at<=e.recordedAt,'등록된 통화와 환율 변경 시각을 확인해 주세요.')
      rates.set(e.currency,{rate:e.rate,at:e.recordedAt})
    }
    if(e.type==='open') {
      const {from}=units(e.accountId)
      // A moved note replays on its destination timeline, possibly before a kind change.
      check(accountKinds.get(e.accountId) === 'broker', '증권 계좌에만 종목을 등록할 수 있어요.')
      const currency=e.currency??from
      register(currency,e.rate,e.recordedAt)
      check(!e.code || isStockCode(e.code, currency),
        currency==='KRW'?'종목 코드는 영문 대문자와 숫자 6자리로 입력해 주세요.':'해외 종목 코드를 확인해 주세요.')
      positions.set(e.id,e)
      track(e)
    }
    const position=e.type==='open'?e:'positionId' in e?positions.get(e.positionId):undefined
    if ('positionId' in e) check(!deletedInvestments.has(e.positionId), '삭제된 투자 노트에 기록할 수 없어요.')
    if(e.type==='open' || e.type==='buy' || e.type==='sell') {
      check(position,'진행 중인 투자 노트를 찾을 수 없어요.')
      const trade = tradeUnits(position)
      const payment=paymentUnits(position,e.settlementCurrency)
      const trades=e.type!=='open' || e.mode==='buy'
      check(trades || e.settlementCurrency===undefined,'매매할 때만 결제 통화를 지정해 주세요.')
      const cross=trade.from!==payment.from
      const net=safe(tradeGross(e)+(e.type==='sell'?-e.fee:e.fee))
      if(trades && cross) {
        amount(e.settlement,'계좌 결제 금액',net===0?0:1)
        check(net!==0 || e.settlement===0,'결제 금액을 확인해 주세요.')
      } else check(e.settlement===undefined,'다른 통화로 매매할 때만 결제 금액을 입력해 주세요.')
      // Project price and payment independently. A fixed trade currency can
      // match the payment at execution but differ after a primary correction.
      const destination = moves.get(position.id)?.at(-1)?.accountId
      const normalized = !position.currency && (final.has(position.accountId) || destination)
        ? projectPrice(e,trade) : e
      const item = normalized.type === 'open' && destination
        ? { ...normalized, accountId: destination, currency: trade.to } : normalized
      const settlementCurrency = destination && trades ? payment.to : e.settlementCurrency && payment.to
      if(trades && (cross || trade.to!==payment.to)) {
        journal.push({...item,settlement:payment.convert(e.settlement??net),
          ...(!cross ? {syntheticSettlement:true} : {}),
          ...(settlementCurrency ? { settlementCurrency } : {})})
      } else if (settlementCurrency && settlementCurrency !== e.settlementCurrency) {
        journal.push({...item,settlementCurrency})
      } else journal.push(item)
      continue
    } else if(position?.currency) {journal.push(e);continue}
    if(e.type==='transfer') {
      const source=units(e.accountId,e.currency), target=units(e.to!,e.toCurrency)
      check(e.to!==e.accountId || source.from!==target.from,'서로 다른 계좌 또는 통화를 선택해 주세요.')
      check(source.from===target.from ? e.received===undefined : e.received!==undefined,
        '통화가 다를 때만 실제 입금 금액을 입력해 주세요.')
      const amount=source.convert(e.amount), received=target.convert(e.received??e.amount)
      journal.push({...e,amount,received:source.to===target.to && amount===received?undefined:received,
        ...(e.currency?{currency:source.to}:{}),...(e.toCurrency?{toCurrency:target.to}:{})})
      continue
    }
    if('amount' in e) {
      const source=units(e.accountId,e.currency)
      journal.push(source.from===source.to ? e : {...e,amount:source.convert(e.amount),...(e.currency?{currency:source.to}:{})})
      continue
    }
    if(!final.size && !moves.size) {journal.push(e);continue}
    if(e.type==='quotes') {
      const quotes=new Map<string,Quote>()
      for(const q of e.quotes) {
        const instruments=owners.get(q.key)
        check(instruments?.size,'시세와 연결된 종목을 찾을 수 없어요.')
        for(const [id,key] of instruments) {
          if(key===q.key) {quotes.set(key,q);continue}
          // A provider quote belongs to its original currency. A corrected
          // manual price must never overwrite another account's native feed.
          if(q.source==='auto' || q.source==='delayed' || (nativePrices.has(key) && owners.get(key)?.size)) continue
          quotes.set(key,{...q,key,price:tradeUnits(positions.get(id)!).convert(q.price)})
        }
      }
      journal.push({...e,quotes:[...quotes.values()]})
      continue
    }
    if(!position || (!final.has(position.accountId) && !moves.has(position.id))) {journal.push(e);continue}
    journal.push(projectPrice(e,tradeUnits(position)))
  }
  function projectPrice<T extends Entry>(e:T,{convert,from,to}:ReturnType<typeof units>): T & {saleCurrency?: Currency; gross?: number} {
    const item: T & {saleCurrency?: Currency; gross?: number} = {...e}
    if(item.type==='sell') item.saleCurrency=from
    if('price' in item) {
      // Keep the original trade's minor-unit rounding through a unit correction.
      if (!Number.isInteger(item.qty) && scale(from) !== scale(to)) item.gross = convert(tradeGross(item))
      item.price=convert(item.price)
      item.fee=convert(item.fee)
    }
    if(item.observed!==undefined) item.observed=convert(item.observed)
    if('plan' in item && item.plan) {
      const plan=item.plan
      item.plan={...plan,stop:convert(plan.stop),goal:convert(plan.goal),
        stages:plan.stages.map(s=>({...s,price:convert(s.price)}))}
    }
    return item
  }
  return {rates,journal,revisions,deletedInvestments,movedInvestments: new Set(moves.keys())}
}

// Insert the corrected trades into the destination's timeline without reordering unrelated records.
function placeMovedInvestments(journal: JournalEntry[], moved: Set<string>): JournalEntry[] {
  if (!moved.size) return journal
  type Anchor = { at: number; order: number; index: number }
  type Bundle = { at: number; order: number; entries: JournalEntry[] }
  const anchors = new Map<string, Anchor[]>()
  const pending = new Map<string, { accountId: string; bundles: Bundle[] }>()
  const accountByNote = new Map(journal.flatMap(event => event.type === 'open' ? [[event.id, event.accountId] as const] : []))
  const retained: JournalEntry[] = []
  for (const [order, event] of journal.entries()) {
    const existing = 'positionId' in event ? pending.get(event.positionId) : undefined
    if (event.type === 'open' && moved.has(event.id)) {
      pending.set(event.id, { accountId: event.accountId, bundles: [{ at: event.at, order, entries: [event] }] })
      continue
    }
    if (existing && (event.type === 'buy' || event.type === 'sell' || event.type === 'hold' || event.type === 'plan')) {
      if (event.type === 'hold' || event.type === 'plan') existing.bundles.at(-1)!.entries.push(event)
      else existing.bundles.push({ at: event.at, order, entries: [event] })
      continue
    }
    const index = retained.length
    retained.push(event)
    const accountIds = event.type === 'account' ? [event.id]
      : event.type === 'transfer' ? [event.accountId, event.to!]
      : event.type === 'buy' || event.type === 'sell' ? [accountByNote.get(event.positionId)]
      : 'accountId' in event && ('amount' in event || event.type === 'addCurrency' || event.type === 'archive' || event.type === 'open') ? [event.accountId]
      : []
    for (const id of accountIds) {
      if (!id) continue
      const timeline = anchors.get(id) ?? []
      timeline.push({ at: event.at, order, index })
      anchors.set(id, timeline)
    }
  }
  const insertions = new Map<number, Bundle[]>()
  for (const { accountId, bundles } of pending.values()) {
    const [opening, ...timeline] = anchors.get(accountId) ?? []
    check(opening, '변경할 증권 계좌를 찾을 수 없어요.')
    for (const bundle of bundles) {
      check(bundle.at >= opening.at, '새 계좌의 기록 시작일이 투자 노트보다 늦어요.')
      const next = timeline.find(anchor => anchor.at > bundle.at || (anchor.at === bundle.at && anchor.order > bundle.order))
      const index = next?.index ?? (timeline.at(-1) ?? opening).index + 1
      const group = insertions.get(index) ?? []
      group.push(bundle)
      insertions.set(index, group)
    }
  }
  const ordered: JournalEntry[] = []
  for (let index = 0; index <= retained.length; index++) {
    const group = insertions.get(index) ?? []
    group.sort((a, b) => a.at - b.at || a.order - b.order)
    for (const bundle of group) ordered.push(...bundle.entries)
    if (index < retained.length) ordered.push(retained[index])
  }
  return ordered
}

/** Rebuild balances and holdings from the append-only log. Inputs are never mutated. */
export function replay(entries: unknown): Book {
  check(Array.isArray(entries), '거래 기록은 목록 형식이어야 해요.')
  for(const e of entries) validateEntry(e)
  const { rates, journal: projected, revisions, deletedInvestments, movedInvestments } = projectUnits(entries)
  const journal = placeMovedInvestments(projected, movedInvestments)
  const movedKeys = new Set(projected.flatMap(e => e.type === 'open' && movedInvestments.has(e.id) && e.currency ? [keyFor(e.code, e.name, e.currency)] : []))
  const accounts = new Map<string, Account>()
  const positions = new Map<string, Position>()
  const movements: Movement[] = []
  const quotes = new Map<string, Quote>()
  const ids = new Set<string>()
  const instruments = new Set<string>()
  const active = new Map<string, Set<string>>()
  const lastAt = new Map<string, number>()
  const corrections = new Map<string, Movement>()
  const lastRevision = new Map<string,number>()
  const removedEntries = new Set<string>()

  function accountFor(id: string, event?: Entry) {
    const account = accounts.get(id)
    check(account, '연결된 계좌를 찾을 수 없어요.')
    check(!account.archived, '보관된 계좌에는 기록할 수 없어요.')
    if (event) {
      check(event.at >= (lastAt.get(id) ?? 0), `${account.name} 계좌의 마지막 거래 시각보다 앞선 기록이에요.`)
      lastAt.set(id, event.at)
    }
    return account
  }

  function move(account: Account, event: JournalEntry, delta: number, reason: string, currency = account.currency) {
    const before = account.balances.get(currency)
    check(before !== undefined, '계좌에 등록되지 않은 통화예요.')
    const after = safe(before + delta)
    check(after >= 0, `${account.name} 계좌의 ${currency} 잔액이 부족해요.`)
    account.balances.set(currency, after)
    const editedAt = event.investmentEditedAt ?? revisions.get(event.id)?.get(currency)
    if (editedAt !== undefined) {
      const key = account.id + '/' + currency
      lastRevision.set(key, Math.max(editedAt, lastRevision.get(key) ?? 0))
    }
    const movement = { accountId: account.id, currency, event, before, after, reason, editedAt }
    movements.push(movement)
    if (event.type === 'adjust') corrections.set(event.id, movement)
  }

  function openBalance(account: Account, event: Entry, balance: OpeningBalance) {
    account.balances.set(balance.currency, 0)
    move(account, event, balance.cash, '통화 추가', balance.currency)
  }

  for (const e of journal) {
    check(!ids.has(e.id), '이미 저장된 기록이에요.')
    ids.add(e.id)
    if (('positionId' in e && deletedInvestments.has(e.positionId)) || (e.type === 'editInvestment' && removedEntries.has(e.ref))) {
      removedEntries.add(e.id)
      continue
    }
    switch (e.type) {
      case 'account': {
        const currency=e.currency??'KRW'
        const account: Account = {
          id: e.id, name: e.name, kind: e.kind, archived: false, currency, accountNumber:e.accountNumber??'',
          balances: new Map([[currency, 0]]),
          get cash() { return this.balances.get(this.currency)! },
        }
        accounts.set(e.id, account)
        active.set(e.id, new Set())
        lastAt.set(e.id, e.at)
        move(account, e, e.cash, '계좌 등록')
        for (const balance of e.additional??[]) openBalance(account, e, balance)
        break
      }
      case 'addCurrency': {
        openBalance(accountFor(e.accountId, e), e, e)
        break
      }
      case 'editAccount': {
        const account=accounts.get(e.accountId)
        check(account, '수정할 계좌를 찾을 수 없어요.')
        account.name=e.name
        account.accountNumber=e.accountNumber
        if (e.kind !== undefined) account.kind = e.kind
        if(e.unitChange) move(account,e,0,e.unitChange.from+' → '+e.unitChange.to)
        break
      }
      case 'rate': break
      case 'editAmount': case 'editInvestment': case 'moveInvestment': break // Applied during projection.
      case 'archive': {
        const account = accountFor(e.accountId, e)
        check([...account.balances.values()].every(n => n === 0), '모든 통화의 잔액이 0인 계좌만 보관할 수 있어요.')
        for (const p of positions.values()) {
          check(p.accountId !== account.id || p.status !== 'open', '보유 종목이 남아 있는 계좌는 보관할 수 없어요.')
        }
        account.archived = true
        break
      }
      case 'deposit': case 'withdraw': case 'transfer': case 'adjust': case 'reverse': {
        const account = accountFor(e.accountId, e)
        if (e.type === 'adjust') {
          const currency = e.currency ?? account.currency
          const before = account.balances.get(currency)!
          // Revising an earlier amount can make an existing adjustment unnecessary.
          const lastEdit = lastRevision.get(account.id + '/' + currency) ?? 0
          check(before !== e.amount || lastEdit > (revisions.get(e.id)?.get(currency) ?? e.recordedAt),
            '조정 전후 잔액이 같아요.')
          move(account, e, e.amount - before, e.reason, e.currency)
        } else if (e.type === 'reverse') {
          const original = corrections.get(e.ref!)
          check(original?.accountId === account.id, '정정할 수 있는 잔액 조정 기록이 아니에요.')
          check(!e.currency || original.currency === e.currency, '원본 조정과 통화가 달라요.')
          move(account, e, original.before - original.after, e.reason, original.currency)
          corrections.delete(e.ref!)
        } else if (e.type === 'transfer') {
          const target = accountFor(e.to!, e)
          move(account, e, -e.amount, e.reason || `${target.name}(으)로 이체`, e.currency)
          move(target, e, e.received??e.amount, e.reason || `${account.name}에서 이체`, e.toCurrency)
        } else {
          const deposit = e.type === 'deposit'
          move(account, e, deposit ? e.amount : -e.amount, e.reason || (deposit ? '입금' : '출금'), e.currency)
        }
        break
      }
      case 'open': {
        const removed = deletedInvestments.has(e.id)
        const account = accountFor(e.accountId, removed ? undefined : e)
        const currency=e.currency??account.currency
        const key = keyFor(e.code, e.name, currency)
        // Earlier quotes may still be shared with another note for the same security.
        instruments.add(key)
        if (removed) {
          removedEntries.add(e.id)
          break
        }
        const keys = active.get(account.id)!
        check(!keys.has(key), '이 계좌에 이미 등록된 종목이에요. 기존 노트에서 매수해 주세요.')
        keys.add(key)
        const cost = safe(tradeGross(e) + e.fee)
        const plan = setPlan(e.plan, e.mode)
        if (e.mode === 'buy') {
          firstBuy(plan, e)
          move(account, e, -(e.settlement??cost), `${e.name} 매수`, e.settlementCurrency)
        }
        positions.set(e.id, {
          id: e.id, accountId: account.id, name: e.name, code: e.code, key, currency,
          status: e.mode === 'watch' ? 'watch' : 'open', qty: e.qty, cost,
          avg: e.qty ? cost / e.qty : 0, realized: 0, invested: cost, plan, events: [e],
        })
        break
      }
      case 'plan': case 'hold': case 'buy': case 'sell': {
        const p = positions.get(e.positionId)
        check(p && p.status !== 'closed', '진행 중인 투자 노트를 찾을 수 없어요.')
        check(e.at >= p.events[0].at, '노트 등록 시각보다 앞서 기록할 수 없어요.')
        const account = accountFor(p.accountId, e.type === 'hold' || e.type === 'plan' ? undefined : e)
        if (e.type === 'plan') {
          p.plan = setPlan(e.plan, p.status === 'watch' ? 'watch' : 'change', p.plan)
        } else if (e.type === 'hold') {
          check(p.status === 'open', '보유 중인 종목만 보유 판단을 기록할 수 있어요.')
        } else {
          const delta = trade(p, e)
          const cash=e.settlement===undefined?delta:e.type==='buy'?-e.settlement:e.settlement
          move(account, e, cash, `${p.name} ${e.type === 'buy' ? '매수' : '매도'} · ${e.reason}`, e.settlementCurrency)
          if (!p.qty) active.get(account.id)!.delete(p.key)
        }
        p.events.push(e)
        break
      }
      case 'quotes':
        for (const q of e.quotes) {
          check(instruments.has(q.key) || movedKeys.has(q.key), '시세와 연결된 종목을 찾을 수 없어요.')
          check(q.at >= (quotes.get(q.key)?.at ?? 0), '이미 더 최근 시세가 저장돼 있어요.')
          quotes.set(q.key, q)
        }
        break
    }
  }

  let total = 0
  let cost = 0
  const accountValues=new Map([...accounts.values()].map(a=>[a.id,accountCash(a,rates,a.currency)]))
  for (const account of accounts.values()) total = safe(total + accountCash(account,rates))
  for (const p of positions.values()) {
    cost = safe(cost + toKrw(p.cost,p.currency,rates))
    const market=shareAmount(quotes.get(p.key)?.price ?? 0, p.qty)
    total = safe(total + toKrw(market,p.currency,rates))
    const account=accounts.get(p.accountId)!
    accountValues.set(account.id,safe(accountValues.get(account.id)!+convertMoney(market,p.currency,account.currency,rates)))
    toKrw(p.realized,p.currency,rates)
    if(p.plan.stop) toKrw(shareAmount(p.plan.stop,p.qty),p.currency,rates)
  }
  let visibleJournal = journal
  if (removedEntries.size) {
    const keys = new Set([...positions.values()].map(position => position.key))
    for (const key of quotes.keys()) if (!keys.has(key)) quotes.delete(key)
    visibleJournal = journal.flatMap<JournalEntry>(event => {
      if (removedEntries.has(event.id) || (event.type === 'editInvestment' && removedEntries.has(event.ref))) return []
      if (event.type !== 'quotes') return [event]
      const retained = event.quotes.filter(quote => keys.has(quote.key))
      return retained.length ? [{ ...event, quotes: retained }] : []
    })
  }
  return { accounts: [...accounts.values()], positions: [...positions.values()], movements, quotes, rates, journal: visibleJournal }
}
