import type { Entry, Action, Plan, Stage } from './types.ts'
import { keyFor } from './ledger.ts'

export function demoEntries(now=Date.now()) {
  const entries:Entry[] = []
  function add(id:string, days:number, action:Action) {
    const at = now-days*86400000
    entries.push({ ...action, id, at, recordedAt:at })
  }
  const quote = (days:number, prices:Record<string,number>) => add('q'+days,days,{type:'quotes',
    quotes:Object.entries(prices).map(([name,price])=>({key:keyFor('',name), price, source:'demo', at:now-days*86400000}))})
  function plan(idea:string, stop:number, goal:number, stages:Stage[]=[]):Plan {
    return {idea,stop,goal,review:'',stages}
  }
  function buy(name:string,day:number,qty:number,price:number,plan:Plan) {
    add(name,day,{type:'open',mode:'buy',name,code:'',qty,price,plan,fee:0,accountId:'broker'})
  }
  add('broker',180,{type:'account',kind:'broker',name:'주식 계좌',cash:19800000})
  add('daily',180,{type:'account',kind:'cash',name:'생활비',cash:3050000})
  add('reserve',180,{type:'account',kind:'cash',name:'비상금',cash:8000000})
  buy('해온식품',171,100,23000,plan('신제품 매출이 늘고 원가 부담이 줄어드는지 확인한다.',21000,28500))
  buy('온결 200',165,100,40000,plan('시장 대표 지수에 분산 투자하고 분기마다 비중을 점검한다.',36000,48000))
  quote(164,{'온결 200':40500,'해온식품':24600})
  add('sell1',138,{type:'sell',positionId:'해온식품',qty:100,price:28500,fee:0,reason:'목표가에 도달해 전량 매도했다.'})
  add('in1',125,{type:'deposit',accountId:'reserve',amount:1200000,reason:'월급에서 저축'})
  buy('나루금융',117,100,30000,plan('자사주 소각과 배당 확대가 예정대로 진행되는지 확인한다.',27000,36000,[{id:'s1',side:'sell',price:36000,qty:50,done:false}]))
  quote(117,{'온결 200':42500,'나루금융':31500})
  buy('솔빛전자',102,50,51000,plan('신제품 출시 후 두 분기 동안 영업이익률이 개선될 것으로 기대한다.',45000,62000))
  quote(102,{'솔빛전자':50500})
  add('more',93,{type:'buy',positionId:'솔빛전자',qty:50,price:49000,fee:0,reason:'신제품 사전 주문이 늘어 계획한 물량을 추가 매수했다.'})
  add('in2',80,{type:'deposit',accountId:'reserve',amount:1500000,reason:'적금 만기'})
  buy('한결에너지',75,60,25000,plan('해외 신규 수주와 하반기 납품 실적을 확인한다.',22000,32000))
  quote(75,{'온결 200':41200,'나루금융':32000,'솔빛전자':51000,'한결에너지':25100})
  buy('모아테크',68,50,62000,plan('구독형 서비스의 재계약률과 영업이익 개선을 기대한다.',56000,78000))
  quote(68,{'모아테크':62200})
  add('adj',41,{type:'adjust',accountId:'daily',amount:2920000,reason:'통장 잔액 대조'})
  quote(35,{'온결 200':43300,'나루금융':34000,'솔빛전자':48000,'한결에너지':27600,'모아테크':60300})
  add('in3',17,{type:'deposit',accountId:'broker',amount:2000000,reason:'투자 예산 추가'})
  add('watch',8,{type:'open',mode:'watch',name:'바른제약',code:'',price:0,fee:0,qty:0,accountId:'broker',plan:plan('신규 시설 가동 후 생산 단가가 낮아지는지 확인한다.',33000,45000,[{id:'b1',side:'buy',qty:40,price:37000,done:false}])})
  quote(0,{'솔빛전자':45000,'나루금융':36500,'온결 200':43200,'한결에너지':28700,'모아테크':60600,'바른제약':36800})
  return entries
}
