import './base.css'
import { createRoot } from 'react-dom/client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Wallet, NotebookPen, LayoutGrid, ChartNoAxesColumn, Settings2, Eye, EyeOff, Check, CircleHelp, Download, BookOpen } from 'lucide-react'
import type { AccountRoute, InvestmentRoute, Commit, Entry, Book } from './types'
import { Modal,setPrivacy } from './ui'
import { demoEntries } from './demo'
import { readPortfolio, subscribePortfolio, writePortfolio, StorageConflictError, type StorageSlot } from './storage'
import { latestNumbers,replay,threshold } from './ledger'
import { AccountsPage,AccountOverlay } from './Accounts'
import { InvestmentOverlay,NotesPage } from './Invest'
import { Analytics } from './Analytics'
import { Settings } from './Settings'
import { Today } from './Today'
import { Quotes } from './Quotes'
import { FeedSettings,useFeed } from './Feed.tsx'
import { CalculatorProvider, CalculatorWidget } from './Calculator'

type Overlay = 'books'|'settings'|'quotes'|{account:AccountRoute}|{invest:InvestmentRoute}|null
type Portfolio = {revision:number;data:Entry[];book:Book}
const pages=[['today','오늘',LayoutGrid],['accounts','계좌',Wallet],['notes','투자 노트',NotebookPen],['analytics','분석',ChartNoAxesColumn]] as const
type Page = (typeof pages)[number][0] | 'account-summary'
function get(key:string){try{return localStorage.getItem('finday:'+key)??''}catch{return ''}}
function set(key:string,value:string){try{localStorage.setItem('finday:'+key,value)}catch{/* 비공개 창에서는 현재 세션에만 적용 */}}
function initialPage():Page{
  const hash=location.hash.slice(1)
  return hash==='account-summary'?hash:pages.find(([id])=>id===hash)?.[0]??'today'
}
function App(){
  const [slot,change]=useState<StorageSlot>(get('book')==='personal'?'personal':'demo')
  return <CalculatorProvider><Workspace key={slot} slot={slot} switchTo={next=>{set('book',next);change(next)}}/></CalculatorProvider>
}
function Workspace({slot,switchTo}:{slot:StorageSlot;switchTo:(slot:StorageSlot)=>void}){
  const demo=slot==='demo'
  const [portfolio,load]=useState<Portfolio>()
  const [failure,fail]=useState('')
  const [modal,show]=useState<Overlay>(null)
  const accountPreference=`investment-account:${slot}`
  const [lastInvestmentAccount,selectInvestmentAccount]=useState(()=>get(accountPreference))
  const [page,setPage]=useState(initialPage)
  const [now,tick]=useState(Date.now)
  const [online,connected]=useState(navigator.onLine)
  const [privacy,hide]=useState(get('privacy')==='on')
  const [toast,notify]=useState('')
  const [url,changeUrl]=useState(get('feed:'+slot))
  const [install,setInstall]=useState(promptInstall)
  const [offlineReady,cacheReady]=useState(!!navigator.serviceWorker?.controller)
  const lock=useRef(false)
  const current=useRef<Portfolio|undefined>(undefined)
  const empty=useMemo(()=>replay([]),[])
  const close=()=>show(null)
  const account=(route:AccountRoute)=>show({account:route})
  const addAccount=()=>account({mode:'account',kind:'broker'})
  const invest=(route:InvestmentRoute)=>show({invest:route})
  const editQuotes=()=>show('quotes')
  function rememberInvestmentAccount(id:string){
    selectInvestmentAccount(id)
    set(accountPreference,id)
  }
  function navigate(to:Page){
    location.hash=to
    setPage(to); close();window.scrollTo(0,0)
  }
  useEffect(()=>{
    const move=()=>{setPage(initialPage());close();window.scrollTo(0,0)}
    const refresh=()=>{connected(navigator.onLine);tick(Date.now())}
    const updateInstall=()=>setInstall(promptInstall)
    const timer=setInterval(refresh,15000)
    window.addEventListener('hashchange',move)
    window.addEventListener('online',refresh)
    window.addEventListener('offline',refresh)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('installready',updateInstall)
    navigator.serviceWorker?.ready.then(()=>cacheReady(true))
    return ()=>{
      clearInterval(timer);window.removeEventListener('hashchange',move)
      window.removeEventListener('online',refresh);window.removeEventListener('offline',refresh)
      document.removeEventListener('visibilitychange',refresh);window.removeEventListener('installready',updateInstall)
    }
  },[])
  useEffect(()=>{
    if(!toast) return
    const timer=setTimeout(()=>notify(''),3300)
    return ()=>clearTimeout(timer)
  },[toast])
  useEffect(()=>{
    let disposed=false
    async function sync(){
      try{
        const saved=await readPortfolio(slot)
        if(disposed || (current.current && current.current.revision >= (saved?.revision??0))) return
        const data=saved?.data??(demo?demoEntries():[])
        const value={revision:saved?.revision??0,data,book:replay(data)}
        if(current.current){close();notify('다른 탭에서 변경한 장부를 반영했어요.')}
        current.current=value;load(value);fail('')
      }catch(err){if(!disposed) fail('장부를 열 수 없습니다. 브라우저 저장소를 확인해 주세요. '+(err instanceof Error?err.message:''))}
    }
    const unsubscribe=subscribePortfolio(slot,sync)
    void sync()
    return ()=>{disposed=true;unsubscribe()}
  },[slot])
  async function replace(entries:Entry[]){
    if(!portfolio || lock.current) throw Error('다른 기록을 저장 중이에요. 잠시 후 다시 시도해 주세요.')
    if(current.current!==portfolio) throw new StorageConflictError()
    lock.current=true
    try{
      const data=latestNumbers(entries)
      const book=replay(data)
      const revision=await writePortfolio(slot,data,portfolio.revision)
      const value={revision,data,book}
      current.current=value;load(value);tick(Date.now())
    }finally{lock.current=false}
  }
  async function restore(entries:Entry[]){
    await replace(entries)
    show(active=>active==='settings'?null:active)
    notify((demo?'예시 장부':'내 장부')+'에 기록 '+entries.length+'건을 복원했어요.')
  }
  const commit:Commit=async(action,at)=>{
    if(!portfolio) throw Error('장부를 불러오는 중이에요.')
    const recordedAt=Date.now()
    const entry:Entry={...action,id:crypto.randomUUID(),at:at??recordedAt,recordedAt}
    if('positionId' in entry && entry.type!=='deleteInvestment' && entry.type!=='moveInvestment'){
      const p=portfolio.book.positions.find(p=>p.id===entry.positionId)
      const q=p && book.quotes.get(p.key)
      if(p && q && q.at<=entry.at && threshold(p,q,recordedAt)!=='stale') entry.observed=q.price
    }
    await replace([...portfolio.data,entry])
    if(action.type==='deleteInvestment') {
      show(active => active && typeof active === 'object' && 'invest' in active && active.invest.mode === 'delete' && active.invest.id === action.positionId ? null : active)
      notify('투자 노트를 삭제했어요.')
    }
    else if(action.type==='moveInvestment') notify('투자 노트 계좌를 변경했어요.')
    else if(action.type!=='quotes'||action.quotes.some(q=>q.source==='manual')) notify((demo?'예시 장부에 ':'')+(action.type==='quotes'?'시세를 반영했어요.':'기록을 저장했어요.'))
  }
  const raw=portfolio?.book??empty
  const feed=useFeed(raw,url,commit,!!modal||!portfolio)
  const book=useMemo(()=>{
    const quotes=new Map(raw.quotes)
    for(const [key,q] of quotes) if((q.source==='auto' && (!online || feed.staleKeys.has(key))) || (!demo && q.source==='demo')) quotes.set(key,{...q,source:'delayed'})
    return {...raw,quotes}
  },[raw,online,demo,feed.staleKeys])
  setPrivacy(privacy)
  if(!portfolio) return <main className="first-use"><img src="./mark.svg" width="46" alt="FinDay"/>{failure||'장부를 불러오는 중이에요.'}{failure && <button className="btn" onClick={()=>location.reload()}>다시 시도</button>}</main>
  const toggle=()=>{set('privacy',privacy?'off':'on');hide(!privacy)}
  const choose=(target:StorageSlot)=>{if(target===slot) close();else {navigate('today');switchTo(target)}}
  const accountPage=page==='accounts'||page==='account-summary'
  return <>
    <header className="appbar"><div className="wrap nav-inner">
      <button className="brand" onClick={()=>navigate('today')}><img src="./mark.svg" alt=""/>FinDay</button>
      <nav className="nav-links" aria-label="주 메뉴">
        {pages.map(([id,label,Icon])=><button key={id} aria-current={id===page || (id==='accounts' && accountPage)?'page':undefined} onClick={()=>navigate(id)}><Icon size={21}/>{label}</button>)}
      </nav>
      <div className="top-tools">
        <button className="book-switch" onClick={()=>show('books')}>{demo?'예시 장부':'내 장부'}<ChevronDown size={15}/></button>
        <button className="icon-btn" onClick={toggle} aria-label={privacy?'금액 보기':'금액 가리기'}>{privacy?<EyeOff size={20}/>:<Eye size={20}/>}</button>
        <button aria-label="설정" className="icon-btn" onClick={()=>show('settings')}><Settings2 size={21}/></button>
      </div>
    </div></header>
    {!modal && <CalculatorWidget/>}
    <main className="wrap app-main">
      {!online && <div className="system-msg">오프라인입니다. 기록은 이 기기에 저장되며 자동 시세는 마지막 조회값입니다.</div>}
      {failure && <div className="system-msg">{failure}</div>}
      {page==='today' && <Today book={book} now={now} open={invest} editQuotes={editQuotes} addAccount={addAccount} goAccounts={()=>navigate('accounts')} goAnalytics={()=>navigate('analytics')} demo={demo}/>}
      {accountPage && <AccountsPage book={book} open={account} invest={id=>invest({mode:'detail',id})} summary={page==='account-summary'}/>}
      {page==='notes' && <NotesPage book={book} open={invest}/>}
      {page==='analytics' && <Analytics book={book} now={now} slot={slot} open={invest}/>}
      {demo && <div className="demo-note"><CircleHelp size={16}/>예시 장부의 기록은 내 장부와 분리됩니다.<button onClick={()=>choose('personal')}>내 장부 열기</button></div>}
    </main>
    {modal==='books' && <Modal title="장부 선택" close={close}><div className="stack">
      {(['personal','demo'] as const).map(s=><button key={s} className={'book-choice '+(slot===s?'selected':'')} onClick={()=>choose(s)}>
        {s==='personal'?<Wallet/>:<BookOpen/>}<span><strong>{s==='personal'?'내 장부':'예시 장부'}</strong><small>{s==='personal'?'내 계좌와 실제 투자 기록을 관리해요.':'가상의 종목과 시세로 기능을 체험해요.'}</small></span>{s===slot && <Check/>}
      </button>)}
      <p className="muted small-text">두 장부는 이 브라우저에 따로 저장됩니다. 기기를 바꾸기 전에 설정에서 백업해 주세요.</p>
    </div></Modal>}
    {modal==='settings' && <Settings book={book} entries={portfolio.data} demo={demo} close={close} restore={restore}>
      <div className="split"><strong>{demo?'예시 장부':'내 장부'}</strong><button className="btn small" onClick={()=>show('books')}>장부 전환</button></div>
      <div className="split"><label><input type="checkbox" checked={privacy} onChange={toggle}/> 금액 가리기</label>
        <span className="badge">{offlineReady?'오프라인 사용 가능':online?'온라인':'오프라인'}</span></div>
      {install && <button className="btn" onClick={()=>{void install.prompt();promptInstall=null;setInstall(null)}}><Download size={17}/> 앱 설치</button>}
      <FeedSettings url={url} change={next=>{set('feed:'+slot,next);changeUrl(next)}}/>
    </Settings>}
    {modal==='quotes' && <Quotes book={book} close={close} commit={commit} feed={feed} settings={()=>show('settings')}/>}
    {modal && typeof modal==='object' && ('account' in modal ?
      <AccountOverlay book={book} route={modal.account} close={close} commit={commit}/>:
      <InvestmentOverlay book={book} route={modal.invest} close={close} open={invest} addAccount={addAccount} commit={commit} editQuotes={editQuotes}
        lastAccountId={lastInvestmentAccount} rememberAccount={rememberInvestmentAccount}/>)}
    {toast && !modal && <div role="status" className="toast">{toast}</div>}
  </>
}
type InstallEvent = Event & {prompt:()=>Promise<void>}
let promptInstall:InstallEvent|null=null
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();promptInstall=e as InstallEvent;window.dispatchEvent(new Event('installready'))})
if(import.meta.env.PROD && 'serviceWorker' in navigator){
  navigator.serviceWorker.register('./sw.js').catch(err=>console.error('오프라인 설치 실패',err))
}
createRoot(document.getElementById('root')!).render(<App/>)
