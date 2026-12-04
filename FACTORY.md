# Factory operations

This application runs on a pinned Archon SDLC source. See
[factory/MIGRATION.md](factory/MIGRATION.md) for installing and upgrading it.

Shared workflow gates own every decision. Inspect a run's identity and status
before responding to a declared gate.

Project runtime scenarios: `harness/END-TO-END.md`.
Holdout scenarios: `.factory/holdout/HOLDOUT.md`, fenced by `.factory/hooks/holdout_fence.py`
(only the holdout-writer and holdout-verifier subagents may read it).
Ordinary checks: `python harness/ci.py`.

Record this application's tested source SHA, candidate, run IDs, coverage,
fresh-environment evidence and open integration limits here after testing.

Holdout agents on Codex: this factory's manager runs on Codex, which cannot run the workflow's inline
`holdout-verifier` and `holdout-writer` agents, so it runs `godspeed-forge holdout verify` and
`godspeed-forge holdout write` (`--scenarios <the holdout input> --brief-file <dispatch text>`, see
`factory/WORKFLOW_POLICY.md` of the Forge), never `claude`. The scenarios are read only by the Codex process
that command starts. If it exits with 3 (Codex has reported its usage limit), report the scenarios as not
run, never as passed, and never fall back to Claude.

Hidden scenarios run once per release candidate: laps never get the `holdout` input, and the manager runs
the scenarios only on the commit its `holdout_run` input names (a full commit SHA; `none` means run none this
pass, and it never re-runs a commit it was handed before). `godspeed-forge holdout verify` takes that commit
as `--commit <holdout_run>` and refuses a second run of the same scenarios on the same commit (exit 4). If the
shared setup every scenario needs fails (building or starting the app, the browser, a fixture or a login),
stop at once and report every remaining scenario INCOMPLETE with that one cause. To have a commit checked,
run `python factory/consumer.py holdouts request <ref>`.
