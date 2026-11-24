# Build queue policy: Open Dating Protocol

This adds to the SDLC pack's default build policy.

## A pull request gets at most two review rounds

From the third round on, only a finding that shows a real defect blocks: wrong behaviour a user of an
installer, a demo or the app would hit, a broken or weakened check, a security or privacy problem, or an
unmet item of the issue's acceptance. Everything else (more tests or coverage, wording, extra
hardening, robustness beyond the contract, style) is written into the pull request as a note and
does not block. The item is Done when the review has no such real defect and the checks in
`harness/harness.config.json` pass.

- The build queue does not start a third correction round for findings that are not real defects,
  and does not ask a person about them.
- A real defect found in round three or later is fixed in one round, then this rule applies again.
- Reason: the same rule the Godspeed product has carried since 8 November 2026, after reviews kept
  adding requirements round after round and nothing merged for hours.

## Nothing live is touched from a lap

No lap contacts `pds.opendatingprotocol.com`, `accounts.opendatingprotocol.com` or any other live
server, publishes anything, registers an account, a client or a domain, or sets a secret
(`engineering.md`). Installers are checked with their `--help`, `bash -n` and the repository's tests, and
the demo runs only on its own internal Docker network.
