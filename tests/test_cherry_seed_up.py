import os
import shutil
import socket
import subprocess
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path


SEED = Path(__file__).resolve().parents[1] / 'deploy/cherry-seed'


class CherrySeedUpTests(unittest.TestCase):
    def test_saved_crlf_instance_uses_effective_publications(self):
        docker = shutil.which('docker')
        if not docker or subprocess.run(
                [docker, 'compose', 'version'], capture_output=True, timeout=15).returncode:
            self.skipTest('Docker Compose CLI required for endpoint rendering')
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as held:
            scratch = Path(tmp)

            def reserve():
                listener = held.enter_context(socket.socket())
                listener.bind(('127.0.0.1', 0))
                listener.listen()
                return listener

            saved = [str(reserve().getsockname()[1]) for _ in range(3)]
            effective = [reserve() for _ in range(3)]
            app, api, home = [str(listener.getsockname()[1]) for listener in effective]
            env = {**os.environ, 'XDG_STATE_HOME': tmp,
                   'CS_APP_PORT': app, 'CS_API_PORT': api, 'CS_HOME_PORT': home,
                   'COMPOSE_PROFILES': '', 'REAL_DOCKER': docker}
            for key in ('CS_APP_URL', 'CS_API_URL'):
                env.pop(key, None)
            instance = subprocess.check_output(
                ['node', SEED / 'lib.mjs', 'init', '--name', 'Startup Fixture', '--port', saved[0],
                 '--api-port', saved[1], '--home-port', saved[2], '--with-home', '--app-id', 'fixture-app'],
                text=True, env=env, timeout=15).strip()
            settings = Path(instance) / 'instance.env'
            settings.write_bytes(settings.read_bytes().replace(b'\n', b'\r\n'))

            preload = scratch / 'warmup.mjs'
            preload.write_text('''
import { readFileSync } from 'node:fs'
globalThis.fetch = async (url, { headers }) => {
  const anon = /^ANON_KEY='(.*)'$/m.exec(readFileSync(process.env.CS_STATE_DIR + '/instance.env', 'utf8'))?.[1]
  if (!anon || headers.apikey !== anon || new URL(url).port !== process.env.CS_API_PORT) process.exit(42)
  return { status: 200 }
}
''')
            shim = scratch / 'docker'
            shim.write_text('''#!/usr/bin/env bash
set -eu
case "$1 $2" in
  'compose version') exec "$REAL_DOCKER" "$@" ;;
  'compose --progress')
    [[ " $* " == *' --project-name cherry-seed-startup-fixture '* ]]
    [[ " $* " == *' --profile home '* ]]
    case " $* " in
      *' config '*) exec "$REAL_DOCKER" "$@" ;;
      *' ps --quiet functions '*) echo fixture-functions ;;
      *' exec -T home '*) echo '{"spaceUri":"at://did:plc:fixture/example/space"}' ;;
      *' up '*|*' build '*)
        [[ "$CS_APP_URL" == "http://localhost:$CS_APP_PORT" ]]
        [[ "$CS_API_URL" == "http://api.startup-fixture.localhost:$CS_API_PORT" ]]
        ;;
      *' ps --quiet '*) ;;
      *) exit 2 ;;
    esac
    ;;
  'image inspect') ;;
  'network inspect') [[ "${@: -1}" == cherry-seed-startup-fixture_internal ]]; echo true ;;
  'network disconnect') [[ "$3 $4" == 'cherry-seed-startup-fixture_warm fixture-functions' ]] ;;
  *) exit 2 ;;
esac
''')
            shim.chmod(0o755)

            def launch():
                return subprocess.run(
                    ['bash', SEED / 'up.sh', '--name', 'Startup Fixture', '--with-home'],
                    env={**env, 'PATH': f"{scratch}:{env['PATH']}", 'NODE_OPTIONS': f'--import={preload}'},
                    text=True, capture_output=True, timeout=20)

            for listener, port in zip((effective[1], effective[0], effective[2]), (api, app, home)):
                result = launch()
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn(f'Port {port} is taken', result.stderr)
                listener.close()
            result = launch()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(f'app: http://localhost:{app}', result.stdout)
            self.assertIn(f'api: http://api.startup-fixture.localhost:{api}', result.stdout)
            san = subprocess.check_output(
                ['openssl', 'x509', '-in', Path(instance) / 'tls/cert.pem', '-noout', '-ext', 'subjectAltName'],
                text=True, timeout=10)
            self.assertIn('DNS:fixture-app.odp.test', san)
            values = settings.read_text()
            for name, port in zip(('APP', 'API', 'HOME'), saved):
                self.assertIn(f"CS_{name}_PORT='{port}'\n", values)
            self.assertIn(f'https://pds.startup-fixture.localhost:{home}', values)
