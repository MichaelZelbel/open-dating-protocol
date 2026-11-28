import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const docker = promisify(execFile)
const timestamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.(\d{9})Z /
// The pinned Kong version wraps the log-phase plugin message in this Nginx envelope.
const kongEvent = /^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d \[notice\] \d+#\d+: \*\d+ \[kong\] \[string [^\r\n]*?\]:\d+ \[post-function\] cs-check-kong ([a-f0-9]{32}) (exit|error|service) ([1-5]\d\d) while logging request, client: /
const functionsEvent = /^cs-check-functions ([a-f0-9]{32}) (entered|dispatch-error|worker ([1-5]\d\d))$/

export async function readSession(response) {
  let body
  try {
    body = await response.text()
  } catch {
    return { signature: response.ok ? 'invalid-session' : 'unreadable-body' }
  }

  let session
  try {
    session = JSON.parse(body)
  } catch {
    if (response.ok) return { signature: 'invalid-session' }
    if (!body) return { signature: 'empty-body' }
    const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    return { signature: mediaType === 'application/json' || mediaType?.endsWith('+json') ? 'malformed-json' : 'non-json' }
  }

  if (!response.ok) {
    const unavailable = response.status === 503 && session?.error === 'Your profile could not be prepared. Try again.'
    return { signature: unavailable ? 'managed-profile-unavailable' : 'other-json' }
  }
  const nonEmptyString = (value) => typeof value === 'string' && value.length > 0
  if (session?.ok && [session.did, session.accessJwt, session.spaceUri].every(nonEmptyString)) return { session }
  return { signature: 'invalid-session' }
}

export function projectEvents(service, raw, id) {
  return raw.split('\n').flatMap((line) => projectEvent(service, line, id) ?? [])
}

function projectEvent(service, line, id) {
  const time = timestamp.exec(line)
  if (!time) return
  const pattern = service === 'kong' ? kongEvent : functionsEvent
  const match = pattern.exec(line.slice(time[0].length))
  if (!match || match[1] !== id) return

  const ms = `${time[1]}.${time[2].slice(0, 3)}Z`
  const parsed = new Date(ms)
  if (!Number.isFinite(+parsed) || parsed.toISOString() !== ms) return
  const [, , stage, status] = match
  return {
    time: time[0].trimEnd(),
    stage: stage.startsWith('worker ') ? 'worker' : stage,
    status: status ? Number(status) : undefined,
  }
}

function scanLines(stream, visit) {
  const maxLineLength = 16 * 1024
  let pending = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    const parts = chunk.split('\n')
    for (const part of parts.slice(0, -1)) {
      if (pending !== null && pending.length + part.length <= maxLineLength) visit(pending + part)
      pending = ''
    }
    const tail = parts.at(-1)
    pending = pending !== null && pending.length + tail.length <= maxLineLength ? pending + tail : null
  })
}

function readLogs(container, since, timeout, visit) {
  return new Promise((resolve) => {
    const child = spawn('docker', ['logs', '--timestamps', '--since', since, container], { stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
    child.on('error', () => {})
    for (const stream of [child.stdout, child.stderr]) {
      scanLines(stream, visit)
    }
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0)
    })
  })
}

function origin(status, kong, functions) {
  if (kong.length !== 1) {
    return functions.length ? 'unknown (functions observed, gateway attribution unavailable)' : 'unknown'
  }
  const [gateway] = kong
  if (status && gateway.status !== status) return 'unknown (Kong status disagrees)'
  if (gateway.stage !== 'service') return 'Kong'
  const outcomes = functions.filter(({ stage }) => stage !== 'entered')
  if (outcomes.length === 1) {
    const [outcome] = outcomes
    if (outcome.stage === 'worker' && outcome.status === gateway.status) return 'managed worker'
    if (outcome.stage === 'dispatch-error' && gateway.status === 500) return 'functions dispatch'
  }
  return 'upstream of Kong (finer attribution unavailable)'
}

export function formatFailure({ id, time, status, signature }, { kong, functions, incomplete = {} }) {
  const evidence = (events, partial) => {
    const fields = events.map(({ time, stage, status }) =>
      [time, stage, status].filter((part) => part !== undefined).join(' '))
    if (!fields.length) fields.push('evidence-unavailable')
    if (partial) fields.push('collection-incomplete')
    return fields.join(', ')
  }
  return `owner-session at ${time}; HTTP ${status ?? 'unavailable'}; signature=${signature}; request-id=${id}; origin=${origin(status, kong, functions)}; Kong=[${evidence(kong, incomplete.kong)}]; functions=[${evidence(functions, incomplete.functions)}]`
}

async function collectEvents(project, id, start, status) {
  const deadline = performance.now() + 2_000
  const since = new Date(start - 1_000).toISOString()
  const evidence = { kong: [], functions: [], incomplete: {} }
  const services = await Promise.all(['kong', 'functions'].map(async (service) => {
    try {
      const { stdout } = await docker('docker', ['ps', '-a', '--filter', `label=com.docker.compose.project=${project}`,
        '--filter', `label=com.docker.compose.service=${service}`, '--format', '{{.ID}}'],
      { timeout: Math.floor(deadline - performance.now()), maxBuffer: 4096, killSignal: 'SIGKILL' })
      const container = stdout.trim()
      if (/^[a-f0-9]{12,64}$/.test(container)) return { service, container, seen: new Set() }
    } catch {
      // Docker errors can contain local configuration.
    }
  }))
  const available = services.filter(Boolean)
  if (!available.length) return evidence

  while (performance.now() < deadline) {
    await Promise.all(available.map(async ({ service, container, seen }) => {
      const timeout = Math.floor(deadline - performance.now())
      if (timeout <= 0) return
      let truncated = false
      const complete = await readLogs(container, since, timeout, (line) => {
        const event = projectEvent(service, line, id)
        if (!event) return
        // Each retry rereads the same window. Keep each distinct projected record once.
        const key = JSON.stringify(event)
        if (seen.has(key)) return
        if (seen.size >= 16) {
          truncated = true
          return
        }
        seen.add(key)
        evidence[service].push(event)
      })
      evidence.incomplete[service] = !complete || truncated
    }))
    if (['Kong', 'managed worker', 'functions dispatch'].includes(origin(status, evidence.kong, evidence.functions))) break
    const remaining = deadline - performance.now()
    if (remaining > 0) await delay(Math.min(100, remaining))
  }
  return evidence
}

export async function openOwnerSession(request, project) {
  const id = randomBytes(16).toString('hex')
  const start = Date.now()
  let response
  try {
    response = await request(id)
  } catch {
    // Transport error text can contain request details.
  }

  const time = new Date().toISOString()
  const status = response?.status
  const result = response ? await readSession(response) : { signature: 'transport-failure' }
  if (result.session) return result

  const evidence = await collectEvents(project, id, start, status)
  return { failure: formatFailure({ id, time, status, signature: result.signature }, evidence) }
}
