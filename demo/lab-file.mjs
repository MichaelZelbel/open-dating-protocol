#!/usr/bin/env node
// Writes ~/.odp-try/lab.json (or $ODP_TRY_FILE) for the kept chat lab: where its edge listens, the hash of its certificate's key,
// the folder of the sheet, and where to run the lab's own commands. demo/try-open.ps1 and demo/try-prepare.mjs, which run on the
// owner's PC, read it over ssh; the lab writes it at every start, so a new key after a restart never has to be copied by hand.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { keptLab } from './chats-people.mjs'

const lab = keptLab()
const file = process.env.ODP_TRY_FILE || path.join(os.homedir(), '.odp-try', 'lab.json')
fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
const info = {
  edge: `${lab.edgeBind}:${lab.edgePort}`, bind: lab.edgeBind, port: Number(lab.edgePort), spki: lab.spki,
  sheetDir: lab.sheetDir, clone: path.resolve(import.meta.dirname, '..'),
  stateHome: process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'),
  apps: { first: { slug: lab.first.slug, name: lab.first.name }, second: { slug: lab.second.slug, name: lab.second.name } },
  startedAt: new Date().toISOString(),
}
fs.writeFileSync(file, JSON.stringify(info, null, 2), { mode: 0o600 })
console.log(`  the lab file: ${file}`)
