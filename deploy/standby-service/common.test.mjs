import test from 'node:test'
import assert from 'node:assert/strict'
import { isBlocked } from './common.mjs'

test('public addresses, IPv4 and IPv6, are allowed', () => {
  assert.equal(isBlocked('65.109.54.28', 4), false)
  assert.equal(isBlocked('93.184.216.34', 4), false)
  assert.equal(isBlocked('2606:4700::1111', 6), false)
  assert.equal(isBlocked('::ffff:65.109.54.28', 6), false)
})

test('private, loopback and link-local addresses are refused, mapped or not', () => {
  for (const [address, family] of [['10.1.2.3', 4], ['127.0.0.1', 4], ['169.254.169.254', 4], ['192.168.0.9', 4],
    ['100.64.0.1', 4], ['::1', 6], ['fe80::1', 6], ['fc00::1', 6], ['::ffff:10.1.2.3', 6], ['::ffff:127.0.0.1', 6]]) {
    assert.equal(isBlocked(address, family), true, address)
  }
})
