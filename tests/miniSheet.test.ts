import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateSheet, sheetAddress, sheetCellCount } from '../src/miniSheet.ts'

function sheet(values: Record<string, string>) {
  const addresses = Array.from({ length: sheetCellCount }, (_, index) => sheetAddress(index))
  const results = evaluateSheet(addresses.map(address => values[address] ?? ''))
  return Object.fromEntries(addresses.map((address, index) => [address, results[index]]))
}

test('미니 엑셀은 셀 참조와 범위 함수를 계산하고 변경된 값을 반영한다', () => {
  const values = {
    A1: '1,200', A2: '-2.5', A3: '메모', B2: '10',
    C1: '=SUM(A1:B3)', C2: '=AVERAGE(a2:a1)', C3: '=COUNT(A1:A4)',
    D1: '=MIN(A1:A2)*2+MAX(A1,A2)', D2: '=SUM(1, A1 * 2, MIN(A1:B2))', D3: '=A4+0.1+0.2',
  }
  const result = sheet(values)
  assert.equal(result.C1.value, 1207.5)
  assert.equal(result.C2.value, 598.75)
  assert.equal(result.C3.value, 2)
  assert.equal(result.D1.value, 1195)
  assert.equal(result.D2.value, 2398.5)
  assert.equal(result.D3.value, 0.3)
  assert.equal(sheet({ ...values, B2: '20' }).C1.value, 1217.5)
})

test('순환 참조, 범위를 벗어난 주소, 잘못된 수식은 해당 결과에 표시한다', () => {
  const result = sheet({
    A1: '=SUM(A2:A3)', A2: '=A1', A3: '2', A4: '=A2+1',
    B1: '=SUM(A1:E1)', B2: '=1/0', B3: '=SUM(A1:)', B4: '=MEDIAN(A3)',
    C1: '메모', C2: '=C1+1', D10: '3', D9: '=D10*2',
  })
  assert.match(result.A1.error!, /순환 참조/)
  assert.match(result.A4.error!, /순환 참조/)
  assert.match(result.B1.error!, /범위/)
  assert.match(result.B2.error!, /0으로/)
  assert.match(result.B3.error!, /범위/)
  assert.match(result.B4.error!, /함수/)
  assert.match(result.C2.error!, /숫자가 아닌/)
  assert.equal(result.D9.value, 6)
})
