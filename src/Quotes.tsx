import { useState, type FormEvent } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Book, Commit, Quote } from './types'
import { Modal, dateTime, won } from './ui'
import { parseAmount, scale, unit } from './money'

const sources={manual:'직접 입력',demo:'예시',auto:'자동 조회',delayed:'이전 시세'}
export function Quotes({book,commit,close,feed,settings}:{
  book:Book;commit:Commit;close:()=>void;settings:()=>void
  feed?:{status:string;refresh:()=>void;busy:boolean}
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
  return <Modal title="시세 일괄 입력" close={close}>
    <form className="stack" onSubmit={save}>
      <p className="small-text muted">가격을 적은 종목만 갱신해요. 통화와 종목이 같은 모든 계좌에 적용되며 15분이 지나면 참고용으로 표시해요.</p>
      {feed && <div className="callout stack"><span>{feed.status}</span><button className="btn small" type="button" onClick={feed.refresh} disabled={feed.busy || pending}><RefreshCw size={16}/>{feed.busy?'조회 중':'지금 시세 조회'}</button></div>}
      {unique.map(p=>{
        const q=book.quotes.get(p.key)
        return <label key={p.key} className="split quote-row">
          <span><strong>{p.name}</strong>{p.status==='watch' && <small> · 매수 계획</small>}
            <small className="muted">{q?sources[q.source]+' · '+won(q.price,p.currency):p.currency+' · 시세 미입력'}</small>
            {q && <small className="muted">{dateTime(q.at)}</small>}</span>
          <input type="number" inputMode={scale(p.currency)===1?'numeric':'decimal'} aria-label={p.name+' 현재가 ('+unit(p.currency)+')'} min={1/scale(p.currency)} step={1/scale(p.currency)} placeholder={'현재가 ('+unit(p.currency)+')'} value={inputs.get(p.key)??''} onChange={e=>update(new Map(inputs).set(p.key,e.target.value))}/>
        </label>
      })}
      <label className="field">시세 기준 시각 (비우면 현재 시각)
        <input type="datetime-local" value={asOf} onChange={e=>time(e.target.value)}/>
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary" disabled={!count || pending || feed?.busy}>{count?count+'개 종목 ':''}시세 적용</button>
      <button className="text-btn" type="button" onClick={settings}>자동 조회 설정</button>
    </form>
  </Modal>
}
