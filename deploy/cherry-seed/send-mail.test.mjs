import assert from 'node:assert/strict'
import test from 'node:test'
import { mailAccount, message, sendDue } from './send-mail.mjs'

const from = { name: "Tom & Ida's Walks", address: 'no-reply@walks.example.org' }
const mail = (id, attempts = 1) => ({ id, to_address: `person-${id}@example.org`, subject: `Subject ${id}`, html: '<p>Hi</p>', body: 'Hi', attempts, created_at: '2026-12-29T00:00:00Z' })

/** The outbox as send-mail.mjs talks to it: the rows that are due, and what is left afterwards. */
function outbox(rows) {
  const left = new Map(rows.map((row) => [row.id, { ...row }]))
  return {
    left,
    query: async (text, values) => {
      if (text.startsWith('select * from private.take_mails')) return { rows: [...left.values()].slice(0, values[0]) }
      if (text.startsWith('delete') && text.includes('id = $1')) left.delete(values[0])
      else if (text.startsWith('delete')) {
        const old = [...left.values()].filter((row) => Date.parse(row.created_at) < Date.now() - values[0] * 86_400_000 && row.attempts >= values[1])
        for (const row of old) left.delete(row.id)
        return { rows: old }
      } else if (text.startsWith('update')) left.get(values[0]).last_error = values[1]
      return { rows: [] }
    },
  }
}

test('a mail is removed once the mail server took it, and names this app as the sender', async () => {
  const box = outbox([mail(1), mail(2)])
  const sent = []
  assert.equal(await sendDue({ query: box.query, send: async (item) => sent.push(item), from, log: assert.fail }), 2)
  assert.equal(box.left.size, 0)
  assert.deepEqual(sent[0].from, from)
  assert.deepEqual(sent.map((item) => item.to.address), ['person-1@example.org', 'person-2@example.org'])
})

test('a mail that fails stays, the next one is still sent, and the log holds no address or text', async () => {
  const box = outbox([mail(1), mail(2)])
  const lines = []
  await sendDue({
    query: box.query, from, log: (line) => lines.push(line),
    send: async (item) => { if (item.to.address.startsWith('person-1')) throw Object.assign(new Error('person-1@example.org: greylisted'), { responseCode: 451 }) },
  })
  assert.deepEqual([...box.left.keys()], [1])
  assert.equal(box.left.get(1).last_error, '451')
  assert.equal(lines.length, 1)
  assert.doesNotMatch(lines[0], /@|Subject|Hi/)
})

test('only an address that does not exist is given up early, after ten tries', async () => {
  const refuse = (response, command) => async () => { throw Object.assign(new Error('no'), { responseCode: Number(response.slice(0, 3)), response, command }) }
  for (const [attempts, response, command, left] of [
    [9, '550 5.1.1 User unknown', 'RCPT TO', 1], [10, '550 5.1.1 User unknown', 'RCPT TO', 0], [10, '550-5.1.1 No such user', 'RCPT TO', 0],
    // a full mailbox, a refused relay, a sender address the server does not like, and trouble that is not about the recipient
    [30, '552 5.2.2 Mailbox full', 'RCPT TO', 1], [30, '552 Mailbox full', 'RCPT TO', 1], [30, '550 5.7.1 Relaying denied', 'RCPT TO', 1],
    [30, '553 5.1.8 Sender address rejected', 'RCPT TO', 1], [30, '535 5.7.8 Wrong password', 'AUTH PLAIN', 1], [30, '554 5.1.1 Rejected', 'DATA', 1],
  ]) {
    const box = outbox([{ ...mail(1, attempts), created_at: new Date().toISOString() }])
    await sendDue({ query: box.query, send: refuse(response, command), from, log: () => {} })
    assert.equal(box.left.size, left, `${response} ${command}, try ${attempts}`)
  }
})

test('after two weeks a mail is removed only when it was tried often enough, not when the job was off', async () => {
  const old = (id, attempts) => ({ ...mail(id, attempts), created_at: '2026-01-01T00:00:00Z' })
  // more mails than one round takes: the job was off for weeks, and those after the twentieth wait their turn
  const box = outbox([...Array.from({ length: 21 }, (_, index) => old(index + 1, 0)), old(22, 40)])
  const lines = []
  await sendDue({ query: box.query, send: async () => {}, from, log: (line) => lines.push(line) })
  assert.deepEqual([...box.left.keys()], [21])
  assert.match(lines.join(), /^1 mail\(s\) could not be sent for 14 days and were removed: 22$/)
})

test('trying a mail again keeps its Message-ID', () => {
  assert.equal(message(mail(7), from).messageId, message(mail(7, 4), from).messageId)
  assert.notEqual(message(mail(7), from).messageId, message(mail(8), from).messageId)
})

test('the password only travels encrypted', () => {
  const account = (port, user) => mailAccount({ SMTP_HOST: 'smtp.example.org', SMTP_PORT: port, SMTP_USER: user, SMTP_PASS: 'x' })
  assert.equal(account('465', 'u').secure, true)
  assert.deepEqual([account('587', 'u').secure, account('587', 'u').requireTLS], [false, true])
  assert.equal(account('25', '').auth, undefined)
})
