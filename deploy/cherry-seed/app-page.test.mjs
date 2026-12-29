import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { accountCallHeaders, birthDateFor, OPEN_ACCOUNT, signUpData } from './app-page.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const app = (file) => fs.readFileSync(path.join(root, 'apps', 'cherry-seed', 'src', 'lib', file), 'utf8')

function ageOn(birth, day) {
  const [b, d] = [new Date(birth), day]
  const before = d.getUTCMonth() < b.getUTCMonth() || (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())
  return d.getUTCFullYear() - b.getUTCFullYear() - (before ? 1 : 0)
}

test('a test person sends the same facts as the sign-up form of the app', () => {
  const form = /db\(\)\.auth\.signUp\(\{[\s\S]*?\n {8}data: \{\n([\s\S]*?)\n {8}\},/.exec(app('cherishly/api.ts'))
  assert.ok(form, 'the sign-up form is not where this test looks for it')
  const sent = [...form[1].matchAll(/^ {10}(\w+)(?::|,)/gm)].map((match) => match[1])
  assert.deepEqual(Object.keys(signUpData({ name: 'Ada' })).sort(), sent.sort())
  const terms = /export const TERMS_VERSION = "([^"]+)"/.exec(app('legal.ts'))
  assert.match(terms?.[1] ?? '', /^\d{4}-\d\d-\d\d$/)
  assert.match(signUpData({ name: 'Ada' }).terms, /^\d{4}-\d\d-\d\d$/)
})

test('the date of birth gives the age asked for, on every day of the year', () => {
  for (let day = 0; day < 366; day += 1) {
    const today = new Date(Date.UTC(2028, 0, 1 + day))
    for (const age of [18, 30, 34]) assert.equal(ageOn(birthDateFor(age, today), today), age, today.toISOString())
  }
})

test('the account of a member is opened and called the way the page does it', () => {
  const page = app('open-dating/auth.ts')
  const opened = /invoke\("odp-managed", \{ body: (\{ operation: "owner-session"[^}]*\}) \}\)/.exec(page)
  assert.ok(opened, 'the page does not open an account where this test looks for it')
  assert.deepEqual(JSON.parse(opened[1].replace(/(\w+):/g, '"$1":')), OPEN_ACCOUNT)
  const headers = accountCallHeaders({ handle: 'sealed' }, 'com.atproto.space.getRecord', { rkey: 'self' })
  assert.deepEqual(headers, { 'x-account-handle': 'sealed', 'x-account-call': 'com.atproto.space.getRecord?rkey=self' })
  const own = [...page.matchAll(/headers\.set\("(x-[\w-]+)"/g)].map((match) => match[1])
  assert.deepEqual(Object.keys(headers).sort(), own.sort())
})

test('no check or demo signs a person up with facts of its own', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'demo', 'deploy', 'tests'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((file) => /\.(mjs|sh|py)$/.test(file) && !/\.test\.mjs$/.test(file))
  const own = files.filter((file) => fs.existsSync(path.join(root, file)))
    .filter((file) => /adult: true|"adult": ?true/.test(fs.readFileSync(path.join(root, file), 'utf8')))
  assert.deepEqual(own, [])
})
