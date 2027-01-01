import { useEffect, useRef, useId, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { Currency } from './types'
import { scale } from './money'
import { quantityDigits } from './quantity'
import { CalculatorWidget } from './Calculator'

let privacy = false
export function setPrivacy(value: boolean) { privacy = value }
export function isPrivate() { return privacy }
export function maskedAccountNumber(number: string) {
  const digits = number.replace(/\D/g, '')
  return !privacy && digits.length > 4 ? '•••• ' + digits.slice(-4) : '••••'
}
const num = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 2})
export const fmt = (n: number) => privacy ? '••••' : num.format(n)
const shares = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: quantityDigits })
export const fmtQty = (n: number) => privacy ? '••••' : Number.isFinite(n) ? shares.format(n) : '—'
const decimal = new Intl.NumberFormat('ko-KR',{minimumFractionDigits:2,maximumFractionDigits:4})
export const moneyDigits = (n:number,c:Currency) => privacy ? '••••' : scale(c)===1 ? num.format(n) : decimal.format(n/scale(c))
export const won = (n: number,c:Currency='KRW') => moneyDigits(n,c)+(c==='KRW'?'원':' '+c)
export const signed = (n: number,c:Currency='KRW') => (n>0 && !privacy ? '+' : '') + won(n,c)
export const pct = (ratio: number) => !Number.isFinite(ratio) ? '—' : (ratio>0?'+':'')+(ratio*100).toFixed(2)+'%'
export const dateTime = (time: number) => new Date(time).toLocaleString('ko-KR', {year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
export const dateKey = (d: Date) => new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10)
export function Modal({title,close,children,wide=false,className}:{title:string;close:()=>void;children:ReactNode;wide?:boolean;className?:string}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(()=>{
    const dialog = ref.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  useEffect(()=>{ ref.current?.scrollTo(0,0) },[title])
  return <dialog className={['modal',wide && 'wide',className].filter(Boolean).join(' ')} ref={ref} aria-labelledby={id} onCancel={e=>{e.preventDefault(); e.stopPropagation(); close()}}>
    <div className="modal-top"><h2 id={id}>{title}</h2><button className="icon-btn" aria-label="닫기" type="button" onClick={close}><X size={21}/></button></div>
    <CalculatorWidget />
    <div className="modal-body">{children}</div>
  </dialog>
}
