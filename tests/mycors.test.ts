import test from 'node:test'
import assert from 'node:assert/strict'
import { requestMycors, searchInstruments, searchMycors, mycorsUrl } from '../src/mycors.ts'
import { readFeed } from '../src/feed.ts'

const signal = new AbortController().signal
const now = Date.parse('2026-12-29T06:30:00Z')
const samsung = { code: '005930', ko_name: '삼성전자', market: 'kospi', dt: now, close: 74000, prev_close: 75000, trading_session: 'regular' }
const apple = { code: 'AAPL', ko_name: '애플', market: 'nasdaq', dt: now, close: 120.556, extended_price: 121.5, trading_session: 'pre' }

test('투자 등록은 가격 요청 없이 검색 결과의 종목명·코드·거래 통화를 가져온다', async () => {
  const results = await searchInstruments('애플', signal, async input => {
    assert.equal(new URL(String(input)).pathname, '/alpha-square/search')
    return Response.json({data:[apple, {code:'447660',ko_name:'PLUS 애플채권혼합',market:'kospi'}]})
  })
  assert.deepEqual(results.map(({name,code,currency})=>[name,code,currency]), [
    ['애플','AAPL','USD'], ['PLUS 애플채권혼합','447660','KRW'],
  ])
})

test('mycors는 국내·미국 코드만 보내며 통화별 금액과 정규장 가격, 기준 시각을 유지한다', async () => {
  const keys = new Set(['005930', 'USD:AAPL', 'JPY:7203', 'name:비공개', 'USD:name:별명', 'USD:005930'])
  const payload = await requestMycors(keys, signal, async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin + url.pathname, mycorsUrl + 'alpha-square/quotes')
    assert.deepEqual([...url.searchParams], [['codes', '005930,AAPL']])
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.referrerPolicy, 'no-referrer')
    assert.equal(init?.signal, signal)
    return Response.json({ data: [apple, samsung, { ...samsung, code: '000660' }] })
  })
  assert.deepEqual(readFeed(payload, keys, new Map(), now).quotes, [
    { key: 'USD:AAPL', price: 12056, at: now, source: 'delayed' },
    { key: '005930', price: 74000, at: now, source: 'auto' },
  ])
})

test('mycors는 다른 시장, 잘못된 가격·시각, 중복과 과거 시세를 반영하지 않는다', async () => {
  const keys = new Set(['005930'])
  for (const data of [[samsung, samsung], [{...samsung, market:'nasdaq'}], [{...samsung, market:'unknown'}],
    [{...samsung, close:0}], [{...samsung, dt:now + 60000}], [null], []]) {
    const payload = await requestMycors(keys, signal, async () => Response.json({data}))
    assert.equal(readFeed(payload, keys, new Map(), now).verified.size, 0)
  }
  const valid = await requestMycors(keys, signal, async () => Response.json({data:[samsung]}))
  const saved = new Map([['005930', { key:'005930', price:76000, at:now+1, source:'manual' as const }]])
  assert.equal(readFeed(valid, keys, saved, now+1).quotes.length, 0)
})

test('30개 단위로 나누고 일부 요청 실패 시 성공한 응답을 보존한다', async () => {
  const keys = new Set(Array.from({length:31}, (_,i)=>String(i).padStart(6,'0')))
  const sizes: number[] = []
  const payload = await requestMycors(keys, signal, async input => {
    const codes = new URL(String(input)).searchParams.get('codes')!.split(',')
    sizes.push(codes.length)
    if (sizes.length === 1) return new Response(null, {status:503})
    return Response.json({data: codes.map(code=>({...samsung,code}))})
  })
  assert.deepEqual(sizes, [30,1])
  assert.equal(payload.failed, 1)
  assert.equal(readFeed(payload,keys,new Map(),now).quotes[0].key,'000030')
})

test('검색 결과를 코드로 매칭하며 검색어를 URL 파라미터로 인코딩한다', async () => {
  const hits = await searchMycors(' 삼성 & 애플 ', signal, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/search')) {
      assert.equal(url.searchParams.get('q'), '삼성 & 애플')
      return Response.json({data:[samsung,apple,apple,{...apple,market:'binance-spot-usdt'}]})
    }
    return Response.json({data:[apple,samsung]})
  })
  assert.deepEqual(hits.map(hit=>[hit.name,hit.quote?.price]), [['삼성전자',74000],['애플',12056]])
  assert.equal(hits[0].change,74000/75000-1)
  assert.deepEqual(await searchMycors('없음', signal, async()=>new Response(null,{status:404})),[])
  await assert.rejects(searchMycors('AAPL',signal,async()=>Response.json({data:null})),/응답/)
  await assert.rejects(requestMycors(new Set(['USD:AAPL']),AbortSignal.abort()),{name:'AbortError'})
})
