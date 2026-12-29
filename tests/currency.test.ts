import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keyFor, latestNumbers, replay, threshold } from '../src/ledger.ts'
import { convertMoney, currencyNames, inputAmount, parseAmount, toKrw, validRate, valuation } from '../src/money.ts'
import { monthlyAssets, performance } from '../src/metrics.ts'
import { readFeed, trackedCodes } from '../src/feed.ts'
import type { Currency, Entry } from '../src/types.ts'

const time={at:100,recordedAt:100}
const old={...time,id:'bank',type:'account',kind:'cash',name:'기존',cash:310000} as const
const usd={...time,id:'us',type:'account',kind:'broker',name:'달러',currency:'USD',cash:100025,rate:1400,accountNumber:'001-02-345'} as const
const stock={...time,id:'stock',type:'open',mode:'buy',accountId:'us',name:'해외 종목',code:'ABC',price:12055,qty:2,fee:25,
  plan:{stop:9000,goal:13025,idea:'투자 아이디어',review:'',stages:[]}} as const
const quotes={...time,id:'quotes',type:'quotes',quotes:[{key:'USD:ABC',price:13025,at:100,source:'manual'}]}
const broker={...old,kind:'broker',cash:1000000}
const cross={...stock,accountId:broker.id,currency:'USD',rate:1400,settlement:337890}
const fx={...time,id:'fx',type:'rate',currency:'USD',rate:1500}
const sale={...time,id:'sell',type:'sell',positionId:stock.id,qty:1,price:13025,fee:25,settlement:194900,reason:'목표 도달'}

test('원화 계좌의 달러 매수는 수수료 포함 결제액으로 차감하며 환율 변경 후에도 이전 예수금은 고정된다',()=>{
  const entries=[broker,cross,quotes]
  const book=replay(entries)
  const p=book.positions[0]
  assert.equal(convertMoney(p.cost,p.currency,'KRW',book.rates),337890)
  assert.equal(p.cost,24135)
  assert.equal(p.avg,12067.5)
  assert.equal(threshold(p,book.quotes.get(p.key),100),'goal')
  assert.deepEqual(valuation(book),{cash:662110,value:364700,basis:337890,gain:26810,missing:0,total:1026810})
  const changed=replay([...entries,fx])
  assert.equal(changed.accounts[0].cash,662110)
  assert.equal(valuation(changed).value,390750)
  assert.equal(monthlyAssets(changed)[0].settlementDifference,24135)
  const partial=replay([...entries,fx,sale])
  assert.equal(partial.accounts[0].cash,857010)
  assert.equal(partial.positions[0].realized,932)
  assert.equal(partial.positions[0].cost,12067)
  const [row]=monthlyAssets(partial)
  assert.equal(row.total,valuation(partial).total)
  assert.equal(row.realized,13980)
  assert.equal(row.settlementDifference,24035)
  assert.equal(row.rounding,0)
  const closed=replay([...entries,fx,sale,{...sale,id:'final',settlement:195000}])
  assert.equal(closed.positions[0].status,'closed')
  assert.equal(closed.accounts[0].cash,1052010)
  assert.equal(performance(closed).realized,27975)
  assert.equal(monthlyAssets(closed)[0].total,1052010)
})

test('기존 보유분과 매수 계획은 결제 없이 등록하고 동일 계좌·코드의 다른 통화 시세를 구분한다',()=>{
  const watch={...cross,mode:'watch',price:0,qty:0,fee:0,settlement:undefined}
  const local={...stock,mode:'existing',id:'local',accountId:broker.id,code:'123456',fee:0}
  const held={...cross,mode:'existing',id:'held',code:'123456',fee:0,rate:undefined,settlement:undefined}
  const entries=[broker,watch,local,held]
  const book=replay(entries)
  assert.equal(book.accounts[0].cash,broker.cash)
  assert.deepEqual(trackedCodes(book),new Set(['USD:ABC','123456','USD:123456']))
  const first={...sale,type:'buy',id:'first',price:12055,settlement:169120}
  const added=replay([...entries,first,fx,{...first,id:'more',settlement:181200}])
  assert.equal(added.positions[0].avg,12080)
  assert.equal(added.positions[0].qty,2)
  assert.equal(added.accounts[0].cash,649680)
  assert.equal(monthlyAssets(added)[0].total,valuation(added).total)
})

test('계좌 통화 정정 시 별도 거래 통화의 가격과 계획은 유지하며 결제 숫자만 계좌 단위로 바꾼다',()=>{
  const edit={...time,type:'editAccount',id:'edit',name:'정정',accountNumber:'',accountId:broker.id,unitChange:{from:'KRW',to:'EUR',rate:1550}}
  const entries=[broker,cross,quotes,sale,edit]
  const book=replay(entries)
  assert.equal(book.accounts[0].cash,85701000)
  assert.equal(book.positions[0].currency,'USD')
  assert.equal(book.positions[0].realized,932)
  assert.equal(book.positions[0].plan.goal,13025)
  assert.equal(book.quotes.get('USD:ABC')?.price,13025)
  assert.equal(monthlyAssets(book)[0].total,valuation(book).total)
  assert.equal(cross.settlement,337890)
  const same={...edit,unitChange:{from:'KRW',to:'USD'}}
  const match=replay([broker,cross,same,{...sale,settlement:undefined}])
  assert.equal(match.accounts[0].cash,66211000+13000)
})

test('외화 간 결제는 중간 원화 반올림 없이 계좌의 최소 단위로 한 번 반올림한다',()=>{
  const foreign={...usd,rate:1400}
  const yen={...stock,currency:'JPY',rate:9.3,fee:0,price:12000,settlement:15943}
  const book=replay([foreign,yen])
  assert.equal(convertMoney(24000,'JPY','USD',book.rates),15943)
  assert.equal(convertMoney(8,'JPY','USD',book.rates),5)
  assert.equal(convertMoney(-7,'KRW','USD',book.rates),-1)
  assert.equal(book.accounts[0].cash,84082)
  assert.equal(monthlyAssets(book)[0].total,valuation(book).total)
})

test('다른 통화로 매매 시 환율·결제액 누락, 잘못된 금액, 잔액 부족을 거부한다',()=>{
  for(const settlement of [undefined,0,-1,1.5,broker.cash+1,'100']) {
    assert.throws(()=>replay([broker,{...cross,settlement}]))
  }
  assert.throws(()=>replay([broker,{...cross,rate:undefined}]))
  assert.throws(()=>replay([broker,{...cross,mode:'existing',fee:0}]))
  assert.throws(()=>replay([broker,cross,{...sale,settlement:undefined}]))
  assert.throws(()=>replay([usd,{...stock,settlement:123}]))
})

test('기존 계좌는 KRW로 읽고 이름과 계좌번호를 바꿔도 금액 이력은 그대로다',()=>{
  const edit:Entry={...time,id:'rename',type:'editAccount',accountId:'bank',name:'새 이름',accountNumber:'000-0123-23'}
  const before=replay([old])
  const after=replay([old,edit])
  assert.equal(before.accounts[0].currency,'KRW')
  assert.equal(before.accounts[0].accountNumber,'')
  assert.equal(after.accounts[0].name,'새 이름')
  assert.equal(after.accounts[0].accountNumber,'000-0123-23')
  assert.deepEqual(before.movements,after.movements)
  assert.throws(()=>replay([old,{...edit,name:'  '}]))
  assert.throws(()=>replay([old,{...edit,accountId:'invalid'}]))
  assert.throws(()=>replay([old,{...edit,accountNumber:'--'}]))
  assert.throws(()=>replay([old,{...edit,currency:'USD'}]))
})

test('계좌번호 교체·삭제 후 저장되는 장부에는 이전 번호가 남지 않는다',()=>{
  const update:Entry={...time,id:'edit',type:'editAccount',accountId:'us',name:'미국 주식',accountNumber:'1234 5678'}
  const remove:Entry={...update,id:'remove',accountNumber:''}
  const list=latestNumbers([usd,update,remove])
  assert.ok(!JSON.stringify(list).includes('001-02-345'))
  assert.ok(!JSON.stringify(list).includes('1234 5678'))
  assert.equal(replay(list).accounts[0].accountNumber,'')
  assert.equal(usd.accountNumber,'001-02-345')
})

test('외화는 소수점 두 자리까지 정확히 입력하며 KRW·JPY의 소수 금액은 거부한다',()=>{
  assert.equal(parseAmount('19.99','USD'),1999)
  assert.equal(parseAmount('0.29','USD'),29)
  assert.equal(parseAmount('.01','USD'),1)
  for(const c of Object.keys(currencyNames) as Currency[]) {
    assert.equal(parseAmount(inputAmount(999999,c),c),999999)
    assert.ok(Number.isNaN(parseAmount('1.001',c)))
    assert.ok(Number.isNaN(parseAmount('1e2',c)))
  }
  for(const c of ['KRW','JPY'] as const) assert.ok(Number.isNaN(parseAmount('1.1',c)))
  assert.equal(validRate(9.123456),true)
  assert.equal(validRate(9.1234567),false)
  assert.throws(()=>replay([{...usd,rate:0}]))
  assert.throws(()=>replay([{...usd,rate:undefined}]))
  assert.throws(()=>replay([{...usd,currency:'unknown'}]))
})

test('외화 매수, 수수료, 시세와 익절 판정은 현지 통화로 유지되고 환율은 원화 합계에만 적용된다',()=>{
  const items=[old,usd,stock,quotes]
  const book=replay(items)
  assert.equal(book.accounts[1].cash,75890)
  assert.equal(book.positions[0].avg,12067.5)
  assert.equal(threshold(book.positions[0],book.quotes.get('USD:ABC'),100),'goal')
  assert.deepEqual(valuation(book),{cash:1372460,value:364700,gain:26810,basis:337890,total:1737160,missing:0})
  const updated=replay([...items,{...time,id:'fx',type:'rate',currency:'USD',rate:1350}])
  assert.deepEqual(updated.positions,book.positions)
  assert.equal(valuation(updated).total,310000+101940*13.5)
  assert.equal(toKrw(1,'USD',updated.rates),14)
  assert.equal(toKrw(-1,'USD',updated.rates),-14)
  assert.throws(()=>replay([...items,{...time,id:'fx',type:'rate',currency:'JPY',rate:10}]))
})

test('환전 이체는 실제 입금액을 사용하며 같은 통화일 때는 금액을 바꿀 수 없다',()=>{
  const transfer={...time,id:'x',type:'transfer',accountId:'bank',to:'us',amount:140000,received:9988,reason:'환전'}
  const book=replay([old,usd,transfer])
  assert.deepEqual(book.accounts.map(a=>a.cash),[170000,110013])
  assert.throws(()=>replay([old,usd,{...transfer,received:undefined}]))
  assert.throws(()=>replay([old,usd,{...transfer,received:0}]))
  assert.throws(()=>replay([old,{...old,id:'us'},transfer]))
})

test('같은 코드의 원화·달러 시세는 독립적이며 가격 피드는 통화에 맞는 소수 단위로 변환한다',()=>{
  const local={...old,kind:'broker'}
  const book=replay([local,usd,{...stock,accountId:'bank',code:'123456'},{...stock,id:'foreign',code:'123456'}])
  const keys=trackedCodes(book)
  assert.deepEqual(keys,new Set(['123456',keyFor('123456','','USD')]))
  const row={at:100,code:'123456',price:50000}
  const result=readFeed({quotes:[row,{...row,currency:'USD',price:12.29}]},keys,book.quotes,100)
  assert.deepEqual(result.quotes.map(q=>[q.key,q.price]),[['123456',50000],['USD:123456',1229]])
  assert.equal(readFeed({quotes:[{...row,currency:'USD',price:12.291}]},keys,book.quotes,100).quotes.length,0)
})
