"""deploy/self-host/health.sh fails for real problems and only for those (Linux only: flock)."""
import fcntl
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host' / 'health.sh'

DOCKER = r'''#!/bin/sh
echo "docker $*" >>"$STUB_DIR/calls"
case "$*" in
  *"{{.State.Status}}"*) cat "$STUB_DIR/state" ;;
  *"{{if .State.Health}}"*) cat "$STUB_DIR/health" ;;
  inspect*) exit 0 ;;
esac
exit 0
'''
CURL = r'''#!/bin/sh
case "$*" in
  *getRepo*) echo 'Invalid com.atproto.space.getRepo params' ;;
  *) echo '{}' ;;
esac
exit 0
'''


@unittest.skipUnless(sys.platform.startswith('linux'), 'needs Linux (flock)')
class PdsHealth(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.stub = root / 'stub'
        bindir = root / 'bin'
        etc = root / 'etc'
        opt = root / 'opt'
        for path in (self.stub, bindir, etc, opt):
            path.mkdir()
        for name, body in (('docker', DOCKER), ('curl', CURL)):
            (bindir / name).write_text(body, encoding='utf-8')
            (bindir / name).chmod(0o755)
        (etc / 'deploy.env').write_text('PDS_LOCAL_PORT=31338\n', encoding='utf-8')
        (opt / 'compose.yaml').write_text('name: x\n', encoding='utf-8')
        script = root / 'health.sh'
        script.write_text(SCRIPT.read_text(encoding='utf-8')
                          .replace('/etc/open-dating-protocol', str(etc))
                          .replace('/opt/open-dating-protocol-pds', str(opt)), encoding='utf-8')
        self.script = script
        self.lock = root / 'pds.lock'
        self.env = dict(os.environ, PATH=f'{bindir}:{os.environ["PATH"]}', STUB_DIR=str(self.stub),
                        ODP_PDS_LOCK=str(self.lock), ODP_HEALTH_STATE=str(root),
                        ODP_HEALTH_LOCK_WAIT='1')
        self.root = root
        self.alert_calls = root / 'alert-calls'
        self.alert = opt / 'odp-alert.py'
        self.alert.write_text(f'#!/bin/sh\necho "$*" >>{self.alert_calls}\n', encoding='utf-8')
        self.alert.chmod(0o755)
        self.set_container('running', 'healthy')

    def set_container(self, state, health):
        (self.stub / 'state').write_text(state, encoding='utf-8')
        (self.stub / 'health').write_text(health, encoding='utf-8')

    def run_health(self):
        return subprocess.run(['bash', str(self.script)], env=self.env, capture_output=True, text=True, check=False)

    def test_a_healthy_container_passes(self):
        self.assertEqual(self.run_health().returncode, 0)

    def test_one_repair_passes_but_a_second_one_in_a_row_fails(self):
        self.set_container('running', 'unhealthy')
        self.assertEqual(self.run_health().returncode, 0)
        second = self.run_health()
        self.assertEqual(second.returncode, 1)
        self.assertIn('in a row', second.stderr)
        self.assertEqual(self.run_health().returncode, 1)

    def test_a_healthy_check_in_between_starts_the_count_again(self):
        self.set_container('exited', 'none')
        self.assertEqual(self.run_health().returncode, 0)
        self.set_container('running', 'healthy')
        self.assertEqual(self.run_health().returncode, 0)
        self.set_container('exited', 'none')
        self.assertEqual(self.run_health().returncode, 0)

    def test_the_lock_held_by_the_backup_is_skipped_quietly(self):
        with open(self.lock, 'w') as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            started = time.time()
            result = self.run_health()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        self.assertLess(time.time() - started, 10)

    def test_the_account_check_that_takes_the_lock_for_a_moment_does_not_keep_this_one_from_running(self):
        # Both timers fire in the same second; the other check lets go again well under a second later.
        self.env['ODP_HEALTH_LOCK_WAIT'] = '10'
        seen = self.root / 'odp-pds-health.lock-seen'
        seen.write_text(f'{int(time.time()) - 4000}\n')
        other = subprocess.Popen(['flock', str(self.lock), 'sleep', '1'])
        time.sleep(0.3)
        result = self.run_health()
        other.wait()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(seen.exists())
        self.assertEqual(self.cleared(), ['clear odp-pds-health.service'])

    def test_a_lock_held_for_over_an_hour_is_a_failure_and_a_release_forgets_it(self):
        seen = self.root / 'odp-pds-health.lock-seen'
        with open(self.lock, 'w') as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            self.assertEqual(self.run_health().returncode, 0)
            self.assertTrue(seen.exists())
            seen.write_text(f'{int(time.time()) - 4000}\n')
            result = self.run_health()
            self.assertEqual(result.returncode, 1)
            self.assertIn('hung', result.stderr)
        self.assertEqual(self.run_health().returncode, 0)
        self.assertFalse(seen.exists())

    def cleared(self):
        return self.alert_calls.read_text(encoding='utf-8').split('\n')[:-1] if self.alert_calls.exists() else []

    def test_only_a_really_healthy_check_ends_the_incident(self):
        self.assertEqual(self.run_health().returncode, 0)
        self.assertEqual(self.cleared(), ['clear odp-pds-health.service'])

    def test_starting_a_held_lock_and_a_first_repair_do_not_end_it(self):
        self.set_container('running', 'starting')
        self.assertEqual(self.run_health().returncode, 0)
        self.set_container('running', 'unhealthy')
        self.assertEqual(self.run_health().returncode, 0)
        with open(self.lock, 'w') as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            self.assertEqual(self.run_health().returncode, 0)
        self.assertEqual(self.cleared(), [])
        # the second repair in a row fails, still without ending anything
        self.assertEqual(self.run_health().returncode, 1)
        self.assertEqual(self.cleared(), [])

    def test_ending_the_incident_can_never_make_a_healthy_check_fail(self):
        self.alert.unlink()
        self.assertEqual(self.run_health().returncode, 0)
        self.alert.write_text('#!/bin/sh\nexit 1\n', encoding='utf-8')
        self.alert.chmod(0o755)
        self.assertEqual(self.run_health().returncode, 0)

    def test_the_unit_no_longer_ends_the_incident_by_itself(self):
        unit = (SCRIPT.parent / 'systemd' / 'odp-pds-health.service').read_text(encoding='utf-8')
        self.assertNotIn('ExecStartPost', unit)
        self.assertIn('OnFailure=odp-alert@%n.service', unit)


if __name__ == '__main__':
    unittest.main()
