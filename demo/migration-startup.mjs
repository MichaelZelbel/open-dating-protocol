import assert from 'node:assert/strict'

export async function call(url, { body, token, headers, method, raw } = {}) {
  const h = new Headers(headers)
  if (token) h.set('authorization', `Bearer ${token}`)
  if (body !== undefined && !Buffer.isBuffer(body) && !h.has('content-type')) h.set('content-type', 'application/json')
  const response = await fetch(url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'), headers: h,
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(30_000),
  })
  const bytes = Buffer.from(await response.arrayBuffer())
  if (raw) return { status: response.status, bytes, headers: response.headers }
  const text = bytes.toString('utf8')
  const data = text ? JSON.parse(text) : undefined
  if (!response.ok) {
    throw Object.assign(
      new Error(`${new URL(url).pathname}: HTTP ${response.status} ${data?.error ?? ''} ${data?.message ?? ''}`),
      { status: response.status, code: data?.error },
    )
  }
  return data
}
export const xrpc = (home, nsid, query) => `${home.pds}/xrpc/${nsid}${query ? `?${new URLSearchParams(query)}` : ''}`

async function until(description, check, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try {
      const value = await check()
      if (value && Date.now() < end) return value
    } catch (error) {
      last = error
    }
    const remaining = end - Date.now()
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(500, remaining)))
  }
  throw new Error(`Timed out waiting for ${description}${last ? `: ${last.message}` : ''}`)
}

const adminHeader = home => ({ authorization: `Basic ${Buffer.from(`admin:${home.admin}`).toString('base64')}` })
export const invite = async home => (await call(xrpc(home, 'com.atproto.server.createInviteCode'), { headers: adminHeader(home), body: { useCount: 1 } })).code

export async function registerRiver(homes, plc, { password, recoveryKey }, plcTimeoutMs) {
  await until('private PLC to become ready', async () => {
    const response = await fetch(`${plc}/_health`, {
      redirect: 'error', signal: AbortSignal.timeout(2_000),
    })
    await response.body?.cancel()
    if (!response.ok) throw new Error(`/_health: HTTP ${response.status}`)
    return true
  }, plcTimeoutMs)
  for (const home of Object.values(homes)) await until(`${home.id} to start`, async () => (await fetch(xrpc(home, '_health'))).ok)
  assert.equal((await call(xrpc(homes.a, 'com.atproto.server.describeServer'))).spacesAlpha, true)
  assert.equal((await call(xrpc(homes.b, 'com.atproto.server.describeServer'))).spacesAlpha, true)

  console.log('\n1. A fictional member, River, lives on home A with her own recovery key')
  return call(xrpc(homes.a, 'com.atproto.server.createAccount'), {
    body: { handle: `river.${homes.a.hostname}`, email: 'river@example.test', password, inviteCode: await invite(homes.a), recoveryKey },
  })
}

export async function assertAdmissionDenied(home, body) {
  await assert.rejects(
    () => call(xrpc(home, 'com.atproto.space.authorizeSpaceSync'), { body }),
    { status: 400, code: 'SpaceNotFound' },
  )
}
