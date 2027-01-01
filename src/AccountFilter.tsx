import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Wallet } from 'lucide-react'
import type { Account } from './types'
import './account-filter.css'

export function useAccountFilter(accounts: Account[]) {
  const [ids, setIds] = useState<string[]>([])
  const selected = useMemo(() => ids.filter(id => accounts.some(account => account.id === id)), [accounts, ids])

  return {
    accounts,
    selected,
    matches: (id: string) => selected.length === 0 || selected.includes(id),
    toggle: (id: string) => setIds(selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id]),
    clear: () => setIds([]),
  }
}

export function AccountFilter({ filter, label = '증권 계좌 필터' }: {
  filter: ReturnType<typeof useAccountFilter>; label?: string
}) {
  const { accounts, selected, toggle, clear } = filter
  const details = useRef<HTMLDetailsElement>(null)
  const trigger = useRef<HTMLElement>(null)

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const panel = details.current
      if (panel?.open && event.target instanceof Node && !panel.contains(event.target)) panel.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [])

  if (accounts.length === 0) return null

  return <details ref={details} className="account-filter" onKeyDown={event => {
    if (event.key !== 'Escape' || !details.current?.open) return
    details.current.open = false
    trigger.current?.focus()
  }} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
  }}>
    <summary ref={trigger} className="btn small" data-filtered={selected.length > 0}>
      <Wallet size={15} aria-hidden="true" />
      {selected.length ? `계좌 ${selected.length}개` : '전체 계좌'}
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    <div className="account-filter-panel" role="group" aria-label={label}>
      <button type="button" className="account-filter-all" aria-pressed={selected.length === 0} onClick={clear}>
        전체 계좌 {selected.length === 0 && <Check size={15} aria-hidden="true" />}
      </button>
      <div className="account-filter-options">
        {accounts.map(account => <label key={account.id}>
          <input type="checkbox" checked={selected.includes(account.id)} onChange={() => toggle(account.id)} />
          <span>{account.name} {account.archived && <small>보관됨</small>}</span>
        </label>)}
      </div>
    </div>
  </details>
}
