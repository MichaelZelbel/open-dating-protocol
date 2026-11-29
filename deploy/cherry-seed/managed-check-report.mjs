export function describeKongMismatch({ stdout, stderr }, prefix, time, { status, signature, gateway, functions }) {
  const line = stdout.split(/\r?\n/).find((line) => line.startsWith(prefix))
  const fields = [
    ['owner-session time', `${prefix} \\(owner-session at ${time}`],
    ['HTTP status', `HTTP ${status}`],
    ['signature', `signature=${signature}`],
    ['request ID', 'request-id=[a-f0-9]{32}'],
    ['origin', 'origin=Kong'],
    ['Kong evidence', `Kong=\\[${time} ${gateway}\\]`],
    ['functions evidence', `functions=\\[${functions.replaceAll('TIME', time)}\\]\\)`],
  ]
  const parts = line?.split('; ') ?? []
  const mismatch = fields.findIndex(([, pattern], index) => !new RegExp(`^${pattern}$`).test(parts[index] ?? ''))
  const firstMismatch = !line ? 'formatted FAIL line'
    : mismatch !== -1 ? fields[mismatch][0] : 'line ending'
  const marker = /; request-id=([a-f0-9]{32});/.exec(line)?.[1]
  const kong = /; Kong=\[([^\]]*)\]/.exec(line)?.[1]
  const events = kong?.split(', ').filter((event) => event !== 'evidence-unavailable' && event !== 'collection-incomplete')
  const state = 'container missing|incomplete|complete'
  const collection = marker && new RegExp(`^Owner-session collector ${marker}: Kong (${state}); functions (${state})$`, 'm').exec(stderr)
  return [
    line ?? 'Formatted FAIL line absent',
    `First mismatch: ${firstMismatch}`,
    marker ? `Kong events for ${marker}: ${events?.join(', ') || 'absent'}` : 'Kong events unavailable without a valid request ID',
    `In-window collector status: Kong ${collection?.[1] ?? 'unavailable'}; functions ${collection?.[2] ?? 'unavailable'}`,
  ].join('\n')
}
