import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const lines = fs.readFileSync(new URL('./compose.yaml', import.meta.url), 'utf8').split('\n').filter((line) => !line.trim().startsWith('#'))
// Built here, from pinned sources: the app and migrator from their Dockerfiles (base images by digest), the
// lab PLC from a pinned did-method-plc commit by up.sh.
const BUILT = /^(cherry-seed-(app|migrate):\$\{CS_APP_IMAGE_TAG:-local\}|odp-plc-lab:[0-9a-f]{7})$/

test('every image is pinned by digest, or built here from pinned sources', () => {
  const images = lines.flatMap((line) => /^\s*image:\s*(?:&\S+\s+)?([^\s*]\S*)/.exec(line)?.slice(1) ?? [])
  assert.ok(images.length >= 10)
  for (const image of images) assert.ok(/@sha256:[0-9a-f]{64}$/.test(image) || BUILT.test(image), `${image} is not pinned`)
  const contexts = lines.filter((line) => line.includes('docker-image://'))
  assert.ok(contexts.length > 0)
  for (const line of contexts) assert.match(line, /@sha256:[0-9a-f]{64}/, line)
  assert.ok(!lines.some((line) => /:latest\b/.test(line)))
})

test('every published port is bound to 127.0.0.1', () => {
  const ports = []
  lines.forEach((line, index) => {
    if (line.trim() !== 'ports:') return
    for (const next of lines.slice(index + 1)) {
      if (!next.trim().startsWith('- ')) break
      ports.push(next.trim().slice(2))
    }
  })
  assert.equal(ports.length, 2)
  for (const port of ports) assert.match(port, /^127\.0\.0\.1:/, port)
})
