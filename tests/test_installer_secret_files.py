"""Exercise secret-file inputs without installing any packages or services."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SELF_HOST = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host'
SMTP_URL = 'smtps://example:private%24password@smtp.example.org:465/'
PARTNER_KEY = 'synthetic-shared-partner-key-for-tests'


@unittest.skipUnless(sys.platform.startswith('linux'), 'checks Linux file ownership and mode')
class InstallerSecretFiles(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.smtp = self.root / 'smtp'
        self.smtp.write_text(SMTP_URL + '\n')
        self.smtp.chmod(0o600)

    def run_bash(self, *args, extra_env=None):
        return subprocess.run(['bash', *map(str, args)], capture_output=True, text=True, timeout=10,
                              env={**os.environ, **(extra_env or {})})

    def test_cherry_seed_rejects_an_exposed_file_before_any_installation(self):
        self.smtp.chmod(0o644)
        result = self.run_bash(SELF_HOST / 'install-cherry-seed.sh', '--dry-run', '--smtp-url-file', self.smtp)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn('mode 600', result.stderr)
        self.assertNotIn(SMTP_URL, result.stdout + result.stderr)

    @unittest.skipUnless(sys.platform.startswith('linux') and os.geteuid() == 0, 'creates root-owned fixtures')
    def test_cherry_seed_uses_the_file_before_environment_and_redacts_it(self):
        result = self.run_bash(
            SELF_HOST / 'install-cherry-seed.sh', '--dry-run', '--non-interactive',
            '--domain', 'dates.example.org', '--contact-email', 'ops@example.org',
            '--email-from', 'hello@example.org', '--home-pds-host', 'pds.example.org',
            '--print-recovery-key-once', '--smtp-url-file', self.smtp,
            extra_env={'CHERRY_SEED_SMTP_URL': 'not-an-smtp-url'},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Dry run finished', result.stdout)
        self.assertNotIn(SMTP_URL, result.stdout + result.stderr)

    @unittest.skipUnless(sys.platform.startswith('linux') and os.geteuid() == 0, 'creates root-owned fixtures')
    def test_home_checks_both_files_before_installing_base_tools(self):
        checkout = self.root / 'deploy' / 'self-host'
        checkout.mkdir(parents=True)
        for name in ('install-home.sh', 'read-secret-file.sh', 'pds-user.sh', 'service-packages.sh'):
            shutil.copyfile(SELF_HOST / name, checkout / name)
        (checkout / 'install-prerequisites.sh').write_text('printf "BASE TOOLS\n"; exit 99\n')
        partner = self.root / 'partner'
        partner.write_text(PARTNER_KEY)
        partner.chmod(0o600)
        args = (checkout / 'install-home.sh', '--smtp-url-file', self.smtp, '--partner-secret-file', partner)

        accepted = self.run_bash(*args)
        self.assertEqual(accepted.returncode, 99, accepted.stderr)
        self.assertIn('BASE TOOLS', accepted.stdout)
        self.assertNotIn(SMTP_URL, accepted.stdout + accepted.stderr)
        self.assertNotIn(PARTNER_KEY, accepted.stdout + accepted.stderr)

        partner.write_bytes(PARTNER_KEY.encode() + b'\0extra')
        refused = self.run_bash(*args)
        self.assertEqual(refused.returncode, 2, refused.stderr)
        self.assertIn('--partner-secret-file needs one nonempty text line', refused.stderr)
        self.assertNotIn('BASE TOOLS', refused.stdout)
