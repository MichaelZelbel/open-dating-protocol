import assert from 'node:assert/strict'
import test from 'node:test'
import { forEveryone, removeAll } from './check-steps.mjs'

test('a step runs for the second person even when it failed for the first, and both results are reported', async () => {
  const ran = []
  const failure = await forEveryone([{ name: 'Checka' }, { name: 'Checkb' }], async (person) => {
    ran.push(person.name)
    if (person.name === 'Checka') throw new Error('sign-up refused\nsecond line')
    return 'no profile read back'
  })
  assert.deepEqual(ran, ['Checka', 'Checkb'])
  assert.deepEqual(failure, [
    { name: 'Checka', first: true, why: 'sign-up refused' },
    { name: 'Checkb', first: false, why: 'no profile read back' },
  ])
  assert.deepEqual(await forEveryone([{ name: 'A' }, { name: 'B' }], async () => undefined), [])
})

test('clean-up tries every account when the first removal fails', async () => {
  const tried = []
  const failed = await removeAll(['one', 'two'], async (id) => {
    tried.push(id)
    if (id === 'one') throw new Error('HTTP 500')
  })
  assert.deepEqual(tried, ['one', 'two'])
  assert.equal(failed, 'could not remove one: HTTP 500')
  assert.equal(await removeAll(['a', 'b'], async () => {}), undefined)
})
