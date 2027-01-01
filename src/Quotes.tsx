import { useState, type FormEvent } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Book, Commit, Quote } from './types'
import { Modal, dateTime, won } from './ui'
import { parseAmount, scale, unit } from './money'
import { threshold } from './ledger'
import { StockSearch } from './StockSearch'

const sources={manual:'직접 입력',demo:'예시',auto:'자동 조회',delayed:'이전 시세'}
export function Quotes({book,commit,close,feed,settings}:{
  book:Book;commit:Commit;close:()=>void;settings:()=>void
  feed:{status:string;refresh:()=>void;busy:boolean;mycors:boolean}
}){
  const unique=Array.from(new Map(book.positions.filter(p=>p.status!=='closed' &&
    book.accounts.some(a=>a.id===p.accountId && !a.archived)).map(p=>[p.key,p])).values())
  const [inputs,update]=useState(new Map<string,string>())
  const [asOf,time]=useState('')
  const [error,report]=useState('')
  const [pending,loading]=useState(false)
  const count=[...inputs.values()].filter(Boolean).length
  async function save(e:FormEvent) {
    e.preventDefault()
    if (pending) return
    loading(true)
    try {
      const at=asOf?new Date(asOf).getTime():Date.now()
      const quotes:Quote[]=[]
      for (const [key,value] of inputs) {
        if (!value) continue
        const position=unique.find(p=>p.key===key)
        if(!position) throw Error('종목을 다시 확인해 주세요.')
        const price=parseAmount(value,position.currency)
        if (!Number.isSafeInteger(price)||price<1) throw Error(position.name+'의 가격과 통화 단위를 확인해 주세요.')
        if (at<(book.quotes.get(key)?.at??0)) throw Error('기존 시세보다 새로운 기준 시각을 선택해 주세요.')
        quotes.push({key,price,at,source:'manual'})
      }
      await commit({type:'quotes',quotes})
      close()
    } catch(e){report(e instanceof Error?e.message:'저장할 수 없어요.');loading(false)}
  }
  const canRefresh=unique.some(p=>p.code && (!feed.mycors || p.currency==='KRW' || p.currency==='USD'))
  return <Modal title="시세 조회" close={close}>
    <div className="stack">
    <StockSearch/>
    <div className="split"><h3>보유·관심 종목</h3><button className="text-btn" type="button" onClick={settings} disabled={pending || feed.busy}>자동 조회 설정</button></div>
    {canRefresh ? <div className="callout stack">
      <div><strong role="status">{feed.status}</strong>
        <p className="small-text">{feed.mycors?'국내·미국 종목 코드를 mycors에 보내 최신 정규장 가격을 장부에 반영해요.':'연결된 공개 JSON 파일의 가격을 장부에 반영해요.'}</p>
      </div>
      <button className="btn small" type="button" onClick={feed.refresh} disabled={feed.busy || pending}><RefreshCw size={16}/>{feed.busy?'조회 중':'지금 시세 조회'}</button>
    </div> : <p className="callout">{feed.mycors?'투자 기록에 국내 종목 코드(KRW)나 미국 티커(USD)를 등록하면 한 번에 갱신할 수 있어요.':'코드를 등록한 보유·관심 종목이 없어요.'}</p>}
    {unique.length>0 && <form className="stack" onSubmit={save}>
      <p className="small-text muted">조회 결과는 종목별 최근 시세에 바로 표시돼요. 가격을 직접 입력할 때는 값을 적은 종목만 갱신해요.</p>
      {unique.map(p=>{
        const q=book.quotes.get(p.key)
        return <div key={p.key} className="split quote-row">
          <div>
            <strong>{p.name}</strong>
            <small className="muted">{p.code && p.code+' · '}{p.currency}{p.status==='watch' && ' · 매수 계획'}</small>
            <div className="quote-row-price"><span className="muted">최근 시세</span><strong>{q?won(q.price,p.currency):'미입력'}</strong></div>
            {q && <small className="muted">{threshold(p,q)==='stale'?sources.delayed:sources[q.source]} · {dateTime(q.at)}</small>}
          </div>
          <input type="number" inputMode={scale(p.currency)===1?'numeric':'decimal'} aria-label={p.name+' 직접 입력 ('+unit(p.currency)+')'} min={1/scale(p.currency)} step={1/scale(p.currency)} placeholder={'직접 입력 ('+unit(p.currency)+')'} value={inputs.get(p.key)??''} onChange={e=>update(new Map(inputs).set(p.key,e.target.value))}/>
        </div>
      })}
      <label className="field">시세 기준 시각 (비우면 현재 시각)
        <input type="datetime-local" value={asOf} onChange={e=>time(e.target.value)}/>
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary" disabled={!count || pending || feed.busy}>{count?count+'개 종목 ':''}시세 적용</button>
    </form>}
    </div>
  </Modal>
}
