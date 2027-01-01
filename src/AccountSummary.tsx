import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { accountSorts, sortAccountGroups, sumAccountItems, type accountItems, type AccountItem, type AccountSort } from './accountItems'
import { ListSort } from './ListSort'
import { won } from './ui'
import './account-summary.css'

function GroupCheckbox({ label, count, selected, onChange }: {
  label?: string
  count: number
  selected: number
  onChange: (checked: boolean) => void
}) {
  return <input type="checkbox" aria-label={label} disabled={count === 0} checked={count > 0 && count === selected}
    ref={input => { if (input) input.indeterminate = selected > 0 && selected < count }}
    onChange={e => onChange(e.target.checked)} />
}

function Totals({ label, totals, selection }: {
  label: string
  totals: ReturnType<typeof sumAccountItems>
  selection?: string
}) {
  return <section className={'card acc-summary-total' + (selection ? ' is-selection' : '')} aria-label={label}>
    <h2>{label}</h2>
    <strong aria-live={selection ? 'polite' : undefined}>{won(totals.total)}</strong>
    <dl>
      <div><dt>현금·예수금</dt><dd>{won(totals.cash)}</dd></div>
      <div><dt>보유 평가액</dt><dd>{won(totals.holdings)}</dd></div>
    </dl>
    {(selection || totals.missing > 0) && <p>{[selection, totals.missing > 0 && `시세 미입력 ${totals.missing}종목 제외`].filter(Boolean).join(' · ')}</p>}
  </section>
}

export function AccountSummary({ groups, sort, onSortChange }: {
  groups: ReturnType<typeof accountItems>
  sort: AccountSort
  onSortChange: (sort: AccountSort) => void
}) {
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [showArchived, setShowArchived] = useState(false)
  const archivedCount = groups.filter(({ account }) => account.archived).length
  const visible = groups.filter(({ account }) => showArchived || !account.archived)
  const items = visible.flatMap(group => group.items)
  const isSelected = (item: AccountItem) => !excluded.has(item.id)
  const selected = items.filter(isSelected)
  const selectedAccounts = visible.filter(group => group.items.some(isSelected)).length

  function select(items: AccountItem[], checked: boolean) {
    setExcluded(previous => {
      const next = new Set(previous)
      for (const { id } of items) {
        if (checked) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  function toggleDetails(id: string) {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return <div className="acc-summary">
    <div className="acc-summary-totals">
      <Totals label="전체 합계" totals={sumAccountItems(items)} />
      <Totals label="선택 합계" totals={sumAccountItems(selected)} selection={`계좌 ${selectedAccounts}개 · 항목 ${selected.length}개 선택`} />
    </div>
    <section className="card acc-summary-card" aria-label="계좌별 자산 합산">
      <div className="acc-summary-toolbar">
        <div className="acc-summary-buttons">
          <button className="btn small" disabled={selected.length === items.length} onClick={() => select(items, true)}>전체 선택</button>
          <button className="btn small" disabled={selected.length === 0} onClick={() => select(items, false)}>전체 해제</button>
          {visible.length > 0 && <ListSort label="계좌 전체 합산 정렬" options={accountSorts} value={sort} onChange={onSortChange} />}
        </div>
        <div className="acc-summary-filters">
          {([['cash', '현금·예수금'], ['holding', '보유 종목']] as const).map(([kind, label]) => {
            const group = items.filter(item => item.kind === kind)
            return <label key={kind}><GroupCheckbox count={group.length} selected={group.filter(isSelected).length} onChange={checked => select(group, checked)} />{label}</label>
          })}
          {archivedCount > 0 && <label className="acc-summary-archived"><input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />보관 계좌 포함</label>}
        </div>
      </div>
      {visible.length === 0 ? <p className="acc-summary-empty">{archivedCount > 0 ? '보관 계좌를 포함하면 목록을 볼 수 있어요.' : '등록된 계좌가 없어요.'}</p> :
        <table className="acc-summary-table" aria-label="계좌별 원화 환산 금액">
          <thead><tr>
            <th scope="col">계좌</th>
            <th scope="col" className="acc-summary-component">현금·예수금</th>
            <th scope="col" className="acc-summary-component">보유 평가액</th>
            <th scope="col">계좌 합계 <small>원화</small></th>
          </tr></thead>
          {sortAccountGroups(visible, sort).map(({ account, items, totals }) => {
            const isExpanded = expanded.has(account.id)
            return <tbody key={account.id}>
              <tr className="acc-summary-account">
                <th scope="row">
                  <div className="acc-summary-account-name">
                    <GroupCheckbox label={`${account.name} 전체 선택`} count={items.length} selected={items.filter(isSelected).length} onChange={checked => select(items, checked)} />
                    <button type="button" aria-expanded={isExpanded} onClick={() => toggleDetails(account.id)}>
                      <ChevronRight size={16} aria-hidden="true" />
                      <span>{account.name}<small>{account.kind === 'broker' ? '증권 계좌' : '현금 계좌'}{account.archived && ' · 보관됨'}</small></span>
                    </button>
                  </div>
                </th>
                <td className="acc-summary-component">{won(totals.cash)}</td>
                <td className="acc-summary-component">{won(totals.holdings)}</td>
                <td><strong>{won(totals.total)}</strong>{totals.missing > 0 && <small>시세 미입력 {totals.missing}종목 제외</small>}</td>
              </tr>
              {isExpanded && items.map(item => <tr key={item.id} className="acc-summary-item">
                <th scope="row"><label><input type="checkbox" checked={isSelected(item)} onChange={e => select([item], e.target.checked)} />
                  <span>{item.name}{item.kind === 'holding' && (item.code || item.currency !== 'KRW') &&
                    <small>{[item.code, item.currency].filter(Boolean).join(' · ')}</small>}</span>
                </label></th>
                <td className="acc-summary-component"></td>
                <td className="acc-summary-component"></td>
                <td>{item.krw === null ? <span className="muted">시세 미입력</span> : <>
                  {won(item.krw)}{item.currency !== 'KRW' && <small>{won(item.amount, item.currency)}</small>}
                </>}</td>
              </tr>)}
            </tbody>
          })}
        </table>}
    </section>
  </div>
}
