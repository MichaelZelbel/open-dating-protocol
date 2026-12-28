# Merge queue policy: Open Dating Protocol

This adds to the SDLC pack's default merge policy.

## The factory's own checks are the gate

Since 19 December 2026 the repository is public, and GitHub requires its own check (`required`) before a
merge into main. The factory does not rely on it:
`harness/harness.config.json` says `required_checks: none`; the factory's own checks on its machine are
the gate (`.github/workflows/check.yml` runs the same checks on GitHub for people, and is not what a
merge waits for). A missing GitHub check is never a reason to hold a pull request.

## A pull request of an approved release is merged without asking

The maintainer hears only decisions that are his. Publishing a release is his own go, decided in
godspeed-dev and unchanged by this section. Merging a pull request that belongs to a release he has
already approved is not a new decision, and the queue does not ask it.

- A pull request whose linked issue's body names a release directory
  `releases/open-dating-protocol-<round>-<slug>` whose plan is approved is merged without asking once the
  default's gate and its "Before a merge" rules are met. Its size label does not matter.
- To decide it, take the default's "Unclear" reasons that apply to the pull request and set aside
  exactly two: "Large changes", and "Partial work" for being one part of that release's plan. If no
  reason is left, the pull request is `clear`. If any reason is left, the queue asks, as the default
  says.
- Every other pull request keeps the pack's default.
- Reason: the same rule the Godspeed product has carried since 2 November 2026, when two pull
  requests of an approved release sat unmerged for hours because the queue asked about each.

## The protocol and Cherry Seed are protected

`spec/**`, `lexicons/**` (the published protocol) and `apps/cherry-seed/**` (changed only by the owner's
exports) are protected paths: a pull request that touches them is held for the owner.
