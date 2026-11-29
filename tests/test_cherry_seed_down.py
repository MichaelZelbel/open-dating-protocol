import os
import subprocess
import tempfile
import unittest
from pathlib import Path


DOWN = Path(__file__).resolve().parents[1] / 'deploy/cherry-seed/down.sh'


class CherrySeedDownTests(unittest.TestCase):
    def test_network_removal_race(self):
        for network_in_use in (False, True):
            with self.subTest(network_in_use=network_in_use), tempfile.TemporaryDirectory() as temp:
                scratch = Path(temp)
                state = scratch / 'cherry-seed' / 'teardown-test'
                state.mkdir(parents=True)
                docker = scratch / 'docker'
                docker.write_text('''#!/usr/bin/env bash
set -eu
case "$1 $2" in
  'ps -aq'|'volume ls') ;;
  'network ls')
    if [[ ! -e "$XDG_STATE_HOME/network-gone" ]]; then echo network-id; fi
    ;;
  'network rm')
    if [[ "$NETWORK_IN_USE" == true ]]; then
      echo 'network has active endpoints' >&2
      exit 1
    fi
    touch "$XDG_STATE_HOME/network-gone"
    if [[ "$3" != --force ]]; then
      echo 'network not found' >&2
      exit 1
    fi
    ;;
  *) exit 2 ;;
esac
''', encoding='utf-8')
                docker.chmod(0o755)
                result = subprocess.run(
                    ['bash', str(DOWN), '--name', 'Teardown Test'],
                    env={**os.environ, 'PATH': f"{scratch}:{os.environ['PATH']}",
                         'XDG_STATE_HOME': temp, 'NETWORK_IN_USE': str(network_in_use).lower()},
                    capture_output=True, text=True, timeout=10,
                )
                self.assertEqual(result.returncode, int(network_in_use), result.stderr)
                self.assertEqual(state.exists(), network_in_use)
                if network_in_use:
                    self.assertIn('network has active endpoints', result.stderr)

    def test_container_removal_race_still_cleans_network_volumes_and_state(self):
        with tempfile.TemporaryDirectory() as temp:
            scratch = Path(temp)
            state = scratch / 'cherry-seed' / 'teardown-test'
            state.mkdir(parents=True)
            for resource in ('racing-container', 'remaining-container', 'network', 'volume', 'unrelated'):
                (scratch / resource).touch()
            docker = scratch / 'docker'
            docker.write_text("""#!/usr/bin/env bash
set -eu
cd "$XDG_STATE_HOME"
case "$1 $2" in
  'ps -aq'|'network ls'|'volume ls')
    [[ "${*: -2}" == '--filter label=com.docker.compose.project=cherry-seed-teardown-test' ]]
    case "$1" in
      ps) resources=(racing-container remaining-container) ;;
      *) resources=("$1") ;;
    esac
    for resource in "${resources[@]}"; do
      if [[ -e "$resource" ]]; then echo "$resource"; fi
    done
    ;;
  'rm --force')
    if [[ "$4" == racing-container ]]; then
      rm -- racing-container
      echo 'removal already in progress' >&2
      exit 1
    fi
    [[ "$*" == 'rm --force --volumes remaining-container' ]]
    rm -- remaining-container
    ;;
  'network rm') rm -- "${@: -1}" ;;
  'volume rm') rm -- "$3" ;;
  *) exit 2 ;;
esac
""", encoding='utf-8')
            docker.chmod(0o755)

            result = subprocess.run(
                ['bash', str(DOWN), '--name', 'Teardown Test'],
                env={**os.environ, 'PATH': f"{scratch}:{os.environ['PATH']}", 'XDG_STATE_HOME': temp},
                capture_output=True, text=True, timeout=10,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(set(scratch.iterdir()), {docker, scratch / 'unrelated'})

    def test_container_removal_takes_anonymous_volumes(self):
        for keep_data in (False, True):
            with self.subTest(keep_data=keep_data), tempfile.TemporaryDirectory() as temp:
                scratch = Path(temp)
                docker = scratch / 'docker'
                docker.write_text('''#!/usr/bin/env bash
set -eu
case "$1 $2" in
  'ps -aq')
    if [[ ! -e "$XDG_STATE_HOME/removed" ]]; then echo container-id; fi
    ;;
  'rm --force') echo "$*" > "$XDG_STATE_HOME/rm-args"; touch "$XDG_STATE_HOME/removed" ;;
  'network ls'|'volume ls') ;;
  *) exit 2 ;;
esac
''', encoding='utf-8')
                docker.chmod(0o755)
                result = subprocess.run(
                    ['bash', str(DOWN), '--name', 'Teardown Test', *(['--keep-data'] if keep_data else [])],
                    env={**os.environ, 'PATH': f"{scratch}:{os.environ['PATH']}", 'XDG_STATE_HOME': temp},
                    capture_output=True, text=True, timeout=10,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn('--volumes', (scratch / 'rm-args').read_text().split())
