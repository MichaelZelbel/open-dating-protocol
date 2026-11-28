#!/usr/bin/env node
// Lab only. Copies a member's sign-in between the kept demo's three Cherry Seed instances, which each have their own
// auth database: the sign-in (auth user and identity) and the managed account that holds the member's one DID.
// A real deployment has one auth database, so nothing like this exists there. Runs until stopped:
//   node demo/kept-bridge.mjs <compose project of an instance>...
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const INTERVAL_MS = 2000

/**
 * What each instance still needs from the others: a member with a DID is copied to an instance that lacks the sign-in;
 * an instance that has the sign-in but not the managed account gets just the account. An instance that knows the same
 * email under another id is left alone, so no one's sign-in is ever replaced.
 * `states` is `[{ users: [{ id, email }], managed: [{ user_id, did }] }, ...]`; returns `[{ from, to, userId, part }]`,
 * at most one per target and member.
 */
export function copiesNeeded(states) {
  const copies = []
  states.forEach((source, from) => {
    for (const { user_id: userId, did } of source.managed) {
      if (!did) continue
      const email = source.users.find((user) => user.id === userId)?.email
      states.forEach((target, to) => {
        if (to === from || target.managed.some((row) => row.user_id === userId)) return
        if (copies.some((copy) => copy.to === to && copy.userId === userId)) return
        const known = target.users.some((user) => user.id === userId)
        if (!known && email && target.users.some((user) => user.email === email)) return
        copies.push({ from, to, userId, part: known ? 'managed' : 'all' })
      })
    }
  })
  return copies
}

const quoted = (text) => { const tag = `j${randomBytes(6).toString('hex')}`; return `$${tag}$${text}$${tag}$` }

function psql(container, sql) {
  return execFileSync('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '--quiet', '--tuples-only', '--no-align'],
    { input: sql, encoding: 'utf8', maxBuffer: 64 << 20 }).trim()
}

const containerOf = (project) => execFileSync('docker', ['ps', '--quiet', '--filter', `label=com.docker.compose.project=${project}`, '--filter', 'label=com.docker.compose.service=db'], { encoding: 'utf8' }).trim().split('\n')[0]

const readState = (container) => JSON.parse(psql(container, `select jsonb_build_object(
  'users', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'email', email)) from auth.users), '[]'),
  'managed', coalesce((select jsonb_agg(jsonb_build_object('user_id', user_id, 'did', did)) from public.odp_managed_accounts), '[]'));`))

const rowsOf = (container, table, where) => JSON.parse(psql(container, `select coalesce(jsonb_agg(to_jsonb(t)), '[]') from ${table} t where ${where};`))

// Writes the columns a table lets one write (not generated ones), so the copy fits any auth schema version.
const insert = (container, table, row) => psql(container, `
  do ${'$$'} declare cols text; begin
    select string_agg(quote_ident(column_name), ',') into cols from information_schema.columns
      where table_schema || '.' || table_name = '${table}' and is_generated = 'NEVER';
    execute format('insert into ${table} (%1$s) select %1$s from jsonb_populate_record(null::${table}, %2$L::jsonb) on conflict do nothing', cols, ${quoted(JSON.stringify(row))});
  end ${'$$'};`)

function copy(containers, { from, to, userId, part }) {
  const read = (table, where) => rowsOf(containers[from], table, where)
  if (part === 'all') {
    for (const row of read('auth.users', `id = '${userId}'`)) insert(containers[to], 'auth.users', row)
    for (const row of read('auth.identities', `user_id = '${userId}'`)) insert(containers[to], 'auth.identities', row)
  }
  for (const row of read('public.odp_managed_accounts', `user_id = '${userId}' and did is not null`)) insert(containers[to], 'public.odp_managed_accounts', row)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const containers = process.argv.slice(2).map(containerOf)
  if (containers.length < 2 || containers.some((container) => !container)) throw new Error('Each instance needs a running database')
  for (;;) {
    try {
      for (const job of copiesNeeded(containers.map(readState))) {
        copy(containers, job)
        console.log(`copied ${job.part} of ${job.userId} from instance ${job.from} to ${job.to}`)
      }
    } catch (error) { console.error(`bridge round failed: ${error.message}`) }
    await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS))
  }
}
