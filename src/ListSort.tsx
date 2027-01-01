import { ChevronDown } from 'lucide-react'

export function ListSort<Sort extends string>({ label, options, value, onChange }: {
  label: string
  options: Record<Sort, string>
  value: Sort
  onChange: (value: Sort) => void
}) {
  return <div className="list-sort">
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value as Sort)}>
      {(Object.keys(options) as Sort[]).map(key => <option key={key} value={key}>{options[key]}</option>)}
    </select>
    <ChevronDown size={14} aria-hidden="true" />
  </div>
}
