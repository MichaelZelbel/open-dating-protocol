"""The PDS's limits on password guessing are switched on by the installers (deploy/self-host/pds-rate-limits.sh)."""
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

SELF_HOST = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host'
HELPER = SELF_HOST / 'pds-rate-limits.sh'
KEY = re.compile(r'^PDS_RATE_LIMIT_BYPASS_KEY=([0-9a-f]{64})$', re.M)


@unittest.skipIf(os.name == 'nt', 'bash only')
class RateLimitSettings(unittest.TestCase):
    def run_helper(self, path, mode=''):
        return subprocess.run(['bash', '-c', f'source "{HELPER}"; pds_ensure_rate_limits "{path}" {mode}'],
                              capture_output=True, text=True)

    def file(self, content):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / 'pds.env'
        path.write_text(content, encoding='utf-8')
        return path

    def test_both_settings_are_added_with_a_comment_and_announced_once_without_the_key(self):
        path = self.file('PDS_HOSTNAME=pds.example.org')
        done = self.run_helper(path, 'announce')
        self.assertEqual(done.returncode, 0, done.stderr)
        text = path.read_text(encoding='utf-8')
        self.assertTrue(text.startswith('PDS_HOSTNAME=pds.example.org\n'))
        self.assertIn('\nPDS_RATE_LIMITS_ENABLED=true\n', text)
        key = KEY.search(text).group(1)
        self.assertEqual(done.stdout.count('x-ratelimit-bypass'), 1)
        self.assertEqual(len(done.stdout.strip().splitlines()), 1)
        self.assertNotIn(key, done.stdout)
        self.assertIn('# ', text)

    def test_existing_values_are_kept_and_nothing_is_announced(self):
        original = 'PDS_RATE_LIMITS_ENABLED=false\nPDS_RATE_LIMIT_BYPASS_KEY=mine\n'
        path = self.file(original)
        done = self.run_helper(path, 'announce')
        self.assertEqual((done.returncode, done.stdout), (0, ''))
        self.assertEqual(path.read_text(encoding='utf-8'), original)

    def test_a_missing_key_is_added_beside_a_value_that_stays(self):
        path = self.file('PDS_RATE_LIMITS_ENABLED=false\n')
        done = self.run_helper(path, 'announce')
        self.assertEqual(done.stdout, '')
        text = path.read_text(encoding='utf-8')
        self.assertEqual(text.count('PDS_RATE_LIMITS_ENABLED='), 1)
        self.assertIn('PDS_RATE_LIMITS_ENABLED=false\n', text)
        self.assertTrue(KEY.search(text))

    def test_without_announce_nothing_is_printed(self):
        path = self.file('A=b\n')
        self.assertEqual(self.run_helper(path).stdout, '')

    def test_an_app_gets_only_a_key_it_can_use(self):
        def key_of(content):
            path = self.file(content)
            return subprocess.run(['bash', '-c', f'set -Eeuo pipefail; source "{HELPER}"; key="$(pds_rate_limit_key "{path}")"; echo "<$key>"'],
                                  capture_output=True, text=True)
        good, other = 'a' * 64, 'b' * 32
        for content, key in ((f'A=b\nPDS_RATE_LIMIT_BYPASS_KEY={good}\n', good),
                             (f'PDS_RATE_LIMIT_BYPASS_KEY={good}\nPDS_RATE_LIMIT_BYPASS_KEY={other}\n', other)):
            done = key_of(content)
            self.assertEqual((done.returncode, done.stdout, done.stderr), (0, f'<{key}>\n', ''))
        for value in ('mine', '', f'{good} ', f'{good}\r', f'{good} {other}'):
            done = key_of(f'PDS_RATE_LIMIT_BYPASS_KEY={value}\n')
            self.assertEqual((done.returncode, done.stdout), (0, '<>\n'), value)
            self.assertIn('WARNING', done.stderr)
            self.assertNotIn(good, done.stderr)
        self.assertEqual(key_of('A=b\n').stdout, '<>\n')

    def test_the_installers_use_it_and_say_so_only_on_a_rerun(self):
        install = (SELF_HOST / 'install.sh').read_text(encoding='utf-8')
        production = (SELF_HOST / 'install-production-authority.sh').read_text(encoding='utf-8')
        self.assertIn('pds_ensure_rate_limits "$CONFIG/pds.env" announce', install)
        self.assertIn('pds_ensure_rate_limits "$CONFIG/pds.env"\nconfigured', install)
        self.assertIn('pds_ensure_rate_limits "$CONFIG/pds.env" announce', production)

    def test_the_documentation_covers_the_key_the_standby_and_switching_off(self):
        readme = (SELF_HOST / 'README.md').read_text(encoding='utf-8')
        for needle in ('x-ratelimit-bypass', 'PDS_RATE_LIMIT_BYPASS_IPS', 'PDS_RATE_LIMITS_ENABLED=false', 'X-Forwarded-For',
                       '30 sign-ins per 5 minutes', 'PDS_RATE_LIMIT_BYPASS_KEY=//p'):
            self.assertIn(needle, readme)
        self.assertIn('x-ratelimit-bypass', (SELF_HOST / 'FULL-HOME.md').read_text(encoding='utf-8'))

    def test_the_durable_smoke_test_proves_the_limit_with_the_real_image(self):
        text = (SELF_HOST.parents[1] / 'tests' / 'smoke-durable.sh').read_text(encoding='utf-8')
        for needle in ("== '429'", 'X-Forwarded-For', 'x-ratelimit-bypass', 'PDS_RATE_LIMITS_ENABLED=true'):
            self.assertIn(needle, text)


if __name__ == '__main__':
    unittest.main()
