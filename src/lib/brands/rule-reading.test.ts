// Run: node --import jiti/register --test src/lib/brands/rule-reading.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readChanges, readingPrompt, rulesForPrompt, type KnownRule } from './rule-reading'

const known: KnownRule[] = [
  { id: 'a', rule: 'Use the cream logo.', area: 'design' },
  { id: 'b', rule: 'Never say cure.', area: 'copy' },
]
const read = (list: unknown, count = 3) => readChanges(JSON.stringify(list), known, count)

test('a new rule, a repeat and a change of mind are told apart', () => {
  assert.deepEqual(read([
    { comment: 1, kind: 'new', existing: null, rule: ' Show both  shoes. ', area: 'design' },
    { comment: 2, kind: 'again', existing: 2, rule: 'whatever', area: 'ads' },
    { comment: 3, kind: 'changed', existing: 1, rule: 'Use the red logo.', area: 'design' },
  ]), [
    { comment: 0, kind: 'new', rule: 'Show both shoes.', area: 'design' },
    { comment: 1, kind: 'again', ruleId: 'b', rule: 'Never say cure.', area: 'copy' },
    { comment: 2, kind: 'changed', ruleId: 'a', rule: 'Use the red logo.', area: 'design' },
  ])
})
test('a "new" rule we already have counts as said again', () => {
  assert.deepEqual(read([{ comment: 1, kind: 'new', rule: 'use the cream logo' }]), [{ comment: 0, kind: 'again', ruleId: 'a', rule: 'Use the cream logo.', area: 'design' }])
})
test('one comment never counts twice for the same rule', () => {
  assert.equal(read([{ comment: 1, kind: 'again', existing: 1 }, { comment: 1, kind: 'again', existing: 1 }]).length, 1)
})
test('nonsense is dropped, and an answer that is no list is an error', () => {
  assert.deepEqual(read([null, 'x', { comment: 9, kind: 'new', rule: 'x' }, { comment: 1, kind: 'again', existing: 7 }, { comment: 1, kind: 'new', rule: ' ' }, { comment: 1, kind: 'changed', existing: null, rule: 'x' }]), [])
  assert.equal(read([{ comment: 1, kind: 'new', rule: 'Fine', area: 'nowhere' }])[0].area, 'general')
  assert.throws(() => readChanges('{}', known, 1))
  assert.throws(() => readChanges('sorry', known, 1))
})
test('the prompt holds every rule and comment', () => {
  const p = readingPrompt(known, [{ text: 'Say "hi"\nthere', about: 'an ad' }])
  assert.match(p, /1\. \[design\] Use the cream logo\./)
  assert.ok(p.includes(JSON.stringify('Say "hi"\nthere')))
  assert.equal(rulesForPrompt([]), '')
  assert.equal(rulesForPrompt(known), "The client's rules. Follow every one of them:\n- Use the cream logo.\n- Never say cure.")
})
