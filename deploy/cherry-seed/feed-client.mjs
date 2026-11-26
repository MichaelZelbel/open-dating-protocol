import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

/**
 * Gives the app its read token at the home, on the home's first start only, which is the absence of `markerFile` (the home writes it last). A restart must not write it again:
 * an operator who deleted the row has revoked the app, and the next start would otherwise hand the token back.
 */
export function registerFeedClient({ dbFile, appId, token, markerFile }) {
  if (fs.existsSync(markerFile)) return
  const db = new DatabaseSync(dbFile)
  try {
    db.prepare('INSERT OR IGNORE INTO feed_clients (id, token_hash) VALUES (?, ?)')
      .run(appId, createHash('sha256').update(token).digest('hex'))
  } finally {
    db.close()
  }
}
