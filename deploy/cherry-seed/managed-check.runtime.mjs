import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { readInstance, stateDir } from './lib.mjs'
import { runCheck, verifyFailure, verifyKongFailure } from './managed-check-fixture.mjs'

const header = 'x-cherry-seed-check-id'

function send(port, method, path, markers = []) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path,
      headers: ['Host', `127.0.0.1:${port}`, 'Content-Length', '0', ...markers.flatMap((marker) => [header, marker])],
    }, (res) => {
      res.resume()
      res.on('error', reject)
      res.on('end', () => resolve(res.statusCode))
    })
    req.setTimeout(10_000, () => req.destroy(new Error('Gate probe timed out')))
    req.on('error', reject)
    req.end()
  })
}

async function runFixture() {
  const repo = join(import.meta.dirname, '..', '..')
  // Both worker and state directories are interpolated into short Compose bind mounts.
  const scratch = mkdtempSync('/tmp/cherry-seed-runtime-')
  const checkout = join(scratch, 'checkout')
  const worker = join(scratch, 'worker')
  const name = `check-fixture-${randomBytes(5).toString('hex')}`
  const project = `cherry-seed-${name}`
  const env = { ...process.env, XDG_STATE_HOME: join(scratch, 'state') }
  const workerSource = '../../apps/cherry-seed/supabase/functions/odp-managed:'
  const composePath = 'deploy/cherry-seed/compose.yaml'
  const route = '/functions/v1/odp-managed'

  function run(file, args, { cwd = checkout, timeout = 30_000, stdio = 'pipe' } = {}) {
    return execFileSync(file, args, { cwd, env, timeout, stdio, encoding: 'utf8' })
  }

  let worktreeAdded = false
  let instanceStarted = false
  console.log(`Fixture instance: ${name} (project ${project})`)
  console.log(`Fixture scratch: ${scratch}`)
  try {
    run('git', ['worktree', 'add', '--detach', checkout, 'HEAD'], { cwd: repo })
    worktreeAdded = true
    // Docker must be able to traverse the scratch directory to read the worker bind mount.
    chmodSync(scratch, 0o755)
    mkdirSync(worker)
    const entry = join(worker, 'index.ts')
    writeFileSync(entry, `Deno.serve((req) => {
      if (req.method !== 'POST' || !req.headers.has('${header}')) return new Response(null, { status: 400 })
      return Response.json({ error: 'Your profile could not be prepared. Try again.', profile: 'fixture-profile-sentinel' }, { status: 503 })
    })\n`)
    const compose = join(checkout, composePath)
    const manifest = readFileSync(compose, 'utf8')
    assert.ok(manifest.includes(workerSource), 'Expected the standalone managed worker bind mount')
    writeFileSync(compose, manifest.replace(workerSource, `${worker}:`))
    instanceStarted = true
    run('bash', ['deploy/cherry-seed/up.sh', '--with-home', '--name', name], { timeout: 600_000, stdio: 'inherit' })

    const container = (service) => {
      const id = run('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`,
        '--filter', `label=com.docker.compose.service=${service}`]).trim()
      assert.match(id, /^[a-f0-9]{12,64}$/)
      return id
    }
    const kong = container('kong')
    const functions = container('functions')
    const { CS_API_PORT: port } = readInstance(stateDir(name, env))
    const since = new Date().toISOString()
    const marker = 'ac'.repeat(16)
    for (const [method, path, markers, status] of [
      ['POST', route, [], 400],
      ['GET', route, [marker], 400],
      ['POST', route + '?probe=1', [marker], 503],
      ['POST', route + '/', [marker], 503],
      ['POST', route, [marker, 'bd'.repeat(16)], 503],
      ['POST', route, ['AB'.repeat(16)], 503],
    ]) {
      assert.equal(await send(port, method, path, markers), status, `${method} ${path}`)
    }
    const requestId = verifyFailure(await runCheck(checkout, name, env), 503, 'managed-profile-unavailable', 'managed worker', 'service 503', 'TIME entered, TIME worker 503')
    for (const [id, prefix] of [[kong, 'cs-check-kong'], [functions, 'cs-check-functions']]) {
      const logs = spawnSync('docker', ['logs', '--since', since, id], { env, encoding: 'utf8', timeout: 10_000 })
      assert.equal(logs.status, 0, `Read ${prefix} logs`)
      // The real check above contributes valid events; a gate leak would contribute an extra event.
      const events = (logs.stdout + '\n' + logs.stderr).split('\n').filter((line) => line.includes(prefix + ' '))
      assert.equal(events.length, id === kong ? 1 : 2, `${prefix}: ineligible requests must emit no events`)
      assert.ok(events.every((line) => line.includes(`${prefix} ${requestId} `)), `${prefix}: marker must match the check`)
    }
    console.log('Ineligible requests kept their HTTP status and emitted no check events.')

    rmSync(entry)
    run('docker', ['restart', functions])
    verifyFailure(await runCheck(checkout, name, env), 500, 'other-json', 'functions dispatch', 'service 500', 'TIME entered, TIME dispatch-error')

    run('docker', ['stop', functions])
    verifyKongFailure(await runCheck(checkout, name, env))
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    const cleanup = [
      ...(instanceStarted ? [['remove the fixture instance', () =>
        run('bash', ['deploy/cherry-seed/down.sh', '--name', name], { stdio: 'inherit' })]] : []),
      ...(worktreeAdded ? [['remove the fixture worktree', () =>
        run('git', ['worktree', 'remove', '--force', checkout], { cwd: repo })]] : []),
      ['remove the fixture scratch directory', () => rmSync(scratch, { recursive: true, force: true })],
    ]
    for (const [operation, remove] of cleanup) {
      try {
        remove()
      } catch {
        console.error(`Could not ${operation}. See the fixture paths above and the README recovery commands.`)
        process.exitCode = 1
      }
    }
  }
}

await runFixture()
