import { useId, useRef, useState } from 'react'
import { Check, ChevronDown, Eye, EyeOff, Search, X } from 'lucide-react'
import type { Account } from './types'
import { isPrivate, maskedAccountNumber } from './ui'

function AccountLabel({ account, showNumber }: { account: Account; showNumber: boolean }) {
  const { accountNumber, balances, name } = account
  const number = accountNumber && (showNumber ? accountNumber : maskedAccountNumber(accountNumber))
  return <span className="invest-account-label">
    <strong>{name}</strong>
    <small>{number && <>계좌번호 {number} · </>}{[...balances.keys()].join(' / ')}</small>
  </span>
}

export function BrokerAccountPicker({ accounts, selected, balance, onSelect }: {
  accounts: Account[]
  selected?: Account
  balance: string
  onSelect: (account: Account) => void
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [query, setQuery] = useState('')
  const [revealNumbers, setRevealNumbers] = useState(false)
  const privateMode = isPrivate()
  const showNumber = !privateMode && revealNumbers
  const term = query.trim().toLocaleLowerCase('ko-KR')
  const digits = !privateMode && /^[0-9\s-]+$/.test(term) ? term.replace(/\D/g, '') : ''
  const matches = accounts.filter(account => account.name.toLocaleLowerCase('ko-KR').includes(term)
    || (digits && account.accountNumber.replace(/\D/g, '').includes(digits)))
  const canReveal = !privateMode && (selected?.accountNumber || (expanded && accounts.some(account => account.accountNumber)))

  function closeList() {
    setExpanded(false)
    setQuery('')
    trigger.current?.focus()
  }

  function select(account: Account) {
    onSelect(account)
    closeList()
  }

  return <div className="field invest-account-picker" onKeyDown={event => {
    if (expanded && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      closeList()
    }
  }}>
    <div className="invest-account-heading">
      <span id={id + '-label'}>증권 계좌</span>
      {canReveal && <button type="button" className="invest-inline-button" onClick={() => setRevealNumbers(!revealNumbers)}>
        {showNumber ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
        {showNumber ? '계좌번호 숨기기' : '계좌번호 전체 보기'}
      </button>}
    </div>
    <button ref={trigger} type="button" className="invest-account-trigger" aria-expanded={expanded}
      aria-labelledby={`${id}-label ${id}-selected`} aria-controls={expanded ? id + '-results' : undefined}
      onClick={() => expanded ? closeList() : setExpanded(true)}>
      <span id={id + '-selected'}>{selected ? <AccountLabel account={selected} showNumber={showNumber} /> : '계좌 선택'}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </button>
    {expanded && <div className="invest-account-list" id={id + '-results'}>
      <div className="invest-search">
        <Search size={16} aria-hidden="true" />
        <input ref={search} type="search" autoFocus autoComplete="off" value={query} aria-label="증권 계좌 검색"
          placeholder={privateMode ? '계좌 이름 검색' : '계좌 이름 또는 계좌번호 검색'}
          onChange={event => setQuery(event.target.value)} onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (matches.length === 1) select(matches[0])
          }} />
        {query && <button type="button" aria-label="계좌 검색어 지우기" onClick={() => { setQuery(''); search.current?.focus() }}><X size={15} aria-hidden="true" /></button>}
      </div>
      <div role="status" className={matches.length ? 'invest-visually-hidden' : 'invest-account-empty'}>
        {matches.length ? `검색 결과 ${matches.length}개` : '일치하는 증권 계좌가 없어요.'}
      </div>
      {matches.length > 0 && <ul>
        {matches.map(account => <li key={account.id}>
          <button type="button" className="invest-account-option" aria-pressed={account.id === selected?.id} onClick={() => select(account)}>
            <AccountLabel account={account} showNumber={showNumber} />
            {account.id === selected?.id && <Check size={16} aria-hidden="true" />}
          </button>
        </li>)}
      </ul>}
    </div>}
    {selected && <small>현재 예수금 {balance}</small>}
  </div>
}
