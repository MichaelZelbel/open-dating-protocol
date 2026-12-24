#!/usr/bin/env node
// `bash demo/chats-run.sh --prepare`: with the chat lab kept (`bash demo/chats-run.sh --keep`), makes three chats in Cherry Seed
// for a person to try by hand and writes the sheet they read: people.json (who is who) and index.html (the sheet, in simple German)
// into the folder the lab's edge shows at https://start.odp.test. Prints the one Windows command that opens a separate Chrome with
// four tabs (the mail page, both apps and the sheet). Everything is invented. Run it once per kept lab (names carry a short tag).
// The walk (demo/chats-walk.mjs, step h) calls `prepare()` and then follows the sheet's steps with a browser.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { blockInApp, chatInApp, joinApp, keptLab, person, waitForCopies } from './chats-people.mjs'

const PASSWORD = 'Probe-1234'   // the password a person chooses at the home: short, typed by hand without trouble

/** Makes the three chats, writes the sheet, and returns { pairs, command }. */
export async function prepare(lab = keptLab(), { uniqueNames = false } = {}) {
  const { first: cherry, second: walks } = lab
  const tag = Date.now().toString(36).slice(-5)
  // the walk runs again and again in one lab: it asks for names of their own, so a blocked person is found by name; the owner's sheet has plain names
  const nm = name => (uniqueNames ? `${name}${tag.replace(/\d/g, digit => 'abcdefghij'[digit]).slice(-4)}` : name)
  const pairs = [
    { key: 'A', title: 'Ein Chat, der weitergeht', people: [person('Lena', nm('Lena'), tag, `${nm('Lena')} likes harbour walks`), person('Pim', nm('Pim'), tag, `${nm('Pim')} likes long bike rides`)],
      lines: ['Hello Pim, I liked your bike ride photo', 'Hello Lena, thank you, nice to meet you', 'Shall we meet at the harbour on Saturday?', 'Yes, ten o clock is good for me.'] },
    { key: 'B', title: 'Ein Chat, den man nur lesen kann', people: [person('Rosa', nm('Rosa'), tag, `${nm('Rosa')} likes quiet museums`), person('Sven', nm('Sven'), tag, `${nm('Sven')} likes street food`)],
      lines: ['Hello Sven, I like street food too', 'Hello Rosa, nice to meet you', 'Which museum is your favourite?'] },
    { key: 'C', title: 'Ein Chat mit einer Sperre', people: [person('Tara', nm('Tara'), tag, `${nm('Tara')} likes sailing weekends`), person('Uwe', nm('Uwe'), tag, `${nm('Uwe')} likes board games`)],
      lines: ['Hello Uwe, I saw you like board games', 'Hello Tara, yes, every Friday', 'Do you play Carcassonne?'], block: true },
    { key: 'D', title: 'Eine Anmeldung zum Selbermachen', people: [person('Nora', nm('Nora'), tag, `${nm('Nora')} likes folk dancing`), person('Olle', nm('Olle'), tag, `${nm('Olle')} likes sourdough baking`)],
      lines: ['Hello Olle, I saw you bake sourdough', 'Hello Nora, yes, every Sunday'] },
  ]
  for (const pair of pairs) {
    const [one, two] = pair.people
    for (const who of pair.people) await joinApp(cherry, who)
    await chatInApp(cherry, one, two, pair.lines)
    await waitForCopies(cherry, pair.people, pair.lines.length)
    if (pair.block) { await blockInApp(cherry, one, two); await waitForCopies(cherry, pair.people, pair.lines.length, { blocker: one }) }
  }
  const command = windowsCommand(lab)
  fs.writeFileSync(path.join(lab.sheetDir, 'people.json'), JSON.stringify({ password: PASSWORD, apps: [cherry.name, walks.name], pairs: pairs.map(({ key, people, lines, block }) => ({ key, block: Boolean(block), lines, people: people.map(({ name, email }) => ({ name, email })) })) }, null, 2))
  fs.writeFileSync(path.join(lab.sheetDir, 'index.html'), sheet(lab, pairs))
  return { pairs, command, password: PASSWORD }
}

/** The one command for his Windows PC: a Chrome of its own (own folder, nothing installed or trusted), the host mapping, the lab certificate's key. */
export function windowsCommand(lab) {
  const where = `${lab.edgeBind}:${lab.edgePort}`
  const rules = `MAP *.odp.test ${where}, MAP *.odp.lab ${where}, MAP plc.directory ${where}`
  return [
    '$c = @("$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe", "${env:ProgramFiles(x86)}\\Google\\Chrome\\Application\\chrome.exe", "$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1;',
    `& $c "--user-data-dir=$env:LOCALAPPDATA\\odp-lab-chrome" --no-first-run --no-default-browser-check "--host-resolver-rules=${rules}" "--ignore-certificate-errors-spki-list=${lab.spki}"`,
    `https://mail.odp.test https://${lab.first.slug}.odp.lab https://${lab.second.slug}.odp.lab https://start.odp.test`,
  ].join(' ')
}

const esc = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function sheet(lab, pairs) {
  const cherry = lab.first.name, walks = lab.second.name
  const [a, b, c, d] = pairs
  const signIn = who => `
    <ol class="steps">
      <li>Im Fenster von ${esc(who)} (ein Cookie-Hinweis unten: klicke <b>Just the essentials</b>): klicke oben auf <b>Sign in</b> und dann auf <b>I already have a dating profile from another app</b>. Schreibe die Adresse <code>${esc(d.people[0].email)}</code> und klicke <b>Email me a code</b>.</li>
      <li>Im Tab <b>Mail</b> (mit F5 neu laden) steht oben eine Zahl aus 6 Ziffern. Schreibe sie in das Feld <b>Code</b> und klicke <b>Sign in</b>. Dann fragt die App nach Vorname und Geburtstag: <b>${esc(who)}</b>, <b>14 3 1990</b>, Haken setzen, <b>Continue</b>.</li>
      <li>Klicke <b>Local home</b>. Auf der Seite „Lab home“ klicke <b>Sign in</b>, dann <b>Forgot?</b>, schreibe wieder die Adresse und klicke <b>Next</b>.</li>
      <li>Im Tab <b>Mail</b> steht ein Code wie <code>ABCDE-FGHIJ</code>. Schreibe ihn in <b>Reset code</b>, als neues Passwort <b>${PASSWORD}</b>, dann <b>Next</b> und <b>Okay</b>. Melde dich mit Adresse und Passwort an und klicke <b>Authorize</b>.</li>
      <li>Zurück in ${esc(walks)} klicke <b>Use this profile on ${esc(walks)}</b>. Dann <b>Chats</b>: Die Seite sagt, dass sie nach alten Chats sucht, und zeigt Noras alten Chat von selbst, sobald sie ihn hat.</li>
    </ol>`
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Probier die Chats aus</title>
<style>body{font:17px/1.55 system-ui,sans-serif;max-width:40rem;margin:1.5rem auto;padding:0 1rem;color:#222}h1{font-size:1.6rem}h2{margin:1.6rem 0 .3rem;font-size:1.2rem}code{background:#f0f0f0;padding:.1rem .35rem;border-radius:4px}p{margin:.4rem 0}.small{color:#555;font-size:.95rem}.steps li{margin:.4rem 0}</style></head><body>
<h1>Probier die Chats aus</h1>
<p>Alle Personen sind erfunden und schon angemeldet. Du musst nur schauen und schreiben. Der Name der Person steht oben rechts auf der Seite. Die Schritte 1 bis 3 dauern zusammen etwa fünf Minuten.</p>

<h2>Schritt 1: Lena und Pim</h2>
<p>Zwei Fenster, Lena links, Pim rechts. Beide haben in ${esc(cherry)} geschrieben und sind jetzt in ${esc(walks)}. Der Chat ist offen: du siehst die alten Nachrichten und den Satz „Now on ${esc(walks)}. You can write to each other again.“</p>
<p>Schreibe als Lena einen Satz und drücke Enter. Nach ein paar Sekunden steht er bei Pim. Antworte als Pim.</p>

<h2>Schritt 2: Rosa</h2>
<p>Rosa ist in ${esc(walks)} angemeldet, Sven nicht. Ihr Chat zeigt keinen Namen („Someone from ${esc(cherry)}“) und hat kein Schreibfeld: sie kann ihn nur lesen. Er bleibt so, bis Sven auch kommt. Du findest ihn auch oben unter <b>Chats</b>, im Bereich „Earlier chats, only to read“.</p>

<h2>Schritt 3: Tara und Uwe</h2>
<p>Tara hat Uwe in ${esc(cherry)} gesperrt. Zwei Fenster, beide auf <b>Browse</b>. Suche Uwe in Taras Fenster und Tara in Uwes Fenster: du findest sie nicht, und unter <b>Chats</b> gibt es keinen Chat zum Schreiben.</p>

<h2>Schritt 4 (freiwillig): Nora meldet sich selbst an</h2>
<p>Nora ist nur in ${esc(cherry)} angemeldet, in ${esc(walks)} noch nicht. Hier siehst du die Anmeldung selbst. Noras Fenster hat zwei Tabs: die Anmeldung und <b>Mail</b>. Dort erscheinen alle Codes.</p>${signIn('Nora')}
<p class="small">Ein Passwort denkst du dir nur auf der Seite „Lab home“ aus. Nimm immer <b>${PASSWORD}</b>.</p>
</body></html>
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lab = keptLab()
  const { pairs, command } = await prepare(lab)
  const row = who => `  ${who.name}: ${who.email}`
  console.log(`
THE CHAT LAB, FOUR CHATS TO TRY  (everyone is invented; nothing leaves the server)

${pairs.map(pair => `${pair.key}. ${pair.title}\n${pair.people.map(row).join('\n')}`).join('\n')}
Everyone has the password ${PASSWORD} at the home. Codes appear on https://mail.odp.test.
The people are made and the sheet is written (${path.join(lab.sheetDir, 'index.html')}, shown at https://start.odp.test).
On the owner's PC, node demo/try-prepare.mjs signs them in with headless browsers of their own, and demo/try-open.ps1 opens the windows.
To open a plain Chrome by hand instead, paste this into PowerShell:

${command}

Take down with: bash demo/chats-run.sh --stop
`)
}
