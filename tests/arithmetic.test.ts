import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calculate } from '../src/arithmetic.ts'

test('계산기는 괄호, 연산 순서, 소수와 연산 기호를 처리한다', () => {
  assert.equal(calculate('100 + 200 × 3'), 700)
  assert.equal(calculate('(100 + 200) × 3 ÷ 2'), 450)
  assert.equal(calculate('1−(-.5 + 0.2)'), 1.3)
  assert.equal(calculate('0.1+0.2'), 0.3)
  assert.throws(() => calculate('8 ÷ (4-4)'), /0으로/)
  assert.throws(() => calculate('1+'), /수식/)
  assert.throws(() => calculate('2(3)'), /수식/)
})
