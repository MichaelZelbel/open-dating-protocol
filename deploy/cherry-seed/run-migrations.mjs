import pg from 'pg'
import { migrate } from './migrate-local.mjs'

const connectionString = process.env.DATABASE_URL
const chatCopiesKey = process.env.CHERRY_SEED_CHAT_COPIES_KEY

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

if (chatCopiesKey) {
  try {
    await configureChatCopies()
  } catch (error) {
    console.error(`The chat copy job could not be configured (${error.code ?? 'database error'}).`)
    process.exit(1)
  }
}
