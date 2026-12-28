// The Space authority's PDS session, kept in memory. The PDS limits password sign-ins per account and
// address, so one sign-in is reused until its access token runs out, then renewed with the refresh token;
// the password is used only when there is no session or the PDS refused the refresh. Nothing is written
// to disk or to a log here.
const EARLY_MS = 60000        // renew this long before the access token ends
const UNKNOWN_EXP_MS = 30000  // an access token whose exp cannot be read is trusted only this long

// The exp of a JWT in milliseconds, read from the payload without verifying anything (the PDS verifies it).
export function jwtExpiry(jwt) {
  try {
    const exp = JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString()).exp
    return Number.isFinite(exp) ? exp * 1000 : null
  } catch { return null }
}

// The PDS says the token is not good (any more): 401, or 400 ExpiredToken / InvalidToken.
export function isAuthRefusal(error) {
  const up = error?.upstream
  return Boolean(up) && (up.status === 401 || (up.status === 400 && ['ExpiredToken', 'InvalidToken'].includes(up.error)))
}

// signIn() and refresh(refreshJwt) answer { accessJwt, refreshJwt } or throw; a PDS refusal carries `upstream`.
export function authoritySessions({ signIn, refresh, now = Date.now }) {
  let session = null
  let pending = null
  function make(answer) {
    const t = now()
    const exp = jwtExpiry(answer.accessJwt)
    const refreshExp = jwtExpiry(answer.refreshJwt)
    return {
      accessJwt: answer.accessJwt, refreshJwt: answer.refreshJwt, refreshExp,
      hardExp: exp ?? t + UNKNOWN_EXP_MS, renewAt: exp === null ? t + UNKNOWN_EXP_MS : exp - EARLY_MS,
    }
  }
  async function renew() {
    const old = session
    if (old && !(old.refreshExp !== null && now() >= old.refreshExp - 5000)) {
      try { return session = make(await refresh(old.refreshJwt)) }
      catch (error) {
        // The PDS could not be reached: the refresh token is still good, so keep it and use what is left.
        if (!isAuthRefusal(error)) { if (old.hardExp > now()) return old; throw error }
      }
    }
    session = null
    return session = make(await signIn()) // a failed sign-in leaves no session behind
  }
  function current() {
    if (session && now() < session.renewAt) return Promise.resolve(session)
    return pending ??= renew().finally(() => { pending = null })
  }
  // Runs call(accessJwt). If the PDS refuses that token, it is not used again: the session is renewed (its refresh
  // token may still be good, so that comes before the password) and the call is made exactly once more.
  async function use(call) {
    const first = await current()
    try { return await call(first.accessJwt) }
    catch (error) {
      if (!isAuthRefusal(error)) throw error
      if (session === first) Object.assign(first, { renewAt: 0, hardExp: 0 })
      return call((await current()).accessJwt)
    }
  }
  return { use }
}
