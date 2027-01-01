import type { Account, Book, Currency } from './types.ts'
import { shareAmount } from './quantity.ts'

export const currencyNames: Record<Currency,string> = {
  KRW:'대한민국 원', USD:'미국 달러', JPY:'일본 엔', EUR:'유로', CNY:'중국 위안', HKD:'홍콩 달러',
  GBP:'영국 파운드', CAD:'캐나다 달러', AUD:'호주 달러', SGD:'싱가포르 달러', CHF:'스위스 프랑', TWD:'대만 달러',
}
export const unit = (c:Currency) => c==='KRW'?'원':c
export const scale = (c:Currency) => c==='KRW'||c==='JPY'?1:100
export const isCurrency = (s:unknown):s is Currency => typeof s==='string' && Object.hasOwn(currencyNames,s)

// Preserve the entered number. Changing the storage scale is independent of FX.
export function relabelAmount(n:number,from:Currency,to:Currency) {
  if(scale(from)===scale(to)) return n
  if(scale(to)===1 && n%100!==0) throw Error(to+'는 소수 금액을 지원하지 않아요. 잔액이나 기존 기록에 소수 금액이 있어 숫자를 그대로 유지할 수 없어요.')
  const value=scale(to)===1 ? n/100 : n*100
  if(!Number.isSafeInteger(value)) throw Error('변경할 금액이 저장 가능한 범위를 넘어요.')
  return value
}

// Parse the string itself so that a fractional cent is never rounded into a valid amount.
export function parseAmount(text:string,c:Currency):number {
  const value=text.trim()
  if (!value) return 0
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(value)) return NaN
  const [whole,fraction='']=value.split('.')
  const digits=scale(c)===1?0:2
  if (/[1-9]/.test(fraction.slice(digits))) return NaN
  const n=Number(whole + fraction.slice(0,digits).padEnd(digits,'0'))
  return Number.isSafeInteger(n)?n:NaN
}

export function inputAmount(minor:number,c:Currency):string {
  if (scale(c)===1) return String(minor)
  const digits=String(Math.abs(minor)).padStart(3,'0')
  return (minor<0?'-':'')+digits.slice(0,-2)+'.'+digits.slice(-2)
}

export function validRate(rate:unknown):rate is number {
  return typeof rate==='number' && rate>0 && Number.isSafeInteger(Math.round(rate*1e6)) && Math.round(rate*1e6)/1e6===rate
}

// Convert directly between minor units. Never round the intermediate KRW value.
export function convertMoney(minor:number,from:Currency,to:Currency,rates:Book['rates']):number {
  if(!Number.isSafeInteger(minor)) throw Error('환산할 금액을 확인해 주세요.')
  if(from===to) return minor
  const rateFor=(c:Currency)=>{
    const rate=c==='KRW'?1:rates.get(c)?.rate
    if(!validRate(rate)) throw Error(c+' 환율을 확인해 주세요.')
    return BigInt(Math.round(rate*1e6))
  }
  const divisor=BigInt(scale(from))*rateFor(to)
  const absolute=BigInt(Math.abs(minor))*rateFor(from)*BigInt(scale(to))
  const result=Number((absolute+divisor/2n)/divisor)
  if(!Number.isSafeInteger(result)) throw Error('환산 금액이 너무 큽니다.')
  return minor<0?-result:result
}

export function toKrw(minor:number,c:Currency,rates:Book['rates']):number {
  return convertMoney(minor,c,'KRW',rates)
}

// Round each currency balance and each position separately, directly into the display unit.
export function accountCash(account: Account, rates: Book['rates'], unit: Currency = 'KRW') {
  let total = 0
  for (const [currency, cash] of account.balances) {
    total += convertMoney(cash, currency, unit, rates)
    if (!Number.isSafeInteger(total)) throw Error('환산 금액이 너무 큽니다.')
  }
  return total
}

export function valuation(book:Book) {
  const cash=book.accounts.reduce((sum,a)=>sum+accountCash(a,book.rates),0)
  let value=0, basis=0, missing=0
  for (const p of book.positions) {
    if (p.status!=='open') continue
    const q=book.quotes.get(p.key)
    if(!q) { missing++;continue }
    value+=toKrw(shareAmount(q.price,p.qty),p.currency,book.rates)
    basis+=toKrw(p.cost,p.currency,book.rates)
  }
  return {cash,value,basis,missing,total:cash+value,gain:value-basis}
}
