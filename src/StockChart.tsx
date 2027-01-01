import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import {
  CandlestickSeries, ColorType, HistogramSeries, LineSeries, LineStyle, createChart,
  type IChartApi, type ISeriesApi, type MouseEventParams,
} from 'lightweight-charts'
import { requestStockChart } from './mycors'
import { scale, unit } from './money'
import { addChartIndicators, chartPriceToMinor, chartRangeStart, supportsStockChart, type ChartFrequency, type StockCandle } from './stockChartData'
import type { Position } from './types'
import { isPrivate, pct, won } from './ui'
import './stock-chart.css'

const frames = {
  day: { label: '일봉', unit: '일', ranges: [1, 3, 6, 12], defaultRange: 3 },
  week: { label: '주봉', unit: '주', ranges: [6, 12, 36, 60], defaultRange: 12 },
  month: { label: '월봉', unit: '개월', ranges: [12, 36, 60, 120], defaultRange: 60 },
} satisfies Record<ChartFrequency, { label: string; unit: string; ranges: number[]; defaultRange: number }>
const up = '#bd4836', down = '#2861b4'
const sma20Color = '#946018', sma60Color = '#007661', rsiColor = '#7253a7'
const volumeFormat = new Intl.NumberFormat('ko-KR')
const indicatorFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 })
const axisOptions = { borderColor: '#dce5e6', minimumWidth: 66 }

type HistoryState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; candles: StockCandle[] }
type LevelField = 'stop' | 'goal'
type ChartPrice = 'open' | 'high' | 'low' | 'close'
const barPrices: Record<ChartPrice, string> = { open: '시가', high: '고가', low: '저가', close: '종가' }
type StockChartProps = {
  stock: Pick<Position, 'code' | 'currency' | 'name'>
  levels?: { avg: number; stop: number; goal: number }
  onUsePrice?: (field: LevelField, minorPrice: number) => void
}

export default function StockChart(props: StockChartProps) {
  const [frequency, setFrequency] = useState<ChartFrequency>('day')
  const { code, currency } = props.stock
  const unavailable = isPrivate() ? '금액 가리기를 끄면 가격 차트를 볼 수 있어요.'
    : !code ? '투자 노트에 종목 코드가 있어야 가격 차트를 볼 수 있어요.'
    : !supportsStockChart(currency) ? '국내 종목(KRW)과 미국 종목(USD)의 가격 차트를 지원해요.' : ''

  return <div className="stock-chart">
    {unavailable ? <p className="callout">{unavailable}</p> : <>
      <div className="stock-chart-options stock-chart-frequency" role="group" aria-label="봉 주기">
        {Object.entries(frames).map(([key, frame]) => <button type="button" key={key}
          aria-pressed={frequency === key} onClick={() => setFrequency(key as ChartFrequency)}>{frame.label}</button>)}
      </div>
      <ChartHistory key={[frequency, code, currency].join('/')} {...props} frequency={frequency} />
    </>}
  </div>
}

function ChartHistory({ frequency, ...props }: StockChartProps & { frequency: ChartFrequency }) {
  const [history, setHistory] = useState<HistoryState>({ status: 'loading' })
  const [request, setRequest] = useState(0)
  const { code, currency } = props.stock
  const { label } = frames[frequency]
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
    requestStockChart(code, currency, frequency, signal).then(candles => {
      if (!controller.signal.aborted) setHistory({ status: 'ready', candles })
    }).catch(error => {
      if (!controller.signal.aborted) {
        const message = signal.aborted ? '시세 서버의 응답 시간이 초과됐어요.'
          : error instanceof TypeError ? 'Alpha Square에 연결하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.'
          : error instanceof Error ? error.message : '가격 정보를 가져오지 못했어요.'
        setHistory({ status: 'error', message })
      }
    })
    return () => controller.abort()
  }, [code, currency, frequency, request])

  function refresh() {
    setHistory({ status: 'loading' })
    setRequest(previous => previous + 1)
  }

  if (history.status === 'ready' && history.candles.length) {
    return <ChartView {...props} candles={history.candles} frequency={frequency} refresh={refresh} />
  }

  return <>
    {history.status === 'loading' ? <p className="stock-chart-status" role="status">Alpha Square에서 {label}을 불러오는 중이에요.</p>
      : history.status === 'error' ? <div className="stock-chart-status">
        <p role="alert">{history.message}</p><button className="btn small" type="button" onClick={refresh}>다시 시도</button>
      </div>
      : <div className="stock-chart-status"><p role="status">표시할 {label} 데이터가 없어요.</p>
          <button className="btn small" type="button" onClick={refresh}>다시 조회</button></div>}
  </>
}

function ChartView({ candles, frequency, stock, levels: chartLevels, onUsePrice, refresh }: StockChartProps & {
  candles: StockCandle[]
  frequency: ChartFrequency
  refresh: () => void
}) {
  const frame = frames[frequency]
  const [months, setMonths] = useState(frame.defaultRange)
  const [selected, setSelected] = useState(candles.length - 1)
  const [showLevels, setShowLevels] = useState(false)
  const [priceField, setPriceField] = useState<ChartPrice>('close')
  const [applied, setApplied] = useState('')
  const container = useRef<HTMLDivElement>(null)
  const rendered = useRef<{ chart: IChartApi; prices: ISeriesApi<'Candlestick'> }>(null)
  const data = useMemo(() => addChartIndicators(candles), [candles])
  const { currency } = stock
  const { avg = 0, stop = 0, goal = 0 } = chartLevels ?? {}
  const selectOnClick = !!onUsePrice
  const priceDigits = useMemo(() => new Intl.NumberFormat('ko-KR', {
    minimumFractionDigits: currency === 'USD' ? 2 : 0, maximumFractionDigits: 4,
  }), [currency])
  const levels = useMemo(() => [
    { title: '평균단가', price: avg / scale(currency), color: '#63767c' },
    { title: '손절가', price: stop / scale(currency), color: down },
    { title: '익절가', price: goal / scale(currency), color: up },
  ].filter(level => level.price > 0), [avg, stop, goal, currency])

  useEffect(() => {
    if (!container.current) return
    const chart = createChart(container.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#fff' }, textColor: '#455b60',
        fontFamily: 'Pretendard, sans-serif', fontSize: 12, attributionLogo: true,
        panes: { separatorColor: '#e2e9e9', enableResize: false },
      },
      grid: { vertLines: { color: '#f0f3f4' }, horzLines: { color: '#edf1f2' } },
      rightPriceScale: axisOptions,
      timeScale: { borderColor: '#dce5e6', minBarSpacing: 1 },
      handleScroll: { mouseWheel: false, vertTouchDrag: false },
      handleScale: { mouseWheel: false },
      localization: { locale: 'ko-KR', dateFormat: 'yyyy-MM-dd' },
    })
    const indicatorOptions = { lineWidth: 2 as const, priceLineVisible: false, lastValueVisible: false }
    const priceFormat = { type: 'custom' as const, minMove: 0.01, formatter: (price: number) => priceDigits.format(price) }
    const prices = chart.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down,
      priceFormat, priceLineVisible: false,
    })
    const ma20 = chart.addSeries(LineSeries, { ...indicatorOptions, color: sma20Color, priceFormat })
    const ma60 = chart.addSeries(LineSeries, { ...indicatorOptions, color: sma60Color, priceFormat })
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false,
    }, 1)
    const rsi = chart.addSeries(LineSeries, {
      ...indicatorOptions, color: rsiColor,
      autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
    }, 2)
    const [pricePane, volumePane, rsiPane] = chart.panes()
    pricePane.setStretchFactor(5)
    volumePane.setStretchFactor(1.25)
    rsiPane.setStretchFactor(1.45)
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.11, bottom: 0 } })
    rsi.priceScale().applyOptions({ scaleMargins: { top: 0.05, bottom: 0.05 } })
    for (const price of [30, 70]) rsi.createPriceLine({ price, color: '#9c8bb4', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false })

    prices.setData(data.map(({ day: time, open, high, low, close }) => ({ time, open, high, low, close })))
    volume.setData(data.map(({ day: time, volume: value, open, close }) =>
      value === null ? { time } : { time, value, color: close >= open ? '#bd483680' : '#2861b480' }))
    ma20.setData(data.map(({ day: time, sma20: value }) => value === undefined ? { time } : { time, value }))
    ma60.setData(data.map(({ day: time, sma60: value }) => value === undefined ? { time } : { time, value }))
    rsi.setData(data.map(({ day: time, rsi: value }) => value === undefined ? { time } : { time, value }))
    const indices = new Map(data.map(({ day }, index) => [day, index]))
    const inspect = ({ time, sourceEvent }: MouseEventParams) => {
      if (typeof time !== 'string' || !sourceEvent) return
      const index = indices.get(time)
      if (index !== undefined) setSelected(index)
    }
    if (!selectOnClick) chart.subscribeCrosshairMove(inspect)
    chart.subscribeClick(inspect)
    rendered.current = { chart, prices }
    return () => {
      rendered.current = null
      chart.remove()
    }
  }, [data, priceDigits, selectOnClick])

  useEffect(() => {
    rendered.current?.chart.timeScale().setVisibleLogicalRange({
      from: chartRangeStart(data, months) - 0.6, to: data.length - 0.4,
    })
  }, [data, months, priceDigits, selectOnClick])

  useEffect(() => {
    const series = rendered.current?.prices
    if (!showLevels || !series) return
    const lines = levels.map(level => series.createPriceLine({ ...level, lineWidth: 1, lineStyle: LineStyle.Dashed }))
    return () => {
      if (rendered.current?.prices === series) for (const line of lines) series.removePriceLine(line)
    }
  }, [data, levels, priceDigits, selectOnClick, showLevels])

  function browse(index: number) {
    setSelected(index)
    const current = rendered.current
    if (!current) return
    const timeline = current.chart.timeScale()
    const range = timeline.getVisibleLogicalRange()
    if (range && (index < range.from || index > range.to)) {
      const offset = index < range.from ? index - range.from - 0.6 : index - range.to + 0.6
      timeline.setVisibleLogicalRange({ from: range.from + offset, to: range.to + offset })
    }
    current.chart.setCrosshairPosition(data[index].close, data[index].day, current.prices)
  }

  const candle = data[selected]
  const change = selected > 0 ? candle.close / data[selected - 1].close - 1 : undefined
  const fmt = (value?: number) => value === undefined ? '—' : priceDigits.format(value)
  const planPrice = onUsePrice ? chartPriceToMinor(candle[priceField], currency) : undefined
  function applyLevel(field: LevelField) {
    if (planPrice === undefined || !onUsePrice) return
    onUsePrice(field, planPrice)
    setShowLevels(true)
    setApplied(`${field === 'stop' ? '손절가' : '익절가'} 입력값 · ${won(planPrice, currency)}`)
  }
  return <>
    <div className="stock-chart-toolbar">
      <div className="stock-chart-options" role="group" aria-label="차트 표시 기간">
        {frame.ranges.map(range => <button type="button" key={range} aria-pressed={months === range} onClick={() => {
          setMonths(range)
          setSelected(data.length - 1)
          rendered.current?.chart.clearCrosshairPosition()
        }}>{range < 12 ? range + '개월' : range / 12 + '년'}</button>)}
      </div>
      <div className="stock-chart-options">
        {levels.length > 0 && <button type="button" aria-pressed={showLevels} onClick={() => setShowLevels(!showLevels)}>내 기준가</button>}
        <button type="button" aria-label="차트 새로고침" onClick={refresh}><RefreshCw size={15} aria-hidden="true" /></button>
      </div>
    </div>
    <figure className="stock-chart-figure" aria-label={stock.name + ' ' + frame.label + ' 차트'}>
      <figcaption className="stock-chart-readout">
        <div className="stock-chart-readout-head">
          <strong>{candle.day}{frequency !== 'day' && <small> 시작</small>}</strong>
          {change !== undefined && <span className={change < 0 ? 'invest-loss' : 'invest-gain'}>이전 봉 대비 {pct(change)}</span>}
          <span className="muted">가격 단위 {unit(currency)}</span>
          <div className="stock-chart-navigation">
            <button type="button" className="btn small" aria-label="이전 봉" disabled={selected === 0} onClick={() => browse(selected - 1)}>
              <ChevronLeft size={15} aria-hidden="true" />
            </button>
            <button type="button" className="btn small" aria-label="다음 봉" disabled={selected === data.length - 1} onClick={() => browse(selected + 1)}>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
        <dl className="stock-chart-values">
          <div><dt>시가</dt><dd>{fmt(candle.open)}</dd></div>
          <div><dt>고가</dt><dd>{fmt(candle.high)}</dd></div>
          <div><dt>저가</dt><dd>{fmt(candle.low)}</dd></div>
          <div><dt>종가</dt><dd>{fmt(candle.close)}</dd></div>
          <div><dt>거래량</dt><dd>{candle.volume === null ? '—' : volumeFormat.format(candle.volume)}</dd></div>
          <div><dt style={{ color: sma20Color }}>{20}{frame.unit}선</dt><dd>{fmt(candle.sma20)}</dd></div>
          <div><dt style={{ color: sma60Color }}>{60}{frame.unit}선</dt><dd>{fmt(candle.sma60)}</dd></div>
          <div><dt style={{ color: rsiColor }}>RSI(14)</dt><dd>{candle.rsi === undefined ? '—' : indicatorFormat.format(candle.rsi)}</dd></div>
        </dl>
        {showLevels && <dl className="stock-chart-values">
          {levels.map(level => <div key={level.title}><dt style={{ color: level.color }}>{level.title}</dt><dd>{fmt(level.price)}</dd></div>)}
        </dl>}
        {onUsePrice && <div className="stock-chart-apply">
          <label>기준 가격 <select value={priceField} onChange={event => setPriceField(event.target.value as ChartPrice)}>
            {(Object.keys(barPrices) as ChartPrice[]).map(field =>
              <option key={field} value={field}>{barPrices[field]} {fmt(candle[field])}</option>)}
          </select></label>
          <div className="stock-chart-options">
            <button type="button" disabled={planPrice === undefined} onClick={() => applyLevel('stop')}>손절가에 입력</button>
            <button type="button" disabled={planPrice === undefined} onClick={() => applyLevel('goal')}>익절가에 입력</button>
          </div>
          {applied ? <small role="status">{applied}</small> : <small>봉을 눌러 날짜를 고를 수 있어요.</small>}
        </div>}
      </figcaption>
      <div className="stock-chart-canvas" ref={container} />
    </figure>
    <p className="stock-chart-source">Alpha Square 완료 봉 · 마지막 {frame.label} {data.at(-1)?.day}{frequency !== 'day' && ' 시작'} · RSI 기준선 30 / 70</p>
  </>
}
