export const collectorDiagnosticsEnv = 'CS_MANAGED_FIXTURE_DIAGNOSTICS'

export const collectorStates = {
  missing: 'container missing',
  incomplete: 'incomplete',
  complete: 'complete',
}

export function formatCollectorStatus(id, { kong, functions }) {
  return `Owner-session collector ${id}: Kong ${kong}; functions ${functions}`
}

export function readCollectorStatus(stderr, id) {
  const field = '([^;\\r\\n]+)'
  const match = id && new RegExp(`^${formatCollectorStatus(id, { kong: field, functions: field })}$`, 'm').exec(stderr)
  const known = Object.values(collectorStates)
  return {
    kong: known.includes(match?.[1]) ? match[1] : 'unavailable',
    functions: known.includes(match?.[2]) ? match[2] : 'unavailable',
  }
}
