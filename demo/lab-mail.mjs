// The lab's mail catcher: a tiny SMTP server that keeps every message in memory, for the homes' mail setting
// (smtp://mail.odp.test:2525). The chat proof reads the emailed sign-in codes from it, and `--keep` shows them on
// a page so a person trying the apps in a browser can read the code a home "mailed". It is not a mail server:
// nothing is delivered anywhere and nothing is written to disk.
//
//   import { startMailCatcher } from './lab-mail.mjs'   // inside a scenario
//   node demo/lab-mail.mjs                               // SMTP on 2525 and a page on 8025 (the kept demo)
import http from 'node:http'
import net from 'node:net'
import { pathToFileURL } from 'node:url'

const CODE = /\b([A-Z0-9]{5}-[A-Z0-9]{5})\b/
// An app's own login (GoTrue) mails a six-digit code in the words of /template/code below.
const APP_CODE = /sign-in code is (\d{6})\b/

function codeIn(raw) {
  const flat = raw.replace(/=\r\n/g, '')
  const direct = CODE.exec(flat) ?? APP_CODE.exec(flat)
  if (direct) return direct[1]
  for (const block of raw.match(/[A-Za-z0-9+/=\r\n]{80,}/g) ?? []) {
    const text = Buffer.from(block.replace(/\s/g, ''), 'base64').toString('utf8')
    const decoded = CODE.exec(text) ?? APP_CODE.exec(text)
    if (decoded) return decoded[1]
  }
  return null
}

export function startMailCatcher({ port = 2525, host = '0.0.0.0' } = {}) {
  const mailbox = []
  const server = net.createServer(socket => {
    let mode = 'commands'
    let buffer = ''
    let to = []
    const send = line => socket.write(`${line}\r\n`)
    send('220 mail.odp.test ESMTP lab mail catcher')
    socket.on('error', () => {})
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1')
      for (;;) {
        if (mode === 'data') {
          const end = buffer.indexOf('\r\n.\r\n')
          if (end < 0) return
          const raw = buffer.slice(0, end)
          buffer = buffer.slice(end + 5)
          mode = 'commands'
          mailbox.push({ to, code: codeIn(raw), subject: /^Subject: (.*)$/mi.exec(raw)?.[1] ?? '', at: Date.now() })
          send('250 queued')
          continue
        }
        const newline = buffer.indexOf('\r\n')
        if (newline < 0) return
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 2)
        const verb = line.slice(0, 4).toUpperCase()
        if (verb === 'MAIL') { to = []; send('250 ok') }
        else if (verb === 'RCPT') { to.push(line.toLowerCase()); send('250 ok') }
        else if (verb === 'DATA') { mode = 'data'; send('354 end with a single dot') }
        else if (verb === 'QUIT') { send('221 bye'); socket.end() }
        else send('250 ok')
      }
    })
  })
  const listening = new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))
  /** The newest code mailed to this address after `since` (a time in ms), waiting up to `timeout` ms for it. */
  async function codeFor(address, { since = 0, timeout = 30_000 } = {}) {
    const wanted = address.toLowerCase()
    const deadline = Date.now() + timeout
    for (;;) {
      const mail = mailbox.findLast(item => item.at >= since && item.code && item.to.some(line => line.includes(wanted)))
      if (mail) return mail.code
      if (Date.now() > deadline) throw new Error(`No sign-in code was mailed to ${address} within ${timeout / 1000} seconds`)
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  return { server, mailbox, listening, codeFor, close: () => server.close() }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const catcher = startMailCatcher()
  await catcher.listening
  http.createServer((request, response) => {
    if (request.url === '/template/code') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return response.end('<p>Your sign-in code is {{ .Token }}</p>')
    }
    const rows = catcher.mailbox.slice(-50).reverse().map(item =>
      `<tr><td>${new Date(item.at).toISOString()}</td><td>${item.to.join(' ').replace(/[<>&]/g, '')}</td><td>${item.code ?? ''}</td></tr>`)
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    response.end(`<!doctype html><meta charset=utf-8><meta http-equiv=refresh content=5><title>Lab mail</title>` +
      `<h1>Mail the demo homes sent</h1><p>Invented people only. The newest message is first.</p>` +
      `<table border=1 cellpadding=6><tr><th>Time</th><th>To</th><th>Code</th></tr>${rows.join('')}</table>`)
  }).listen(8025, '0.0.0.0')
}
