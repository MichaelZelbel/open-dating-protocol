import pg from 'pg'
import { migrate } from './migrate-local.mjs'

const connectionString = process.env.DATABASE_URL
const chatCopiesKey = process.env.CHERRY_SEED_CHAT_COPIES_KEY

/** Who this app is, for its database: refusals, mails and the chats kept in members' own accounts name it. */
const app = {
  id: process.env.APP_ID,
  name: process.env.APP_NAME,
  site_url: process.env.APP_SITE_URL,
  support_email: process.env.APP_SUPPORT_EMAIL || null,
  mail_outbox: process.env.APP_MAIL_OUTBOX === 'true',
}

/** Written at every start, because a second run of the installer can change every one of them but the id. */
async function configureApp() {
  const db = new pg.Client({ connectionString })
  await db.connect()
  try {
    await db.query('select public.set_own_app($1::jsonb)', [JSON.stringify(app)])
    // Members' ages follow their birthdays.
    await db.query('create extension if not exists pg_cron')
    await db.query("select cron.schedule('birthday-ages', '7 0 * * *', 'select private.refresh_birthday_ages()')")
  } finally {
    await db.end()
  }
}

async function configureChatCopies() {
  const db = new pg.Client({ connectionString })
  await db.connect()
  try {
    await db.query('begin')
    // Installers can rerun, including when a previous run stopped after applying the schema.
    await db.query("select pg_advisory_xact_lock(hashtext('cherry-seed.chat-copies'))")
    await db.query('create extension if not exists pg_cron')
    for (const [name, value] of [
      ['chat_copies_key', chatCopiesKey],
      ['chat_copies_url', 'http://functions:9000/odp-managed'],
    ]) {
      const { rows: [current] } = await db.query(
        'select id, decrypted_secret from vault.decrypted_secrets where name = $1', [name],
      )
      if (!current) await db.query('select vault.create_secret($1, $2)', [value, name])
      else if (current.decrypted_secret !== value) await db.query('select vault.update_secret($1, $2)', [current.id, value])
    }
    await db.query("select cron.schedule('chat-copies', '* * * * *', 'select private.run_chat_copies()')")
    await db.query('commit')
  } catch (error) {
    await db.query('rollback').catch(() => {})
    throw error
  } finally {
    await db.end()
  }
}

try {
  if (!connectionString) throw new Error('DATABASE_URL is not set.')
  await migrate({
    connectionString,
    apiPublicUrl: process.env.API_PUBLIC_URL,
    storagePublicUrl: process.env.STORAGE_PUBLIC_URL,
    log: console.log,
  })
} catch (error) {
  console.error(error.message)
  process.exit(1)
}

try {
  await configureApp()
} catch (error) {
  // set_own_app answers with a plain sentence of its own (P0001), which names no secret.
  console.error(`The app's own settings could not be saved: ${error.code === 'P0001' ? error.message : error.code ?? 'database error'}`)
  process.exit(1)
}

if (chatCopiesKey) {
  try {
    await configureChatCopies()
  } catch (error) {
    console.error(`The chat copy job could not be configured (${error.code ?? 'database error'}).`)
    process.exit(1)
  }
}
