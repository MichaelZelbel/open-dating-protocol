import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const [command, ...args] = process.argv.slice(2)
const kongId = 'a'.repeat(12)
const functionsId = 'b'.repeat(12)
if (command === 'ps') {
  console.log(args.includes('label=com.docker.compose.service=kong') ? kongId : functionsId)
} else if (command === 'logs') {
  const { id, time, mode } = JSON.parse(readFileSync(process.env.CS_DOCKER_FIXTURE, 'utf8'))
  const kong = args.at(-1) === kongId
  const first = !existsSync(process.env.CS_DOCKER_FIXTURE + '.read')
  const noise = ('profile-sentinel ' + 'x'.repeat(1024) + '\n').repeat(270)
  if (kong) {
    appendFileSync(process.env.CS_DOCKER_FIXTURE + '.read', '')
    if (mode !== 'delayed' || !first) {
      process.stderr.write(noise + 'x'.repeat(32_768) + '\n')
      process.stderr.write(`${time} 2026/11/28 12:00:00 [notice] 10#0: *12 [kong] [string "lua"]:7 [post-function] cs-check-kong ${id} service 503 while logging request, client: 127.0.0.1\n`)
    }
  } else {
    process.stdout.write(`${time} cs-check-functions ${id} entered\n${time} cs-check-functions ${id} worker 503\n` + noise)
    if (mode === 'interrupted') process.exitCode = 1
  }
}
