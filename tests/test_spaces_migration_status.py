"""The home's health check reads the beta PDS's background Spaces migration (spacesMigration in /xrpc/_health)."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SELF_HOST = ROOT / 'deploy' / 'self-host'
TOOL = SELF_HOST / 'spaces-migration-status.py'

DOCKER = """#!/bin/sh
case "$*" in
  *State.Status*) echo running ;;
  *State.Health*) echo healthy ;;
  *restart*|*compose*) echo "unexpected docker $*" >&2; exit 9 ;;
esac
"""
CURL = """#!/bin/sh
for last; do :; done
case "$last" in
  *getRepo) echo "Invalid com.atproto.space.getRepo params" ;;
  *_health) printf "%s" "$HEALTH" ;;
esac
"""


def run(health):
    text = health if isinstance(health, str) else json.dumps(health)
    done = subprocess.run([sys.executable, str(TOOL)], input=text, capture_output=True, text=True, timeout=30)
    return done.returncode, done.stdout, done.stderr


def migration(**overrides):
    base = {'publisher': 'idle', 'total': 10, 'storesMigrated': 10, 'keysPublished': 10, 'unpublishable': 0,
            'deactivated': 0, 'failing': 0, 'sweepFailing': 0}
    return {'version': '0.4.6000', 'spacesMigration': {**base, **overrides}}


class SpacesMigrationStatusTests(unittest.TestCase):
    def test_progress_is_reported_and_a_clean_migration_is_healthy(self):
        code, out, err = run(migration())
        self.assertEqual(code, 0, err)
        self.assertEqual(out.strip(), 'Spaces migration: 10 of 10 accounts prepared, 10 keys published, '
                                      '0 unpublishable, 0 deactivated, 0 failing (publisher idle)')

    def test_a_migration_still_in_progress_is_healthy(self):
        code, out, err = run(migration(total=10, storesMigrated=4, keysPublished=2, publisher='publishing'))
        self.assertEqual(code, 0, err)
        self.assertIn('4 of 10 accounts prepared, 2 keys published', out)

    def test_a_failing_count_above_zero_is_unhealthy_and_is_said_on_stderr(self):
        code, out, err = run(migration(failing=1))
        self.assertEqual(code, 1)
        self.assertEqual(out, '')
        self.assertIn('1 failing', err)

    def test_a_health_answer_without_a_report_is_not_a_failure(self):
        self.assertEqual(run({'version': '0.4.6000'}), (0, '', ''))

    def test_an_answer_that_is_not_json_is_unhealthy(self):
        code, _, err = run('<html>bad gateway</html>')
        self.assertEqual(code, 1)
        self.assertIn('not JSON', err)

    def test_the_health_check_runs_the_tool_and_the_installers_set_the_migration_explicitly(self):
        self.assertIn('spaces-migration-status.py', (SELF_HOST / 'health.sh').read_text())
        for name in ('install.sh', 'install-production-authority.sh'):
            self.assertIn('spaces-migration-status.py', (SELF_HOST / name).read_text(), name)
        self.assertIn('PDS_SPACES_MIGRATION=enabled', (SELF_HOST / 'install.sh').read_text())
        self.assertIn("'PDS_SPACES_MIGRATION':'enabled'", (SELF_HOST / 'install-home.sh').read_text())

    def test_resuming_an_older_home_rebuilds_the_image_and_enables_the_migration(self):
        text = (SELF_HOST / 'install.sh').read_text()
        resume = text.split("if [[ \"$resume\" == 'true' ]]; then", 1)[1].split(chr(10) + 'else' + chr(10), 1)[0]
        for needle in ('pds-patched/build.sh', 'compose.yaml', 'PDS_IMAGE=', 'PDS_SPACES_MIGRATION=enabled'):
            self.assertIn(needle, resume, needle)


@unittest.skipUnless(shutil.which('bash') and shutil.which('flock'), 'needs bash and flock')
class HealthScriptTests(unittest.TestCase):
    """health.sh itself, with stand-ins for docker and curl and every path moved into a temporary folder."""

    def run_health(self, health):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in ('bin', 'etc', 'opt'):
                (root / name).mkdir()
            (root / 'etc' / 'deploy.env').write_text('PDS_LOCAL_PORT=31338\n')
            (root / 'opt' / 'compose.yaml').write_text('name: x\n')
            shutil.copy(TOOL, root / 'opt' / TOOL.name)
            text = ((SELF_HOST / 'health.sh').read_text()
                    .replace('/run/odp-pds.lock', str(root / 'lock'))
                    .replace('/etc/open-dating-protocol', str(root / 'etc'))
                    .replace('/opt/open-dating-protocol-pds', str(root / 'opt'))
                    .replace('/var/lib/open-dating-protocol', str(root / 'var')))
            script = root / 'opt' / 'health.sh'
            script.write_text(text)
            for name, body in (('docker', DOCKER), ('curl', CURL)):
                (root / 'bin' / name).write_text(body)
                (root / 'bin' / name).chmod(0o755)
            return subprocess.run(
                ['bash', str(script)], capture_output=True, text=True, timeout=60,
                env={**os.environ, 'PATH': f"{root / 'bin'}{os.pathsep}{os.environ['PATH']}", 'HEALTH': json.dumps(health)})

    def test_a_clean_migration_leaves_the_home_healthy(self):
        done = self.run_health(migration())
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('Spaces migration: 10 of 10 accounts prepared', done.stdout)

    def test_a_failing_migration_makes_the_check_fail_without_restarting_the_pds(self):
        done = self.run_health(migration(failing=2))
        self.assertEqual(done.returncode, 1)
        self.assertIn('2 failing', done.stderr)
        self.assertNotIn('unexpected docker', done.stderr)


if __name__ == '__main__':
    unittest.main()
