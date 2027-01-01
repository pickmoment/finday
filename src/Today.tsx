import {useState} from 'react'
import { Plus, PencilLine, Search, ChevronRight, ArrowDownRight, ArrowUpRight, Clock3, CircleCheck, CalendarDays, Wallet, ChartNoAxesCombined, Layers, CircleAlert, Bell, BookOpen, ArrowRight } from 'lucide-react'
import type { Book, InvestmentRoute, Position } from './types'
import { threshold } from './ledger'
import { won, fmt, fmtQty, signed, pct, dateKey, dateTime, moneyDigits } from './ui'
import { toKrw, valuation } from './money'
import { shareAmount } from './quantity'
import { AccountFilter, useAccountFilter } from './AccountFilter'
import { ListSort } from './ListSort'
import './today.css'

const labels = {stop:'손절 도달',goal:'익절 도달',inside:'범위 내',missing:'시세 미입력',stale:'시세 확인',unplanned:'계획 미작성'}
const order = ['stop','goal','missing','stale','unplanned','inside']
const holdingSorts = { review: '검토 우선순', name: '종목명순', value: '평가액 높은 순', returnHigh: '수익률 높은 순', returnLow: '수익률 낮은 순' }
type HoldingSort = keyof typeof holdingSorts
type Props = {book:Book;open:(r:InvestmentRoute)=>void;editQuotes:()=>void; addAccount:()=>void;goAccounts:()=>void;goAnalytics:()=>void; now:number; demo:boolean}

function Band({p,price}:{p:Position;price?:number}){
  const {stop,goal}=p.plan
  if (!stop || !goal) return <span className="range-empty">기준 설정하기</span>
  const location = (n:number)=>Math.min(100,Math.max(0,9+82*(n-stop)/(goal-stop)))+'%'
  return <span className="price-band">
    <span className="rail">
      {p.avg>0 && <i className="avg-mark" style={{left:location(p.avg)}}/>}
      {price!=null && <i className="price-mark" style={{left:location(price)}}/>}
    </span><span className="split"><span>{moneyDigits(stop,p.currency)}</span><span>{moneyDigits(goal,p.currency)}</span></span>
  </span>
}
function summarize(book:Book,now:number){
  const active=book.positions.filter(p=>p.status!=='closed' && book.accounts.some(a=>a.id===p.accountId && !a.archived))
  const items=active.map(p=>{
    const q=book.quotes.get(p.key)
    const state=threshold(p,q,now)
    const valid=state!=='missing' && state!=='stale'
    const due=p.plan.review && p.plan.review<=dateKey(new Date(now))
    const stages=valid && q ? p.plan.stages.filter(s=>!s.done && (s.side==='buy'?q.price<=s.price:p.qty && q.price>=s.price)):[]
    const near=state==='inside' && q && (q.price-p.plan.stop)/q.price<=0.03
    return {p,q,state,stages,due,near}
  }).sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state))
  const held=items.filter(x=>x.p.status==='open')
  const stale=held.filter(x=>x.state==='stale').length
  return {...valuation(book),stale,held,items}
}

function sortHoldings(holdings: ReturnType<typeof summarize>['held'], sort: HoldingSort, rates: Book['rates']) {
  if (sort === 'review') return holdings
  if (sort === 'name') return [...holdings].sort((left, right) => left.p.name.localeCompare(right.p.name, 'ko-KR'))

  const ranked = holdings.map(holding => {
    const { p, q } = holding
    if (!q) return { holding, score: undefined }
    const amount = shareAmount(q.price, p.qty)
    if (sort === 'value') return { holding, score: toKrw(amount, p.currency, rates) }
    const direction = sort === 'returnLow' ? -1 : 1
    return { holding, score: p.cost ? direction * (amount / p.cost - 1) : undefined }
  })
  return ranked.sort((left, right) => {
    if (left.score === undefined) return right.score === undefined ? 0 : 1
    if (right.score === undefined) return -1
    return right.score - left.score
  }).map(({ holding }) => holding)
}

export function Today({book,open,editQuotes,addAccount,goAccounts,goAnalytics,now,demo}:Props){
  const [filter,pick]=useState('all')
  const [sort,setSort]=useState<HoldingSort>('review')
  const brokerAccounts=book.accounts.filter(a=>!a.archived && a.kind==='broker')
  const accountFilter=useAccountFilter(brokerAccounts)
  const {items,held,cash,total,gain,basis,value,missing,stale}=summarize(book,now)
  const investRatio=total?value/total:0
  const [expanded,setExpanded]=useState(false)
  const openNote=(p:Position)=>open({mode:'detail',id:p.id})
  const hasAccount=book.accounts.some(a=>!a.archived)
  const foreign=[...new Set([...book.accounts.filter(a=>!a.archived).flatMap(a=>[...a.balances.keys()]),...held.map(({p})=>p.currency)].filter(c=>c!=='KRW'))]
  const broker=brokerAccounts.length>0
  const issues=items.filter(x=>!x.q || x.state==='stale')
  const notices:{label:string;text:string;icon:typeof Bell;tone:string;click:()=>void}[]=[]
  for (const {p,state,q} of held){
    if(state!=='stop' && state!=='goal') continue
    const done=p.events.at(-1)?.type==='hold' && p.events.at(-1)!.recordedAt>=q!.at
    notices.push({label:labels[state],text:p.name+' · '+(p.cost?pct(shareAmount(q!.price,p.qty)/p.cost-1):won(q!.price,p.currency))+(done?' · 확인함':''),icon:state==='goal'?ArrowUpRight:ArrowDownRight,tone:state,click:()=>openNote(p)})
  }
  if(issues.length) notices.push({label:'시세 확인',text:issues.length+'개 종목 갱신 필요',icon:Clock3,tone:'warn',click:editQuotes})
  for (const {p,stages,near,due,state} of items){
    const click=()=>openNote(p)
    if(near && p.qty) notices.push({label:'손절가 근접',text:p.name+' · 3% 이내',icon:CircleAlert,tone:'warn',click})
    for(const stage of stages){
      if(stage.side==='sell' && state==='goal' && stage.price===p.plan.goal) continue
      notices.push({label:stage.side==='sell'?'분할 매도':'매수가 도달',text:p.name+' · '+won(stage.price,p.currency),tone:'plan',icon:Layers,click})
    }
    if(due) notices.push({label:'계획 검토',text:p.name+' · '+p.plan.review,tone:'plan',icon:CalendarDays,click})
    if(state==='unplanned' && p.qty) notices.push({label:'기준 설정',text:p.name,tone:'warn',icon:PencilLine,click})
  }
  const accountHoldings=held.filter(({p})=>accountFilter.matches(p.accountId))
  const visible=sortHoldings(accountHoldings.filter(x=>filter==='all' || (filter==='check'?['missing','stale','unplanned'].includes(x.state):filter===x.state)),sort,book.rates)
  const filters=[['all','전체',accountHoldings.length] as const,...(['stop','goal','inside'] as const).map(k=>[k,labels[k],accountHoldings.filter(x=>x.state===k).length] as const)]
  const check=accountHoldings.filter(x=>['missing','stale','unplanned'].includes(x.state)).length
  const latest=items.reduce((ts,{q})=>Math.max(ts,q?.at||0),0)
  return <>
    <div className="page-head today-head">
      <div className="day-title"><h1>오늘의 자산</h1><span>{new Date(now).toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'long'})}</span></div>
      <div className="actions">
        <button className="btn" onClick={editQuotes}><Search size={17}/>시세 조회</button>
        {broker?<button className="btn primary" onClick={()=>open({mode:'new'})}><Plus size={19}/> 매수 기록</button>:
          <button className="btn primary" onClick={addAccount}><Plus size={18}/>{hasAccount?'증권 계좌 추가':'첫 계좌 만들기'}</button>}
      </div>
    </div>
    {!hasAccount && <section className="card first-use">
      <div className="welcome-mark"><Wallet size={32}/></div>
      <h2>내 자산 기록을 시작해 보세요</h2><p>계좌 별명과 현금 잔액만 있으면 돼요. 증권 계좌는 예수금만 적고 보유 종목을 따로 등록하세요.</p>
      <button className="btn primary" onClick={addAccount}>계좌 만들기 <ArrowRight size={17}/></button>
      <small>기록은 이 기기의 브라우저에만 저장돼요. 기기를 바꾸거나 데이터를 삭제하기 전에 설정에서 백업하세요.</small>
    </section>}
    {hasAccount && <>
      <div className="overview">
        <section className="wealth">
          <div className="wealth-main">
            <div><button onClick={goAnalytics} className="wealth-label">{missing?'확인된 자산':'총자산'} <ChevronRight size={16}/></button>
              <div className="balance">{fmt(total)}<span>원</span></div>
              <div className="wealth-profit">평가손익 <strong className={gain<0?'loss':'profit'}>{signed(gain)} {basis>0 && ' ('+pct(gain/basis)+')'}</strong></div>
            </div>
            <button className="donut" aria-label="투자 비중 분석" onClick={goAnalytics}>
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle cx="60" cy="60" r="50" pathLength="100" stroke="#51817e"/>
                <circle cx="60" cy="60" r="50" pathLength="100" stroke="#90f2cb" strokeDasharray={investRatio*100+' 100'}/>
              </svg>
              <span>투자 비중<b>{(100*investRatio).toFixed(1)}%</b></span>
            </button>
          </div>
          <div className="wealth-bottom">
            <button onClick={goAccounts}><span><i/>현금 자산</span><strong>{won(cash)}</strong></button>
            <button onClick={goAnalytics}><span><i/>투자 평가액</span><strong>{won(value)}</strong></button>
          </div>
          {(missing>0 || stale>0) && <small className="excluded">{[missing?'시세 미입력 '+missing+'건 제외':'',stale?'이전 시세 '+stale+'건 포함':''].filter(Boolean).join(' · ')}</small>}
          {foreign.length>0 && <button className="fx-summary" onClick={goAccounts}>입력한 환율로 원화 환산 · {foreign.join(', ')} <ChevronRight size={14}/></button>}
        </section>
        <section className="card briefing">
          <div className="split"><h2><Bell size={19}/> 투자 브리핑 <span>{notices.length}</span></h2>
            {notices.length>3 && <button className="text-btn" onClick={()=>setExpanded(!expanded)}>{expanded?'접기':'전체 보기'}</button>}</div>
          <div className="brief-list">
            {notices.slice(0,expanded?undefined:3).map(({icon:Icon,label,text,tone,click},i)=>
              <button key={i} onClick={click} className={'brief-item '+tone}><i><Icon size={18} strokeWidth={2.3}/></i><strong>{label}</strong><span>{text}</span><ChevronRight size={17}/></button>)}
            {!notices.length && <div className="quiet"><CircleCheck size={29}/>{items.length?'지금 검토할 계획이 없어요.':'투자 계획을 세우면 여기에서 확인할 수 있어요.'}</div>}
          </div>
        </section>
      </div>
      <div className="holding-head"><h2>보유 종목 <span>{accountHoldings.length}</span></h2>
        {broker && <div className="list-controls">
          {held.length>0 && <ListSort label="보유 종목 정렬" options={holdingSorts} value={sort} onChange={setSort} />}
          <AccountFilter filter={accountFilter} />
        </div>}
        {held.length>0 && <div className="tabs" role="group" aria-label="보유 상태 필터">
          {filters.map(([key,label,count])=><button key={key} className={filter===key?'active':''} aria-pressed={filter===key} onClick={()=>pick(key)}>{label} <span>{count}</span></button>)}
          {(check>0 || filter==='check') && <button className={filter==='check'?'active':''} aria-pressed={filter==='check'} onClick={()=>pick('check')}>확인 필요 {check}</button>}
        </div>}
      </div>
      <section className="card holdings">
        {visible.length>0 && <div className="hold-row hold-labels"><span>종목 / 수량</span><span>현재가 / 평단가</span><span>평가손익 / 수익률</span><span>손절가 — 익절가</span><span>검토 상태</span><span/></div>}
        {visible.map(({p,q,state})=>{
          const diff=q?shareAmount(q.price,p.qty)-p.cost:0
          return <button key={p.id} className={'hold-row '+state} onClick={()=>openNote(p)}>
            <span className="symbol-block"><i data-tone={p.name.codePointAt(0)!%5}>{Array.from(p.name)[0]}</i>
              <span><strong>{p.name}</strong><small>{fmtQty(p.qty)}주 · {book.accounts.find(a=>a.id===p.accountId)?.name}</small></span></span>
            <span className="price-block"><strong>{q?won(q.price,p.currency):'—'}</strong><small>평단 {won(p.avg,p.currency)}</small></span>
            <span className={'return-block '+(diff<0?'negative':diff>0?'positive':'')}><strong>{q?signed(diff,p.currency):'—'}</strong><small>{q && p.cost?pct(diff/p.cost):'—'}</small></span>
            <Band p={p} price={q?.price}/><span className="state-pill">{labels[state]}</span><ChevronRight size={17}/>
          </button>
        })}
        {!visible.length && <div className="first-use compact"><BookOpen size={25}/>
          {accountHoldings.length?'해당 상태의 종목이 없어요.':held.length?'선택한 계좌에 보유 종목이 없어요.':'아직 보유 종목이 없어요.'}
          {accountHoldings.length?<button className="btn small" onClick={()=>pick('all')}>상태 필터 해제</button>:
            held.length?<button className="btn small" onClick={accountFilter.clear}>전체 계좌 보기</button>:
            <button className="btn small" onClick={broker?()=>open({mode:'existing'}):addAccount}>{broker?'기존 보유 종목 등록':'증권 계좌 추가'}</button>}</div>}
      </section>
      <div className="split below-list"><small>{latest? (items.every(i=>i.q?.source==='demo')?'가상 종목과 예시 시세': '최근 시세 '+dateTime(latest))+' · 종목별 시각과 출처는 상세에서 확인하세요.':demo?'예시 장부':'계좌와 투자 노트는 이 브라우저에 저장됩니다.'}</small>
        <button className="text-btn" onClick={goAnalytics}><ChartNoAxesCombined size={16}/>투자 분석</button></div>
    </>}
  </>
}
