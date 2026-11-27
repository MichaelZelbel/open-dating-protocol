// Makes the PDS fetch an app's client metadata afresh on every authorizeSpaceSync call, so an app whose
// metadata no longer resolves (it was removed from the home's partners file) is refused at once instead of
// when the PDS's one-hour cache expires. Fails unless the target text occurs exactly once.
import fs from 'node:fs'

const file = process.argv[2]
const from = '.get(clientId)\n            .catch(invalid(`Could not resolve client metadata'
const to = '.get(clientId, { noCache: true })\n            .catch(invalid(`Could not resolve client metadata'
const source = fs.readFileSync(file, 'utf8')
if (source.split(from).length !== 2) {
  console.error(`patch target not found exactly once in ${file}`)
  process.exit(1)
}
fs.writeFileSync(file, source.replace(from, to))
