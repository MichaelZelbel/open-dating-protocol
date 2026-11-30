import { setTimeout as delay } from 'node:timers/promises'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const [command, ...args] = process.argv.slice(2)
const kongId = 'a'.repeat(12)
const functionsId = 'b'.repeat(12)
const fixture = process.env.CS_DOCKER_FIXTURE
const { id, time, mode, target = 'functions' } = JSON.parse(readFileSync(fixture, 'utf8'))
if (command === 'ps') {
  const kong = args.includes('label=com.docker.compose.service=kong')
  const service = kong ? 'kong' : 'functions'
  if (service === target && mode === 'failed-lookup') {
    console.error('profile-sentinel')
    process.exitCode = 1
  } else if (service === target && mode === 'ambiguous-lookup') {
    console.log(kongId + '\n' + functionsId)
  } else if (mode !== `missing-${service}` && (kong || (target !== 'kong' && mode !== 'child'))) {
    console.log(kong ? kongId : functionsId)
  }
} else if (command === 'logs' && ['missing-kong', 'missing-functions'].includes(mode)) {
  appendFileSync(fixture + '.empty-read', 'complete\n')
} else if (command === 'logs') {
  const kong = args.at(-1) === kongId
  const noise = ('profile-sentinel ' + 'x'.repeat(1024) + '\n').repeat(270)
  const stage = mode === 'child' || target === 'kong' ? 'exit' : 'service'
  const kongLine = (at) =>
    `${at} 2026/11/28 12:00:00 [notice] 10#0: *12 [kong] [string "lua"]:7 [post-function] cs-check-kong ${id} ${stage} 503 while logging request, client: 127.0.0.1\n`
  if (kong) {
    const read = fixture + '.kong'
    const withheld = mode === 'delayed' && !existsSync(read)
    appendFileSync(read, withheld ? 'withheld\n' : 'emitted\n')
    if (!withheld) {
      process.stderr.write(noise + 'x'.repeat(32_768) + '\n')
      process.stderr.write(kongLine(time))
    }
    if (target === 'kong') {
      if (mode === 'interrupted') process.exitCode = 1
      if (mode === 'overflow') {
        for (let index = 0; index < 16; index++) {
          process.stderr.write(kongLine(time.replace('789Z', String(100 + index) + 'Z')))
        }
      }
      if (mode === 'stall') await delay(3_500)
    }
  } else {
    process.stdout.write(`${time} cs-check-functions ${id} entered\n${time} cs-check-functions ${id} worker 503\n` + noise)
    const read = fixture + '.functions'
    if (mode === 'replay' && !existsSync(read)) {
      appendFileSync(read, 'interrupted\n')
      process.exitCode = 1
    } else if (mode === 'replay') {
      appendFileSync(read, 'complete\n')
    }
    if (mode === 'interrupted') process.exitCode = 1
    if (mode === 'overflow') {
      for (let index = 0; index < 15; index++) {
        process.stdout.write(`${time.replace('789Z', String(100 + index) + 'Z')} cs-check-functions ${id} entered\n`)
      }
      process.stdout.write(`${time} cs-check-functions ${id} dispatch-error\n`)
    }
    if (mode === 'stall') {
      await delay(3_500)
      process.stdout.write(`${time} cs-check-functions ${id} dispatch-error\n`)
    }
  }
}
