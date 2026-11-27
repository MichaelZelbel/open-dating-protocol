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
