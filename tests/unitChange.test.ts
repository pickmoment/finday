import { test } from 'node:test'
import assert from 'node:assert/strict'
import { latestNumbers, replay, threshold } from '../src/ledger.ts'
import { monthlyAssets, performance } from '../src/metrics.ts'
import { valuation } from '../src/money.ts'
import type { Action, Currency, Entry } from '../src/types.ts'

function event(id:string, action:Action):Entry {
  return {id,at:100,recordedAt:100,...action}
}
const a=event('a',{type:'account',name:'원화',cash:1000,kind:'broker',accountNumber:'0012-3456'})
const b=event('b',{type:'account',name:'생활비',cash:300,kind:'cash'})
function change(id:string, from:Currency, to:Currency, rate?:number) {
  return event(id,{type:'editAccount',accountId:'a',name:'바꾼 계좌',accountNumber:'0012-3456',
    unitChange:{from,to,...(rate===undefined?{}:{rate})}})
}
const usd=change('usd','KRW','USD',1400)
const back=change('back','USD','KRW')
const plan={idea:'장기 보유',stop:80,goal:135,review:'',stages:[{id:'one',side:'buy' as const,price:95,qty:2,done:false}]}
const open=event('pos',{type:'open',accountId:'a',mode:'buy',name:'주식',code:'123456',qty:2,price:100,fee:2,plan})
const manual=event('manual',{type:'quotes',quotes:[{key:'123456',price:140,source:'manual',at:100}]})

test('통화 수정은 1,000원을 1,000달러로 표기하고 수정 이력과 원본 기록을 보존한다',()=>{
  const original=[a,usd]
  const book=replay(latestNumbers(original))
  assert.equal(book.accounts[0].cash,100000)
  assert.equal(book.accounts[0].accountNumber,'0012-3456')
  assert.equal(book.accounts[0].name,'바꾼 계좌')
  assert.equal(valuation(book).total,1400000)
  assert.equal(book.movements[1].reason,'KRW → USD')
  assert.equal(book.movements[1].before,book.movements[1].after)
  assert.equal(replay([...original,back]).accounts[0].cash,1000)
  assert.deepEqual(replay(JSON.parse(JSON.stringify(original))),replay(original))
  assert.equal(a.type==='account' && a.cash,1000)
})

test('변경 전후 입출금·조정·정정을 원래 단위로 받아 일관되게 다시 계산한다',()=>{
  const log=[a,event('adj',{type:'adjust',accountId:'a',amount:1200,reason:'잔액 대조'}),usd,
    event('depo',{type:'deposit',accountId:'a',amount:1500,reason:''}),
    event('rev',{type:'reverse',accountId:'a',amount:0,ref:'adj',reason:'정정'}),
    change('eur','USD','EUR',1550)]
  const book=replay(log)
  assert.equal(book.accounts[0].cash,101500)
  assert.equal(monthlyAssets(book)[0].adjustment,0)
  assert.equal(valuation(book).total,1015*1550)
  assert.equal(replay([...log,change('return','EUR','KRW')]).accounts[0].cash,1015)
})

test('이체 양쪽의 기록은 분리되며 서로 다른 통화가 같아져도 기존 숫자는 유지된다',()=>{
  const log=[a,b,event('out',{type:'transfer',accountId:'a',to:'b',amount:100,reason:''}),
    event('in',{type:'transfer',accountId:'b',to:'a',amount:20,reason:''}),usd]
  assert.deepEqual(replay(log).accounts.map(a=>a.cash),[92000,380])
  const same=replay([...log,event('fx',{type:'transfer',accountId:'a',to:'b',amount:1000,received:14000,reason:''}),back])
  assert.deepEqual(same.accounts.map(a=>a.cash),[910,14380])
  assert.equal(monthlyAssets(same)[0].total,15290)
  assert.equal(performance(same).realized,0)
})

test('기존 체결, 손절·익절, 분할 계획, 판단 시세, 월별 분석은 새 단위를 사용한다',()=>{
  const book=replay([a,open,manual,{...event('hold',{type:'hold',positionId:'pos',reason:'확인'}),observed:140},
    event('more',{type:'buy',positionId:'pos',qty:2,price:95,fee:0,stageId:'one',reason:'계획대로 추가'}),
    event('sale',{type:'sell',positionId:'pos',qty:1,price:140,fee:1,reason:'일부 매도'}),usd])
  const p=book.positions[0]
  assert.deepEqual([p.qty,p.avg,p.realized,p.plan.stop,p.plan.goal,p.plan.stages[0].price],[3,9800,4100,8000,13500,9500])
  assert.equal(p.events[1].observed,14000)
  assert.equal(threshold(p,book.quotes.get(p.key),100),'goal')
  assert.equal(monthlyAssets(book)[0].total,valuation(book).total)
  assert.equal(performance(book).total,(747+420)*1400)
  assert.equal(plan.stop,80)
})

test('원 단위로 정산한 과거 부분 매도 원가를 변경 후에도 유지한다',()=>{
  const buy=event('pos',{type:'open',accountId:'a',mode:'buy',name:'주식',code:'123456',qty:3,price:100,fee:1,plan})
  const sell=event('sale',{type:'sell',positionId:'pos',qty:1,price:125,fee:0,reason:'매도'})
  const original=replay([a,buy,sell])
  const changed=replay([a,buy,sell,usd])
  assert.equal(original.positions[0].realized,25)
  assert.equal(changed.positions[0].realized,2500)
  assert.equal(changed.positions[0].cost,20100)
  assert.equal(monthlyAssets(changed)[0].realized,35000)
})

test('공유 시세와 자동 시세를 다른 계좌에 덮어쓰지 않는다',()=>{
  const other=event('c',{type:'account',name:'원화2',kind:'broker',cash:500})
  const second=event('p2',{type:'open',accountId:'c',name:'주식',code:'123456',mode:'existing',price:80,fee:0,qty:2,plan})
  const log=[a,open,other,second,manual,usd]
  const book=replay([...log,event('new',{type:'quotes',quotes:[{key:'USD:123456',price:12345,source:'manual',at:100}]})])
  assert.equal(book.quotes.get('USD:123456')?.price,12345)
  assert.equal(book.quotes.get('123456')?.price,140)
  const auto=event('auto',{type:'quotes',quotes:[{key:'123456',price:142,source:'auto',at:100}]})
  assert.equal(replay([a,open,auto,usd]).quotes.size,0)
  assert.equal(replay([a,open,auto,usd,back]).quotes.get('123456')?.price,142)
})

test('환율 누락, 잘못된 이전 통화, 소수 금액의 정수 통화 변경과 범위 초과는 거부한다',()=>{
  assert.throws(()=>replay([a,change('bad','KRW','USD')]),/환율/)
  assert.throws(()=>replay([a,back]),/통화/)
  const fractional=[a,usd,event('cent',{type:'deposit',accountId:'a',amount:1,reason:''})]
  assert.throws(()=>replay([...fractional,back]),/소수/)
  assert.throws(()=>replay([...fractional,event('out',{type:'withdraw',accountId:'a',amount:1,reason:''}),back]),/소수/)
  assert.equal(replay(fractional).accounts[0].cash,100001)
  assert.throws(()=>replay([{...a,cash:Number.MAX_SAFE_INTEGER},usd]),/범위/)
})
