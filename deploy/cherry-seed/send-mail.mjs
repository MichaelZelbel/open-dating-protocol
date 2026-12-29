// The app's mail job on a server with members. The database keeps every mail it wants to send (a member's report to
// the support address, a new like, a match, a message) in private.mail_outbox; this job sends each one through
// the operator's own mail account, the one the sign-up mails use, and removes it once the mail server took it.
//
// A mail that fails stays and is tried again, later each time (private.take_mails sets when). The log names a mail
// by its number only: addresses and texts are members' private matters.
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROUND = 20
const PAUSE_MS = 15_000
const KEEP_DAYS = 14
/** Tries before a mail may be given up. The tenth comes about 15 hours after the first (private.take_mails). */
const TRIES = 10

/** The mail account from the environment, as nodemailer takes it. A password never travels without encryption. */
export function mailAccount(env) {
  const port = Number(env.SMTP_PORT)
  return {
    host: env.SMTP_HOST,
    port,
    secure: port === 465,
    requireTLS: port !== 465 && Boolean(env.SMTP_USER),
    ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } } : {}),
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
  }
}

/** One mail as nodemailer takes it. The Message-ID stays the same when a mail is tried twice, so a mailbox can tell. */
export function message(mail, { name, address }) {
  return {
    from: { name, address },
    to: { name: '', address: mail.to_address },
    subject: mail.subject,
    text: mail.body,
    html: mail.html,
    messageId: `<app-mail-${mail.id}-${new Date(mail.created_at).getTime()}@${address.split('@')[1]}>`,
    headers: { 'Auto-Submitted': 'auto-generated' },
  }
}

/**
 * The mail server says that this address does not exist: more tries do not help. Only its exact code counts
 * (5.1.x of RFC 3463, about the recipient). The plain 550 to 553 also mean a full mailbox, or that the server
 * refuses the operator's own settings, and that can be put right.
 */
const noSuchMailbox = (error) => error?.command === 'RCPT TO' && /^55\d[ -]5\.1\.(1|2|3|6|10)\b/.test(error.response ?? '')

/** Sends what is due. Returns how many mails it looked at, so a full round is followed by the next at once. */
export async function sendDue({ query, send, from, log = console.log }) {
  const { rows } = await query('select * from private.take_mails($1)', [ROUND])
  for (const mail of rows) {
    try {
      await send(message(mail, from))
    } catch (error) {
      const why = String(error?.responseCode ?? error?.code ?? 'error').slice(0, 40)
      if (noSuchMailbox(error) && mail.attempts >= TRIES) {
        await query('delete from private.mail_outbox where id = $1', [mail.id])
        log(`mail ${mail.id}: the mail server knows no such mailbox (${why}); given up`)
      } else {
        await query('update private.mail_outbox set last_error = $2 where id = $1', [mail.id, why])
        log(`mail ${mail.id}: not sent (${why}), try ${mail.attempts}; it is tried again`)
      }
      continue
    }
    await query('delete from private.mail_outbox where id = $1', [mail.id])
  }
  // An old mail that was not tried often enough stays: the job itself may have been off for weeks.
  const { rows: old } = await query('delete from private.mail_outbox where created_at < now() - make_interval(days => $1) and attempts >= $2 returning id', [KEEP_DAYS, TRIES])
  if (old.length) log(`${old.length} mail(s) could not be sent for ${KEEP_DAYS} days and were removed: ${old.map((mail) => mail.id).join(', ')}`)
  return rows.length
}

async function main() {
  const { default: pg } = await import('pg')
  const { default: nodemailer } = await import('nodemailer')
  const { DATABASE_URL: connectionString, APP_NAME: name, SMTP_FROM: address } = process.env
  for (const key of ['DATABASE_URL', 'APP_NAME', 'SMTP_FROM', 'SMTP_HOST', 'SMTP_PORT']) if (!process.env[key]) throw new Error(`${key} is not set.`)
  const pool = new pg.Pool({ connectionString, max: 1 })
  // A connection that breaks while idle (the database restarts) is replaced at the next query.
  pool.on('error', () => {})
  const transport = nodemailer.createTransport(mailAccount(process.env))
  let stopped = false
  let wake = () => {}
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { stopped = true; wake() })
  while (!stopped) {
    let looked = 0
    try {
      looked = await sendDue({ query: (text, values) => pool.query(text, values), send: (mail) => transport.sendMail(mail), from: { name, address } })
    } catch (error) {
      console.error(`The mails could not be read (${error.code ?? 'database error'}); trying again.`)
    }
    if (looked < ROUND && !stopped) await new Promise((resolve) => { wake = resolve; setTimeout(resolve, PAUSE_MS) })
  }
  await pool.end()
}

/** Started as the job, not imported (as `startedWith` of lib.mjs, which the image of this job does not have). */
function started() {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) } catch { return false }
}

if (started()) {
  main().then(() => process.exit(0), (error) => { console.error(error.message); process.exit(1) })
}
