import type { Book, Entry } from './types.ts'
import { latestNumbers, replay } from './ledger.ts'

export function createBackup(entries: Entry[], now = new Date()) {
  const requiresV5 = entries.some(e => e.type === 'editAmount' || e.type === 'addCurrency' || (e.type === 'account' && e.additional)
    || ('amount' in e && (e.currency || e.toCurrency)) || ('settlementCurrency' in e && e.settlementCurrency))
  const version=entries.some(e=>e.type==='editAccount' && e.kind) ? 9 : entries.some(e=>e.type==='moveInvestment') ? 8 : entries.some(e=>e.type==='deleteInvestment') ? 7 : entries.some(e=>e.type==='editInvestment') ? 6 : requiresV5 ? 5 : entries.some(e=>e.type==='open' && e.currency) ? 4 : entries.some(e=>e.type==='editAccount' && e.unitChange) ? 3 : 2
  return JSON.stringify({ app: 'FinDay', version, exportedAt: now.toISOString(), entries:latestNumbers(entries) }, null, 2)
}

export function parseBackup(contents: string): { entries: Entry[]; book: Book; exportedAt: number } {
  let parsed: unknown
  try { parsed = JSON.parse(contents.replace(/^\uFEFF/, '')) }
  catch { throw new Error('JSON 파일을 읽을 수 없어요. FinDay에서 내보낸 백업 파일을 선택하세요.') }
  if (!parsed || typeof parsed !== 'object' || !('app' in parsed) || parsed.app !== 'FinDay') throw new Error('FinDay 전체 백업 파일을 선택해 주세요.')
  if (!('version' in parsed) || ![1, 2, 3, 4, 5, 6, 7, 8, 9].some(version => version === parsed.version)) throw new Error('지원하지 않는 백업 버전이에요.')
  if (!('entries' in parsed) || !Array.isArray(parsed.entries) || !('exportedAt' in parsed) || typeof parsed.exportedAt !== 'string' || !Number.isFinite(Date.parse(parsed.exportedAt))) throw new Error('백업 파일의 필수 항목을 확인해 주세요.')
  const book = replay(parsed.entries)
  return { entries: parsed.entries, book, exportedAt: Date.parse(parsed.exportedAt) }
}
