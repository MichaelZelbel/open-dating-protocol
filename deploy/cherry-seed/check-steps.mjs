// Helpers of check.mjs: a step that touches both test accounts runs for each of them even when the first
// one fails, and clean-up tries every account even when one removal fails, so one failure never hides
// the other result or leaves a test account behind.

const firstLine = (error) => String(error?.message ?? error).split('\n')[0]

/**
 * Runs `step(person)` for every person, whatever happened to the one before, and returns the failures as
 * [{ name, first, why }], empty when all passed. `first` marks the first person, whose failure keeps the plain
 * label of the check.
 */
export async function forEveryone(people, step) {
  const failures = []
  for (const [index, person] of people.entries()) {
    try {
      const why = await step(person)
      if (why) failures.push({ name: person.name, first: index === 0, why })
    } catch (error) {
      failures.push({ name: person.name, first: index === 0, why: firstLine(error) })
    }
  }
  return failures
}

/** Calls `remove(id)` for every id; returns undefined, or what failed for the ids that could not be removed. */
export async function removeAll(ids, remove) {
  const failures = []
  for (const id of ids) {
    try {
      await remove(id)
    } catch (error) {
      failures.push(`${id}: ${firstLine(error)}`)
    }
  }
  return failures.length === 0 ? undefined : `could not remove ${failures.join('; ')}`
}
