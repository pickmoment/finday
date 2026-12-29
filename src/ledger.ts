import type { Account, Book, Currency, Entry, JournalEntry, Movement, Plan, Position, Quote } from './types.ts'
import { convertMoney, isCurrency, relabelAmount, toKrw, validRate } from './money.ts'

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
  check(Number.isSafeInteger(qty) && qty > 0 && qty <= position.qty, '매도 수량은 보유 수량 이내로 입력해 주세요.')
  if (qty === position.qty) return position.cost
  // Preserve rounding at the time of the sale, even after a unit correction.
  if (saleCurrency && position.currency && saleCurrency!==position.currency) {
    const cost=relabelAmount(position.cost,position.currency,saleCurrency)
    const basis=soldCost({cost,qty:position.qty},qty)
    return relabelAmount(basis,saleCurrency,position.currency)
  }
  // Round the exact ratio once, even when cost * qty exceeds Number.MAX_SAFE_INTEGER.
  const denominator = BigInt(position.qty)
  return Number((BigInt(position.cost) * BigInt(qty) + denominator / 2n) / denominator)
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
    amount(stage.qty, '계획 수량', 1)
    check(typeof stage.done === 'boolean', '분할 매매 체결 여부를 확인해 주세요.')
  }
}

function validateEntry(e: unknown): asserts e is Entry {
  record(e)
  text(e.id, '기록 식별자')
  time(e.at)
  time(e.recordedAt)
  check(e.at <= e.recordedAt, '적용 시각은 기록 시각보다 늦을 수 없어요.')
  const shape = (...keys: string[]) => fields(e, ['id', 'type', 'at', 'recordedAt', 'observed', ...keys])
  if (e.observed !== undefined) amount(e.observed, '판단 시점 가격', 1)
  switch (e.type) {
    case 'editAccount':
    case 'account':
      text(e.name, '계좌 별명')
      if(e.type==='editAccount' || e.accountNumber!==undefined) {
        text(e.accountNumber,'계좌번호',true)
        check(!e.accountNumber || (e.accountNumber.length<=40 && /^[0-9 -]+$/.test(e.accountNumber) && /[0-9]/.test(e.accountNumber)), '계좌번호는 숫자, 공백, 하이픈으로 40자 이내로 입력해 주세요.')
      }
      if(e.type==='editAccount'){
        shape('accountId','name','accountNumber','unitChange')
        text(e.accountId,'계좌')
        if(e.unitChange!==undefined) {
          const change=e.unitChange
          record(change)
          fields(change,['from','to','rate'])
          check(isCurrency(change.from) && isCurrency(change.to) && change.from!==change.to,'변경 전후 통화를 확인해 주세요.')
          if(change.rate!==undefined) check(validRate(change.rate),'기준 환율을 확인해 주세요.')
        }
        break
      }
      shape('kind', 'name', 'cash','accountNumber','currency','rate')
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
    case 'archive':
      shape('accountId')
      text(e.accountId, '계좌')
      break
    case 'deposit': case 'withdraw': case 'transfer': case 'adjust': case 'reverse':
      shape('accountId', 'amount', 'reason', 'to', 'ref','received')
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
      shape('accountId', 'mode', 'name', 'code', 'price', 'qty', 'fee', 'plan', 'currency', 'rate', 'settlement')
      check(e.currency===undefined || isCurrency(e.currency),'지원하지 않는 거래 통화예요.')
      if(e.rate!==undefined) check(validRate(e.rate),'기준 환율을 확인해 주세요.')
      text(e.accountId, '계좌')
      text(e.name, '종목명')
      text(e.code, '종목 코드', true)
      check(e.mode === 'existing' || e.mode === 'buy' || e.mode === 'watch', '등록 방식을 확인해 주세요.')
      amount(e.qty, '수량', e.mode === 'watch' ? 0 : 1)
      amount(e.price, '가격', e.mode === 'buy' ? 1 : 0)
      amount(e.fee, '비용')
      check(e.mode === 'buy' || !e.fee, '신규 매수에만 비용을 입력할 수 있어요.')
      check(e.mode !== 'watch' || (!e.qty && !e.price), '관심 종목은 체결 기록 없이 등록해 주세요.')
      validatePlan(e.plan)
      break
    case 'buy': case 'sell':
      shape('positionId', 'price', 'qty', 'fee', 'reason', 'stageId', 'plan', 'settlement')
      text(e.positionId, '투자 노트')
      amount(e.qty, '수량', 1)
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

function firstBuy(plan: Plan, cost: number, qty: number) {
  check(BigInt(plan.stop) * BigInt(qty) < BigInt(cost) && BigInt(cost) < BigInt(plan.goal) * BigInt(qty),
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
  const gross = safe(e.qty * e.price)
  let delta: number
  if (e.type === 'buy') {
    const paid = safe(gross + e.fee)
    if (initial) firstBuy(position.plan, paid, e.qty)
    position.qty = safe(position.qty + e.qty)
    position.cost = safe(position.cost + paid)
    position.invested = safe(position.invested + paid)
    position.status = 'open'
    delta = -paid
  } else {
    const basis = soldCost(position, e.qty, e.saleCurrency)
    check(e.fee <= gross, '매도 비용이 매도 금액을 초과할 수 없어요.')
    delta = gross - e.fee
    position.qty -= e.qty
    position.cost -= basis
    position.realized = safe(position.realized + (delta - basis))
    if (!position.qty) position.status = 'closed'
  }
  position.avg = position.qty ? position.cost / position.qty : 0
  return delta
}

// Keep stored entries in their original units. Project them to the account's
// latest denomination for replay, including both legs of a historical transfer.
function projectUnits(entries:Entry[]) {
  const final=new Map<string,Currency>()
  const nativePrices=new Set<string>()
  for(const e of entries) {
    if(e.type==='editAccount' && e.unitChange) final.set(e.accountId,e.unitChange.to)
    if(e.type==='quotes') for(const q of e.quotes) nativePrices.add(q.key)
  }
  const current=new Map<string,Currency>()
  const rates:Book['rates']=new Map()
  const positions=new Map<string,Extract<Entry,{type:'open'}>>()
  const owners=new Map<string,Map<string,string>>()
  const journal:JournalEntry[]=[]
  function register(c:Currency,rate:number|undefined,at:number) {
    if(c!=='KRW' && !rates.has(c)) {
      check(rate!==undefined,'처음 등록하는 외화의 원화 환율을 입력해 주세요.')
      rates.set(c,{rate,at})
    } else check(rate===undefined,'기존 환율은 환율 수정에서 변경해 주세요.')
  }
  function units(id:string) {
    const from=current.get(id)
    check(from,'연결된 계좌를 찾을 수 없어요.')
    const to=final.get(id)??from
    return {from,to,convert:(value:number)=>relabelAmount(value,from,to)}
  }
  function track(p:Extract<Entry,{type:'open'}>) {
    const {from,to}=units(p.accountId)
    const source=keyFor(p.code,p.name,p.currency??from)
    if(!owners.has(source)) owners.set(source,new Map())
    owners.get(source)!.set(p.id,keyFor(p.code,p.name,p.currency??to))
  }
  for(const e of entries) {
    if(e.type==='account') {
      const currency=e.currency??'KRW'
      register(currency,e.rate,e.recordedAt)
      current.set(e.id,currency)
      const {to,convert}=units(e.id)
      journal.push(to===currency?e:{...e,currency:to,rate:undefined,cash:convert(e.cash)})
      continue
    }
    if(e.type==='editAccount' && e.unitChange) {
      const {from,to,rate}=e.unitChange
      check(current.get(e.accountId)===from,'변경 전 계좌 통화가 일치하지 않아요.')
      register(to,rate,e.recordedAt)
      current.set(e.accountId,to)
      for(const p of positions.values()) if(p.accountId===e.accountId && !p.currency) {
        owners.get(keyFor(p.code,p.name,from))?.delete(p.id)
        track(p)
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
      const currency=e.currency??from
      register(currency,e.rate,e.recordedAt)
      check(!e.code || (currency==='KRW'?/^[0-9A-Z]{6}$/:/^[A-Z0-9][A-Z0-9.-]{0,14}$/).test(e.code),
        currency==='KRW'?'종목 코드는 영문 대문자와 숫자 6자리로 입력해 주세요.':'해외 종목 코드를 확인해 주세요.')
      positions.set(e.id,e)
      track(e)
    }
    const position=e.type==='open'?e:'positionId' in e?positions.get(e.positionId):undefined
    if(e.type==='open' || e.type==='buy' || e.type==='sell') {
      check(position,'진행 중인 투자 노트를 찾을 수 없어요.')
      const {from,to,convert}=units(position.accountId)
      const trades=e.type!=='open' || e.mode==='buy'
      const cross=position.currency && position.currency!==from
      const net=safe(e.price*e.qty+(e.type==='sell'?-e.fee:e.fee))
      if(trades && cross) {
        amount(e.settlement,'계좌 결제 금액',net===0?0:1)
        check(net!==0 || e.settlement===0,'결제 금액을 확인해 주세요.')
      } else check(e.settlement===undefined,'다른 통화로 매매할 때만 결제 금액을 입력해 주세요.')
      // A separately chosen currency stays fixed across account unit corrections.
      // Only the historical cash leg follows the account, even if units now match.
      if(position.currency) {
        journal.push(trades && (cross || from!==to) ? {...e,settlement:convert(e.settlement??net)} : e)
        continue
      }
    } else if(position?.currency) {journal.push(e);continue}
    if(e.type==='transfer') {
      const source=units(e.accountId), target=units(e.to!)
      check(source.from===target.from ? e.received===undefined : e.received!==undefined,
        '통화가 다를 때만 실제 입금 금액을 입력해 주세요.')
      const amount=source.convert(e.amount), received=target.convert(e.received??e.amount)
      journal.push({...e,amount,received:source.to===target.to && amount===received?undefined:received})
      continue
    }
    if(!final.size) {journal.push(e);continue}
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
          quotes.set(key,{...q,key,price:units(positions.get(id)!.accountId).convert(q.price)})
        }
      }
      journal.push({...e,quotes:[...quotes.values()]})
      continue
    }
    const accountId='positionId' in e ? positions.get(e.positionId)?.accountId : 'accountId' in e ? e.accountId : undefined
    if(!accountId || !final.has(accountId)) {journal.push(e);continue}
    const {convert,from}=units(accountId)
    const item:JournalEntry={...e}
    if(item.type==='sell') item.saleCurrency=from
    if('amount' in item) item.amount=convert(item.amount)
    if('price' in item) {
      item.price=convert(item.price)
      item.fee=convert(item.fee)
    }
    if(item.observed!==undefined) item.observed=convert(item.observed)
    if('plan' in item && item.plan) {
      const plan=item.plan
      item.plan={...plan,stop:convert(plan.stop),goal:convert(plan.goal),
        stages:plan.stages.map(s=>({...s,price:convert(s.price)}))}
    }
    journal.push(item)
  }
  return {rates,journal}
}

/** Rebuild balances and holdings from the append-only log. Inputs are never mutated. */
export function replay(entries: unknown): Book {
  check(Array.isArray(entries), '거래 기록은 목록 형식이어야 해요.')
  for(const e of entries) validateEntry(e)
  const {rates,journal}=projectUnits(entries)
  const accounts = new Map<string, Account>()
  const positions = new Map<string, Position>()
  const movements: Movement[] = []
  const quotes = new Map<string, Quote>()
  const ids = new Set<string>()
  const instruments = new Set<string>()
  const active = new Map<string, Set<string>>()
  const lastAt = new Map<string, number>()
  const corrections = new Map<string, Movement>()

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

  function move(account: Account, event: Entry, delta: number, reason: string) {
    const before = account.cash
    const after = safe(before + delta)
    check(after >= 0, `${account.name} 계좌의 잔액이 부족해요.`)
    account.cash = after
    const movement = { accountId: account.id, event, before, after, reason }
    movements.push(movement)
    if (event.type === 'adjust') corrections.set(event.id, movement)
  }

  for (const e of journal) {
    check(!ids.has(e.id), '이미 저장된 기록이에요.')
    ids.add(e.id)
    switch (e.type) {
      case 'account': {
        const currency=e.currency??'KRW'
        const account = { id: e.id, name: e.name, kind: e.kind, archived: false, cash: 0, currency, accountNumber:e.accountNumber??'' }
        accounts.set(e.id, account)
        active.set(e.id, new Set())
        lastAt.set(e.id, e.at)
        move(account, e, e.cash, '계좌 등록')
        break
      }
      case 'editAccount': {
        const account=accounts.get(e.accountId)
        check(account, '수정할 계좌를 찾을 수 없어요.')
        account.name=e.name
        account.accountNumber=e.accountNumber
        if(e.unitChange) move(account,e,0,e.unitChange.from+' → '+e.unitChange.to)
        break
      }
      case 'rate': break
      case 'archive': {
        const account = accountFor(e.accountId, e)
        check(!account.cash, '잔액이 0인 계좌만 보관할 수 있어요.')
        for (const p of positions.values()) {
          check(p.accountId !== account.id || p.status !== 'open', '보유 종목이 남아 있는 계좌는 보관할 수 없어요.')
        }
        account.archived = true
        break
      }
      case 'deposit': case 'withdraw': case 'transfer': case 'adjust': case 'reverse': {
        const account = accountFor(e.accountId, e)
        if (e.type === 'adjust') {
          check(account.cash !== e.amount, '조정 전후 잔액이 같아요.')
          move(account, e, e.amount - account.cash, e.reason)
        } else if (e.type === 'reverse') {
          const original = corrections.get(e.ref!)
          check(original?.accountId === account.id, '정정할 수 있는 잔액 조정 기록이 아니에요.')
          move(account, e, original.before - original.after, e.reason)
          corrections.delete(e.ref!)
        } else if (e.type === 'transfer') {
          check(e.to !== e.accountId, '서로 다른 계좌를 선택해 주세요.')
          const target = accountFor(e.to!, e)
          move(account, e, -e.amount, e.reason || `${target.name}(으)로 이체`)
          move(target, e, e.received??e.amount, e.reason || `${account.name}에서 이체`)
        } else {
          const deposit = e.type === 'deposit'
          move(account, e, deposit ? e.amount : -e.amount, e.reason || (deposit ? '입금' : '출금'))
        }
        break
      }
      case 'open': {
        const account = accountFor(e.accountId, e)
        check(account.kind === 'broker', '증권 계좌에만 종목을 등록할 수 있어요.')
        const currency=e.currency??account.currency
        const key = keyFor(e.code, e.name, currency)
        const keys = active.get(account.id)!
        check(!keys.has(key), '이 계좌에 이미 등록된 종목이에요. 기존 노트에서 매수해 주세요.')
        keys.add(key)
        instruments.add(key)
        const cost = safe(e.qty * e.price + e.fee)
        const plan = setPlan(e.plan, e.mode)
        if (e.mode === 'buy') {
          firstBuy(plan, cost, e.qty)
          move(account, e, -(e.settlement??cost), `${e.name} 매수`)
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
          move(account, e, cash, `${p.name} ${e.type === 'buy' ? '매수' : '매도'} · ${e.reason}`)
          if (!p.qty) active.get(account.id)!.delete(p.key)
        }
        p.events.push(e)
        break
      }
      case 'quotes':
        for (const q of e.quotes) {
          check(instruments.has(q.key), '시세와 연결된 종목을 찾을 수 없어요.')
          check(q.at >= (quotes.get(q.key)?.at ?? 0), '이미 더 최근 시세가 저장돼 있어요.')
          quotes.set(q.key, q)
        }
        break
    }
  }

  let total = 0
  let cost = 0
  const accountValues=new Map([...accounts.values()].map(a=>[a.id,a.cash]))
  for (const account of accounts.values()) total = safe(total + toKrw(account.cash,account.currency,rates))
  for (const p of positions.values()) {
    cost = safe(cost + toKrw(p.cost,p.currency,rates))
    const market=(quotes.get(p.key)?.price ?? 0) * p.qty
    total = safe(total + toKrw(market,p.currency,rates))
    const account=accounts.get(p.accountId)!
    accountValues.set(account.id,safe(accountValues.get(account.id)!+convertMoney(market,p.currency,account.currency,rates)))
    toKrw(p.realized,p.currency,rates)
    if(p.plan.stop) toKrw(p.plan.stop*p.qty,p.currency,rates)
  }
  return { accounts: [...accounts.values()], positions: [...positions.values()], movements, quotes, rates, journal }
}
