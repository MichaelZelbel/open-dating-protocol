"""The Cherry Seed installer's dry run lists every step and changes nothing."""

import os
import socket
import subprocess
import tempfile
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


class UnconfirmedSignupSwitch(unittest.TestCase):
    def switch(self, domain, *extra):
        flags = [f.replace('dates.example.org', domain) for f in FLAGS]
        return run(*flags, '--no-email-confirm', *extra)

    def test_a_test_domain_is_accepted_with_a_warning_and_the_setting_reaches_the_instance(self):
        result = self.switch('dates.example.test')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('WARNING', result.stderr)
        self.assertIn('without mail', result.stderr)
        self.assertIn('production', result.stdout)
        # productionSettings rewrites the setting on every call, so both `lib.mjs production` calls must carry the switch
        calls = [l for l in result.stdout.splitlines() if 'lib.mjs production' in l]
        self.assertEqual(len(calls), 2)
        self.assertTrue(all('--no-email-confirm' in l for l in calls), calls)

    def test_a_real_domain_is_refused_unless_passed_on_purpose(self):
        refused = self.switch('dates.mysite.org')
        self.assertEqual(refused.returncode, 2)
        self.assertIn('--allow-real-domain', refused.stderr)
        self.assertEqual(self.switch('dates.mysite.org', '--allow-real-domain').returncode, 0)

    def test_without_the_switch_confirmation_stays_required(self):
        result = run(*FLAGS)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('--no-email-confirm', result.stdout)
        self.assertNotIn('WARNING', result.stderr)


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
            (stub / 'docker').write_text('#!/bin/sh\ncase "$1" in info|compose) exit 0;; build) exit 99;; *) exit 1;; esac\n')  # never touch the real Docker: stop at the image build, which now replaces the pull
            (stub / 'docker').chmod(0o755)
            return subprocess.run(['bash', str(script), '--hostname', 'pds.example.org', '--contact', 'a@example.org',
                                   '--port', '31337'], capture_output=True, text=True, timeout=60,
                                  env={**os.environ, 'PATH': f"{stub}:{os.environ['PATH']}"})

    def test_a_fresh_root_gets_past_the_existing_install_check(self):
        result = self.run_install(None)
        self.assertNotIn(REFUSAL, result.stderr)
        self.assertIn('Building the patched', result.stdout)

    def test_a_config_directory_with_only_a_partner_feed_token_gets_past_it(self):
        result = self.run_install(['partner-cherry-feed-token'])
        self.assertNotIn(REFUSAL, result.stderr)
        self.assertIn('Building the patched', result.stdout)

    def test_a_real_earlier_install_is_still_refused(self):
        result = self.run_install(['partner-cherry-feed-token', 'pds.env'])
        self.assertIn(REFUSAL, result.stderr)
        self.assertEqual(result.returncode, 1)


class TlsFolderIsTraversable(unittest.TestCase):
    def test_the_gateways_certificate_folder_can_be_entered_by_a_non_root_user(self):
        import re, stat, tempfile
        text = INSTALLER.read_text()
        block = re.search(r'^step "Make the internal TLS files.*?^fi\n', text, re.S | re.M).group(0)
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / 'state'
            (state / 'tls').mkdir(parents=True)
            (state / 'tls').chmod(0o700)  # a folder left by an earlier run
            script = 'step() { :; }\ndry_run=false\nstate="$1"\n' + block
            subprocess.run(['bash', '-c', script, 'x', str(state)], check=True, timeout=60)
            mode = stat.S_IMODE((state / 'tls').stat().st_mode)
            self.assertEqual(mode & 0o005, 0o005, oct(mode))
            for name in ('key.pem', 'cert.pem', 'ca.pem'):
                self.assertTrue(stat.S_IMODE((state / 'tls' / name).stat().st_mode) & 0o004, name)


class StandalonePortPublication(unittest.TestCase):
    def launch_with_conflict(self, service, endpoint, *, explicit=False, saved=False, unrelated=False):
        with tempfile.TemporaryDirectory() as tmp, socket.socket() as app, socket.socket() as api:
            root = Path(tmp)
            docker = root / 'docker'
            docker.write_text("""#!/usr/bin/env bash
set -eu
case " $* " in
  *" network inspect "*) echo true ;;
  *" up --detach --no-deps $BIND_SERVICE "*)
    port=$(sed -n "s/^CS_${BIND_ENDPOINT}_PORT='\\(.*\\)'$/\\1/p" "$CS_STATE_DIR/instance.env")
    echo "$port" >> "$BIND_ATTEMPTS"
    if [[ $(wc -l < "$BIND_ATTEMPTS") == 1 ]]; then
      if [[ "$UNRELATED" == True ]]; then
        echo "Error response from daemon: No such container" >&2
        exit 1
      fi
      echo "Error response from daemon: Bind for 127.0.0.1:$port failed: port is already allocated" >&2
      exit 1
    fi ;;
  *" up --detach --wait --wait-timeout 600 home "*)
    echo 'Synthetic home startup failure' >&2
    exit 1 ;;
  *" up --detach --wait --wait-timeout 600 "*) echo 'Saved instance bind failure' >&2; exit 1 ;;
  *" down --remove-orphans "*) touch "$BIND_ATTEMPTS.cleaned" ;;
esac
""")
            docker.chmod(0o755)
            # Ask the OS for distinct candidate ports, then release them for the launcher.
            for listener in (app, api):
                listener.bind(('127.0.0.1', 0))
            app_port, api_port = (str(listener.getsockname()[1]) for listener in (app, api))
            for listener in (app, api):
                listener.close()
            attempts = root / 'attempts'
            env = {**os.environ, 'PATH': f"{root}:{os.environ['PATH']}", 'XDG_STATE_HOME': tmp,
                   'BIND_ATTEMPTS': str(attempts), 'BIND_SERVICE': service, 'BIND_ENDPOINT': endpoint,
                   'UNRELATED': str(unrelated)}
            flags = ['--name', 'Bind Test']
            if not saved:
                flags += ['--with-home']
            if explicit or saved:
                flags += ['--port', app_port, '--api-port', api_port]
            if saved:
                subprocess.run(
                    ['node', str(ROOT / 'deploy/cherry-seed/lib.mjs'), 'init', *flags],
                    env=env, check=True, capture_output=True, timeout=10,
                )
                flags = flags[:2]
            result = subprocess.run(
                ['bash', str(ROOT / 'deploy/cherry-seed/up.sh'), *flags],
                capture_output=True, text=True, timeout=30, env=env,
            )
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertTrue(attempts.with_suffix('.cleaned').exists(), result.stderr)
            state = (root / 'cherry-seed/bind-test/instance.env').read_text()
            bound = list(map(int, attempts.read_text().splitlines())) if attempts.exists() else []
            return result.stderr, bound, state, api_port

    def test_retries_automatic_bind_conflicts_before_starting_the_home(self):
        for service, endpoint, label, url in (
            ('kong', 'API', 'API', 'http://api.bind-test.localhost'),
            ('app', 'APP', 'App', 'http://localhost'),
            ('home-edge', 'HOME', 'Home', None),
        ):
            with self.subTest(service=service):
                stderr, (first, second), state, _ = self.launch_with_conflict(service, endpoint)
                self.assertGreater(second, first)
                self.assertIn(f'{label} port {first} was taken during startup. Retrying on {second}.', stderr)
                self.assertIn(f"CS_{endpoint}_PORT='{second}'\n", state)
                if url:
                    self.assertIn(f"CS_{endpoint}_URL='{url}:{second}'\n", state)
                self.assertIn('Synthetic home startup failure', stderr)

    def test_keeps_explicit_api_port_on_bind_conflict(self):
        stderr, bound, state, port = self.launch_with_conflict('kong', 'API', explicit=True)
        self.assertEqual(bound, [int(port)])
        self.assertIn(f"CS_API_PORT='{port}'\n", state)
        self.assertIn('The API port could not be published.', stderr)

    def test_keeps_saved_api_port_when_restarted_without_port_flags(self):
        stderr, bound, state, port = self.launch_with_conflict('kong', 'API', saved=True)
        self.assertEqual(bound, [])
        self.assertIn(f"CS_API_PORT='{port}'\n", state)
        self.assertIn('Saved instance bind failure', stderr)

    def test_does_not_retry_an_unrelated_docker_error(self):
        stderr, bound, _, _ = self.launch_with_conflict('kong', 'API', unrelated=True)
        self.assertEqual(len(bound), 1)
        self.assertIn('No such container', stderr)
        self.assertIn('The API port could not be published.', stderr)


if __name__ == '__main__':
    unittest.main()
