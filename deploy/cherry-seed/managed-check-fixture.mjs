import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { homeProfileCheck } from './managed-check.mjs'
import { collectorDiagnosticsEnv } from './managed-check-diagnostics.mjs'
import { describeKongMismatch } from './managed-check-report.mjs'

export function verifyFailure(result, status, signature, origin, gateway, functions) {
  assert.equal(result.status, 1, `${origin}: check must exit 1`)
  assert.ok(result.stdout.includes('PASS the test accounts are removed'), `${origin}: account cleanup must pass`)
  assert.ok(!/fixture-profile-sentinel|Bearer |eyJ[a-zA-Z0-9_-]+\.|accessJwt/i.test(result.stdout + result.stderr),
    `${origin}: failure output must exclude response and credential sentinels`)
  const time = '\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z'
  const prefix = `FAIL ${homeProfileCheck}`
  const expected = new RegExp(`^${prefix} \\(owner-session at ${time}; HTTP ${status}; signature=${signature}; `
    + `request-id=([a-f0-9]{32}); origin=${origin}; Kong=\\[${time} ${gateway}\\]; functions=\\[${functions.replaceAll('TIME', time)}\\]\\)$`, 'm')
  const match = expected.exec(result.stdout)
  if (!match && origin === 'Kong') {
    console.error(describeKongMismatch(result, prefix, time, { status, signature, gateway, functions }))
  }
  assert.ok(match, `${origin}: expected the marked check request to produce matching service evidence`)
  console.log(match[0])
  return match[1]
}

export function verifyKongFailure(result) {
  return verifyFailure(result, 503, 'other-json', 'Kong', 'exit 503', 'evidence-unavailable')
}

export const checkerTimeout = 120_000

export function runCheck(checkout, name, env, timeout = checkerTimeout) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['deploy/cherry-seed/check.mjs', '--name', name], {
      cwd: checkout, env: { ...env, [collectorDiagnosticsEnv]: '1' },
      timeout, killSignal: 'SIGKILL', encoding: 'utf8',
    }, (error, stdout, stderr) => {
      // The deadline cancels the checker itself. The callback waits for it to close.
      resolve({ status: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout, stderr })
    })
  })
}
