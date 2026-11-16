// Space membership belongs to a DID. Verified client accounts are separate grants.
export function membershipStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS memberships (
    did TEXT PRIMARY KEY, admitted_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active'
  );
  CREATE TABLE IF NOT EXISTS admission_grants (
    sub TEXT PRIMARY KEY, did TEXT NOT NULL, verified_at INTEGER NOT NULL,
    FOREIGN KEY(did) REFERENCES memberships(did)
  );
  CREATE INDEX IF NOT EXISTS admission_grants_did ON admission_grants(did);`)

  // The first deployment stored one partner subject per DID. Preserve those
  // subjects and suspension state without changing the running authority.
  const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='admissions'").get()
  if (legacy) {
    if (!db.prepare('PRAGMA table_info(admissions)').all().some(column => column.name === 'status')) {
      db.exec("ALTER TABLE admissions ADD COLUMN status TEXT NOT NULL DEFAULT 'active'")
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`INSERT OR IGNORE INTO memberships(did,admitted_at,status)
        SELECT did,admitted_at,status FROM admissions;
        INSERT OR IGNORE INTO admission_grants(sub,did,verified_at)
        SELECT sub,did,admitted_at FROM admissions;`)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  const getGrant = db.prepare('SELECT did FROM admission_grants WHERE sub=?')
  const getMember = db.prepare('SELECT did,status FROM memberships WHERE did=?')
  const setMember = db.prepare(`INSERT INTO memberships(did,admitted_at,status) VALUES (?,?,'active')
    ON CONFLICT(did) DO UPDATE SET admitted_at=excluded.admitted_at,status='active'
    WHERE memberships.status!='suspended'`)
  const setGrant = db.prepare(`INSERT INTO admission_grants(sub,did,verified_at) VALUES (?,?,?)
    ON CONFLICT(sub) DO UPDATE SET verified_at=excluded.verified_at
    WHERE admission_grants.did=excluded.did`)
  const withdraw = db.prepare("UPDATE memberships SET status='withdrawn' WHERE did=? AND status='active'")
  return {
    getGrant: sub => getGrant.get(sub),
    getMember: did => getMember.get(did),
    admit(sub, did, now) {
      if (setMember.run(did, now).changes !== 1) throw Error('Suspended DID cannot be admitted')
      if (setGrant.run(sub, did, now).changes !== 1) throw Error('Client subject belongs to another DID')
    },
    withdraw: did => withdraw.run(did).changes,
  }
}
