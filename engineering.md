See [factory workflow policy](factory/WORKFLOW_POLICY.md) for factory-specific shared-workflow requirements.

# How Open Dating Protocol is built

`README.md` says what the repository holds, `spec/PROTOCOL.md` the protocol, `docs/` and the
`README.md` next to each part how it runs. Read them first; this file adds only what the factory needs.

- **Checks:** `python harness/ci.py` (it runs `harness/checks.sh`, which holds the same checks as
  `.github/workflows/check.yml`: syntax of every installer and script, the JSON files, the Lexicon
  build, the node tests and the Python tests). A change comes with the tests that prove it, next to the
  code (`*.test.mjs`) or in `tests/`.
- **There is no GitHub check for the factory.** The repository is private on a free plan, so GitHub
  offers no branch rules. The factory's own checks are the gate. Never change `.github/`.
- **Nothing live.** Never contact `pds.opendatingprotocol.com`, `accounts.opendatingprotocol.com` or any
  other real server, never register an account, client or domain, never publish. Tests and demos run on
  loopback or on the demo's internal Docker network (`harness/RUNTIME.md`).
- **The protocol is published.** `spec/**` and `lexicons/**` are protected paths; a change to them needs
  a decision by the owner.
- **Cherry Seed arrives by export.** `apps/cherry-seed/**` is protected; the factory builds beside it
  (start script, Compose file, docs, checks), never in it.
- **No secrets in files.** Lab and demo values are generated at run time and never committed.
- **Commits** say in plain words what changed and why.
