"""The Cherry Seed installer's dry run lists every step and changes nothing."""

import os
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INSTALLER = ROOT / 'deploy' / 'self-host' / 'install-cherry-seed.sh'
SMTP_PASSWORD = 'Tr0ub4dor-smtp-secret'
FLAGS = [
    '--dry-run', '--non-interactive', '--name', 'Demo Seed', '--look', 'harbour', '--purpose', 'A test app',
    '--domain', 'dates.example.org', '--contact-email', 'ops@example.org', '--email-from', 'hello@example.org',
    '--smtp-url', f'smtps://mailer:{SMTP_PASSWORD}@smtp.example.org:465/',
    '--home-pds-host', 'pds.example.org', '--print-recovery-key-once',
]


def run(*flags, env=None):
    return subprocess.run(['bash', str(INSTALLER), *flags], capture_output=True, text=True,
                          env={**os.environ, **(env or {})}, timeout=60)


class CherrySeedInstallerDryRun(unittest.TestCase):
    def test_lists_every_step_and_the_files_and_service_it_would_write(self):
        result = run(*FLAGS)
        self.assertEqual(result.returncode, 0, result.stderr)
        out = result.stdout
        for step in ('Save the answers', 'install-prerequisites.sh --base-only', 'point at this server and that the mail account',
                     'Install Docker, Node, Caddy', "Create the instance's secrets", 'Register the app at the home',
                     'through install-home.sh', "Give the app the home's address", 'write cherry-seed-demo-seed.service',
                     'Put Caddy in front', 'Dry run finished: nothing was changed'):
            self.assertIn(step, out)
        for path in ('/etc/cherry-seed/demo-seed.env', '/var/lib/cherry-seed/demo-seed/instance.env',
                     '/etc/cherry-seed/demo-seed.partners.json', '/etc/systemd/system/cherry-seed-demo-seed.service',
                     '/etc/open-dating-protocol/Caddyfile'):
            self.assertIn(path, out)
        self.assertIn('WantedBy=multi-user.target', out)
        self.assertIn('dates.example.org {', out)
        self.assertIn('api.dates.example.org {', out)
        self.assertIn('supabase-adult', out)

    def test_the_home_on_this_server_goes_through_the_home_installer_with_the_app_registered(self):
        out = run(*FLAGS).stdout
        line = next(line for line in out.splitlines() if 'install-home.sh' in line and line.startswith('    $'))
        self.assertIn('--partners-file /etc/cherry-seed/demo-seed.partners.json', line)
        self.assertIn('--home-app-id demo-seed', line)
        self.assertIn('--pds-host pds.example.org', line)

    def test_no_secret_value_appears(self):
        result = run(*FLAGS)
        self.assertNotIn(SMTP_PASSWORD, result.stdout + result.stderr)
        self.assertIn('<secret>', result.stdout)

    def test_a_dry_run_writes_nothing(self):
        before = {p: p.stat().st_mtime_ns for p in (ROOT / 'deploy').rglob('*') if p.is_file()}
        run(*FLAGS)
        after = {p: p.stat().st_mtime_ns for p in (ROOT / 'deploy').rglob('*') if p.is_file()}
        self.assertEqual(before, after)
        self.assertFalse(Path('/etc/cherry-seed/demo-seed.env').exists())

    def test_a_home_elsewhere_is_refused_with_the_age_check_sentence(self):
        flags = [f for f in FLAGS if f != '--print-recovery-key-once'] + ['--home', 'existing', '--home-pds-host', 'pds.elsewhere.org']
        result = run(*flags)
        self.assertEqual(result.returncode, 2)
        self.assertIn('needs an age-check endpoint, which is not in this release', result.stderr)
        self.assertIn('--home local', result.stderr)

    def test_a_missing_answer_is_listed_and_nothing_is_started(self):
        result = run('--dry-run', '--non-interactive', '--name', 'Demo Seed')
        self.assertEqual(result.returncode, 2)
        self.assertIn('--domain', result.stderr)
        self.assertIn('--smtp-url', result.stderr)

    def test_the_sender_is_a_missing_answer_when_not_given(self):
        for flags in (['--dry-run', '--non-interactive', '--name', 'Demo Seed'], [f for f in FLAGS if f not in ('--email-from', 'hello@example.org')]):
            result = run(*flags)
            self.assertEqual(result.returncode, 2, result.stdout)
            self.assertIn('--email-from (CHERRY_SEED_EMAIL_FROM)', result.stderr)

    def test_the_plan_names_the_sender_the_home_hosts_components_and_certificates(self):
        out = run(*FLAGS).stdout
        self.assertIn('sender of sign-up mail: hello@example.org', out)
        for component in ('account server at https://pds.example.org', 'Space authority',
                          'admission service at https://accounts.example.org'):
            self.assertIn(component, out)
        for host in ('dates.example.org', 'api.dates.example.org', 'pds.example.org', 'accounts.example.org'):
            self.assertIn(f'certificate: {host}', out)

    def test_environment_variables_give_the_same_answers_as_flags(self):
        result = run('--dry-run', '--non-interactive', '--print-recovery-key-once', env={
            'CHERRY_SEED_NAME': 'Demo Seed', 'CHERRY_SEED_DOMAIN': 'dates.example.org', 'CHERRY_SEED_CONTACT_EMAIL': 'ops@example.org', 'CHERRY_SEED_EMAIL_FROM': 'hello@example.org',
            'CHERRY_SEED_SMTP_URL': f'smtps://mailer:{SMTP_PASSWORD}@smtp.example.org:465/', 'CHERRY_SEED_HOME_PDS_HOST': 'pds.example.org'})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(SMTP_PASSWORD, result.stdout)

    def test_help_names_the_dry_run(self):
        result = run('--help')
        self.assertEqual(result.returncode, 0)
        self.assertIn('--dry-run', result.stdout)
        self.assertIn('Install Cherry Seed', result.stdout)


REFUSAL = 'installation already exists'


class InstallShExistingInstallCheck(unittest.TestCase):
    """install.sh's own ordering check, run against a temporary root instead of /etc and /var."""

    def run_install(self, config_files):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            text = (ROOT / 'deploy' / 'self-host' / 'install.sh').read_text()
            for old, new in (("BASE='/opt", f"BASE='{root}/opt"), ("CONFIG='/etc", f"CONFIG='{root}/etc"),
                             ("DATA_PARENT='/var/lib", f"DATA_PARENT='{root}/var/lib"),
                             ("BACKUPS='/var/backups", f"BACKUPS='{root}/var/backups")):
                text = text.replace(old, new, 1)
            text = text.replace('[[ "${EUID:-$(id -u)}" -eq 0 ]] ||', 'true ||', 1)  # tests do not run as root
            script = root / 'install.sh'
            script.write_text(text)
            if config_files is not None:
                config = root / 'etc' / 'open-dating-protocol'
                config.mkdir(parents=True)
                for name in config_files:
                    (config / name).write_text('x\n')
            stub = root / 'bin'
            stub.mkdir()
            (stub / 'docker').write_text('#!/bin/sh\ncase "$1" in info|compose) exit 0;; pull) exit 99;; *) exit 1;; esac\n')  # never touch the real Docker: stop at the pull
            (stub / 'docker').chmod(0o755)
            return subprocess.run(['bash', str(script), '--hostname', 'pds.example.org', '--contact', 'a@example.org',
                                   '--port', '31337'], capture_output=True, text=True, timeout=60,
                                  env={**os.environ, 'PATH': f"{stub}:{os.environ['PATH']}"})

    def test_a_fresh_root_gets_past_the_existing_install_check(self):
        result = self.run_install(None)
        self.assertNotIn(REFUSAL, result.stderr)
        self.assertIn('Pulling', result.stdout)

    def test_a_config_directory_with_only_a_partner_feed_token_gets_past_it(self):
        result = self.run_install(['partner-cherry-feed-token'])
        self.assertNotIn(REFUSAL, result.stderr)
        self.assertIn('Pulling', result.stdout)

    def test_a_real_earlier_install_is_still_refused(self):
        result = self.run_install(['partner-cherry-feed-token', 'pds.env'])
        self.assertIn(REFUSAL, result.stderr)
        self.assertEqual(result.returncode, 1)


if __name__ == '__main__':
    unittest.main()
