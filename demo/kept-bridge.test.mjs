import assert from 'node:assert/strict'
import test from 'node:test'
import { copiesNeeded } from './kept-bridge.mjs'

const state = (users, managed) => ({ users: users.map(([id, email]) => ({ id, email })), managed: managed.map(([user_id, did]) => ({ user_id, did })) })

test('a member with a DID is copied to each instance that lacks them, once', () => {
  const states = [state([['u1', 'a@x']], [['u1', 'did:plc:a']]), state([], []), state([], [])]
  assert.deepEqual(copiesNeeded(states), [
    { from: 0, to: 1, userId: 'u1', part: 'all' },
    { from: 0, to: 2, userId: 'u1', part: 'all' },
  ])
})

test('a member without a DID yet, or already everywhere, is not copied', () => {
  const states = [state([['u1', 'a@x']], [['u1', null]]), state([], [])]
  assert.deepEqual(copiesNeeded(states), [])
  const done = [state([['u1', 'a@x']], [['u1', 'did:plc:a']]), state([['u1', 'a@x']], [['u1', 'did:plc:a']])]
  assert.deepEqual(copiesNeeded(done), [])
})

test('an instance with the sign-in but no account gets only the account', () => {
  const states = [state([['u1', 'a@x']], [['u1', 'did:plc:a']]), state([['u1', 'a@x']], [])]
  assert.deepEqual(copiesNeeded(states), [{ from: 0, to: 1, userId: 'u1', part: 'managed' }])
})

test('an email known under another id is never replaced', () => {
  const states = [state([['u1', 'a@x']], [['u1', 'did:plc:a']]), state([['u2', 'a@x']], [])]
  assert.deepEqual(copiesNeeded(states), [])
})
