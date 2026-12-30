import test from 'node:test'
import assert from 'node:assert/strict'
import { isMycorsUrl, requestMycors, searchInstruments, searchMycors, mycorsUrl } from '../src/mycors.ts'
import { readFeed } from '../src/feed.ts'

const signal = new AbortController().signal
const now = Date.parse('2026-12-29T06:30:00Z')
const samsung = { id: 1014, code: '005930', ko_name: '삼성전자', market: 'kospi', currency: 'KRW', type: 'stock' }
const apple = { id: 3549, code: 'AAPL', ko_name: '애플', market: 'nasdaq', currency: 'USD', type: 'stock' }
const kr = { stock_id: 1014, code: '005930', dt: now, close: 74000, prev_close: 75000, trading_session: 'regular' }
const us = { stock_id: 3549, code: 'AAPL', dt: now, close: 120.556, extended_price: 121.5, trading_session: 'pre' }
const api = mycorsUrl + 'alpha-square/'
const search = api + 'data/v2/stock/stocks'
const details = api + 'data/v2/stock/details'
const prices = api + 'data/v3/prices/current-candle'
const keys = new Set(['005930', 'USD:AAPL'])

test('기존 연결 주소와 Alpha Square 콘솔 주소를 모두 인식한다', () => {
  for (const url of [mycorsUrl, api, api.slice(0,-1)]) assert.ok(isMycorsUrl(url))
  for (const url of ['', mycorsUrl + 'kis', 'https://prices.example.com/']) assert.ok(!isMycorsUrl(url))
})

test('투자 등록은 검색 요청 한 번으로 ID와 이름·코드·거래 통화를 확인한다', async () => {
  const results = await searchInstruments(' 애플 & AAPL ', signal, async input => {
    const url = new URL(String(input))
    assert.equal(url.origin + url.pathname, search)
    assert.deepEqual([...url.searchParams], [['keyword','애플 & AAPL'],['types','stock']])
    return Response.json({data:[
      apple, apple, { ...samsung, id:17907, code:'447660', ko_name:'PLUS 애플채권혼합' },
      { ...apple, id:0, code:'ZERO' }, { ...apple, code:'OLD', is_alive:false },
      { ...apple, code:'BAD', is_disabled:true }, { ...apple, code:'BTC', type:'crypto' },
      { ...apple, code:'OTHER', market:'unknown' }, { ...apple, code:'CURRENCY', currency:'JPY' }, null,
    ]})
  })
  assert.deepEqual(results.map(({id,name,code,currency})=>[id,name,code,currency]), [
    [3549,'애플','AAPL','USD'], [17907,'PLUS 애플채권혼합','447660','KRW'],
  ])
})

test('검색 결과의 ID로 바로 시세를 요청하고 순서에 관계없이 종목에 매칭한다', async () => {
  const calls: string[] = []
  const fetcher: typeof fetch = async input => {
    const url = new URL(String(input))
    const path = url.origin + url.pathname
    calls.push(path)
    if (path === search) return Response.json({data:[samsung,apple]})
    assert.equal(path,prices)
    assert.deepEqual(url.searchParams.getAll('stock-id'),['1014','3549'])
    assert.equal(url.searchParams.get('kr-stock-exchange'),'UNIFIED')
    return Response.json({3549:us,1014:kr})
  }
  const hits = await searchMycors('테스트', signal, fetcher)
  assert.deepEqual(calls,[search,prices])
  assert.deepEqual(hits.map(hit=>[hit.name,hit.quote?.price]), [['삼성전자',74000],['애플',12056]])
  assert.equal(hits[0].change,74000/75000-1)
})

test('기존 장부 코드만 개별 조회하고 ID를 재사용하되 시세는 매번 갱신한다', async () => {
  const requested = new Set([...keys, 'JPY:7203', 'name:비공개', 'USD:name:별명', 'USD:005930'])
  const codes: string[] = []
  let batches = 0
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.referrerPolicy, 'no-referrer')
    assert.equal(init?.signal, signal)
    if (url.origin + url.pathname === details) {
      const code = url.searchParams.get('code')!
      assert.deepEqual([...url.searchParams], [['code',code]])
      codes.push(code)
      return Response.json({[code]:code === '005930' ? samsung : apple})
    }
    assert.equal(url.origin + url.pathname,prices)
    assert.deepEqual(url.searchParams.getAll('stock-id'),['1014','3549'])
    batches++
    return Response.json({3549:us,1014:kr,1456:{...kr,code:'000660',stock_id:1456}})
  }
  const payload = await requestMycors(requested, signal, fetcher)
  assert.deepEqual(readFeed(payload, requested, new Map(), now).quotes, [
    { key: '005930', price: 74000, at: now, source: 'auto' },
    { key: 'USD:AAPL', price: 12056, at: now, source: 'delayed' },
  ])
  await requestMycors(requested, signal, fetcher)
  assert.deepEqual(codes,['005930','AAPL'])
  assert.equal(batches,2)
})

test('잘못된 종목 정보·ID·코드·가격·시각과 기존보다 오래된 시세를 반영하지 않는다', async () => {
  const codes = new Set(['005930'])
  const load = (stock: unknown, candle: unknown) => requestMycors(codes, signal, async input =>
    Response.json(String(input).startsWith(details) ? {'005930':stock} : {1014:candle}))
  for (const stock of [null, apple, {...samsung, market:'nasdaq'}, {...samsung,id:'1014'}]) {
    assert.equal((await load(stock,kr)).quotes.length,0)
  }
  for (const candle of [null, {...kr, stock_id:1456}, {...kr,code:'000660'}, {...kr,close:0}, {...kr, dt:now+60000}]) {
    assert.equal(readFeed(await load(samsung,candle),codes,new Map(),now).verified.size,0)
  }
  const saved = new Map([['005930', { key:'005930', price:76000, at:now+1, source:'manual' as const }]])
  assert.equal(readFeed(await load(samsung,kr),codes,saved,now+1).quotes.length,0)
})

test('100개씩 시세를 요청하고 일부 종목 정보 및 시세 요청 실패 시 성공한 결과를 보존한다', async () => {
  const codes = new Set(Array.from({length:102}, (_,i)=>String(i+1).padStart(6,'0')))
  const sizes: number[] = []
  const payload = await requestMycors(codes, signal, async input => {
    const url = new URL(String(input))
    const code = url.searchParams.get('code')
    if (code === '000001') return new Response(null,{status:503})
    if (code) return Response.json({[code]:{...samsung,code,id:Number(code)}})
    const ids = url.searchParams.getAll('stock-id')
    sizes.push(ids.length)
    if (sizes.length === 1) return new Response(null, {status:503})
    return Response.json({102:{...kr,code:'000102',stock_id:102}})
  })
  assert.deepEqual(sizes,[100,1])
  assert.equal(payload.failed,2)
  assert.equal(readFeed(payload,codes,new Map(),now).quotes[0].key,'000102')
})

test('검색 결과 없음과 지원 중단된 경로의 404를 구분하고 중단 요청을 전파한다', async () => {
  assert.deepEqual(await searchMycors('없음', signal, async()=>Response.json({data:[]})),[])
  assert.deepEqual((await requestMycors(keys,signal,async()=>Response.json({}))).quotes,[])
  await assert.rejects(searchMycors('애플',signal,async()=>new Response(null,{status:404})),/404/)
  await assert.rejects(searchMycors('AAPL',signal,async()=>Response.json({data:null})),/응답/)
  await assert.rejects(requestMycors(keys,AbortSignal.abort()),{name:'AbortError'})
})
