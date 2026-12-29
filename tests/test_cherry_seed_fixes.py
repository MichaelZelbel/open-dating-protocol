"""Fixes of the Cherry Seed and home installers: the app's backup, ports, an existing home, retries, the standby route.

The scripts are run as text with their commands stubbed in a temporary directory; nothing here needs Docker,
a network or root (the tests of the restore do need root and are skipped without it).
"""
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SELF_HOST = ROOT / 'deploy' / 'self-host'
CHERRY = SELF_HOST / 'install-cherry-seed.sh'
HOME = SELF_HOST / 'install-home.sh'
linux = unittest.skipUnless(sys.platform.startswith('linux'), 'needs Linux')
root = unittest.skipUnless(sys.platform.startswith('linux') and os.geteuid() == 0, 'writes root-owned files')


def function_source(path, name):
    return re.search(rf'^{name}\(\) \{{[^\n]*\n.*?^\}}\n', path.read_text(encoding='utf-8'), re.S | re.M).group(0)


def bash(script, **kwargs):
    return subprocess.run(['bash', '-c', script], capture_output=True, text=True, timeout=60, **kwargs)


@linux
class PortsAreCheckedBeforeTheFirstStart(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.state_root = self.root / 'state'
        (self.state_root / 'mine').mkdir(parents=True)

    def docker_stub(self, ports=''):
        stub = self.bin / 'docker'
        stub.write_text(f'#!/bin/sh\necho "{ports}"\n')
        stub.chmod(0o755)

    def check(self, app_port, api_port, listening=()):
        import socket
        sockets = []
        for port in listening:
            sock = socket.socket()
            sock.bind(('127.0.0.1', port))
            sock.listen()
            sockets.append(sock)
        self.addCleanup(lambda: [sock.close() for sock in sockets])
        functions = '\n'.join(function_source(CHERRY, name) for name in ('port_is_free', 'held_by_this_app', 'check_app_ports'))
        script = (f'die() {{ printf "%s\\n" "$1" >&2; exit "${{2:-1}}"; }}\nslug=mine; state_root={self.state_root}; '
                  f'instance_env={self.state_root}/mine/instance.env\nCHERRY_SEED_APP_PORT={app_port}; CHERRY_SEED_API_PORT={api_port}\n'
                  f'{functions}\ncheck_app_ports; echo FREE')
        return bash(script, env={**os.environ, 'PATH': f'{self.bin}:{os.environ["PATH"]}'})

    def free_ports(self):
        import socket
        socks = [socket.socket() for _ in range(3)]
        for sock in socks:
            sock.bind(('127.0.0.1', 0))
        ports = [sock.getsockname()[1] for sock in socks]
        for sock in socks:
            sock.close()
        return ports

    def test_free_ports_pass(self):
        self.docker_stub()
        app, api, _ = self.free_ports()
        self.assertIn('FREE', self.check(app, api).stdout)

    def test_a_port_another_program_holds_stops_the_run_with_the_flag_to_use(self):
        self.docker_stub()
        app, api, _ = self.free_ports()
        result = self.check(app, api, listening=[api])
        self.assertEqual(result.returncode, 2)
        self.assertIn(f'Port {api} on this server is used by another program', result.stderr)
        self.assertIn('--app-port N --api-port N', result.stderr)
        self.assertNotIn('FREE', result.stdout)

    def test_a_port_this_very_app_holds_is_fine(self):
        app, api, _ = self.free_ports()
        self.docker_stub(f'127.0.0.1:{api}->{api}/tcp')
        self.assertIn('FREE', self.check(app, api, listening=[api]).stdout)

    def test_a_port_another_app_chose_is_refused_even_when_that_app_is_stopped(self):
        self.docker_stub()
        app, api, _ = self.free_ports()
        other = self.state_root / 'second-app'
        other.mkdir()
        (other / 'instance.env').write_text(f"CS_APP_PORT='{app}'\nCS_API_PORT='54999'\n")
        result = self.check(app, api)
        self.assertEqual(result.returncode, 2)
        self.assertIn('already chosen by the app second-app', result.stderr)


def installer_tree(root, existing_home=None):
    """A copy of install-cherry-seed.sh whose absolute paths point into `root`, so a dry run reads a pretend server."""
    folder = root / 'checkout' / 'deploy' / 'self-host'
    folder.mkdir(parents=True)
    for helper in ('read-secret-file.sh', 'pds-rate-limits.sh', 'pds-user.sh'):
        shutil.copy(SELF_HOST / helper, folder)
    text = CHERRY.read_text(encoding='utf-8')
    for old, new in (('home_config=/etc/open-dating-protocol', f'home_config={root}/etc-odp'),
                     ('home_data=/var/lib/open-dating-protocol', f'home_data={root}/var-odp'),
                     ('answers_dir=/etc/cherry-seed', f'answers_dir={root}/etc-cs'),
                     ('state_root=/var/lib/cherry-seed', f'state_root={root}/var-cs'),
                     ('home_settings_default=/root/odp-home.env', f'home_settings_default={root}/odp-home.env'),
                     ('home_partners_default=/root/odp-partners.json', f'home_partners_default={root}/odp-partners.json')):
        assert old in text, old
        text = text.replace(old, new)
    script = folder / 'install-cherry-seed.sh'
    script.write_text(text, encoding='utf-8')
    return script


APP_FLAGS = ['--dry-run', '--non-interactive', '--name', 'Demo Seed', '--domain', 'dates.example.org',
             '--contact-email', 'ops@example.org', '--email-from', 'hello@example.org', '--skip-dns-check',
             '--smtp-url', 'smtps://mailer:Tr0ub4dor-smtp@smtp.example.org:465/', '--home', 'existing',
             '--home-pds-host', 'pds.example.org', '--authority-email', 'someone-else@example.org', '--home-name', 'Another Name']


@linux
class AnExistingHomeKeepsItsIdentity(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.script = installer_tree(self.root)
        etc = self.root / 'etc-odp'
        etc.mkdir()
        (etc / 'pds.env').write_text('PDS_HOSTNAME=pds.example.org\nPDS_SERVICE_NAME=The Home\n')
        (etc / 'admission.env').write_text('ODP_ACCOUNTS_ORIGIN=https://accounts.example.org\n')

    def settings(self, partners):
        file = self.root / 'odp-home.env'
        file.write_text(f'ODP_PARTNERS_FILE={partners}\nODP_HOME_NAME=The\\ Home\n')
        file.chmod(0o600)
        return file

    def run_installer(self, *extra):
        return subprocess.run(['bash', str(self.script), *APP_FLAGS, *extra], capture_output=True, text=True, timeout=60)

    def home_line(self, out):
        return next(line for line in out.splitlines() if 'install-home.sh' in line and line.startswith('    $'))

    def test_only_the_partners_file_is_passed_and_no_answer_of_the_app_reaches_the_home(self):
        self.settings(f'{self.root}/odp-partners.json')
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        line = self.home_line(result.stdout)
        self.assertIn(f'--partners-file {self.root}/odp-partners.json', line)
        for flag in ('--home-name', '--contact-email', '--email-from', '--authority-email', '--pds-host', '--recovery-did'):
            self.assertNotIn(flag, line)
        self.assertNotIn('ODP_SMTP_URL', line)
        self.assertNotIn('someone-else@example.org', line)

    def test_the_homes_hosts_and_name_are_taken_from_its_own_files(self):
        self.settings(f'{self.root}/odp-partners.json')
        flags = [f for f in APP_FLAGS if f not in ('--home-pds-host', 'pds.example.org', '--home-name', 'Another Name')]
        result = subprocess.run(['bash', str(self.script), *flags], capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('admission service at https://accounts.example.org', result.stdout)
        self.assertIn('--home-name The\\ Home', result.stdout)

    def test_a_home_without_saved_settings_gets_a_message_that_says_what_to_give(self):
        result = self.run_installer()
        self.assertEqual(result.returncode, 2)
        self.assertIn('has no saved settings file', result.stderr)
        self.assertIn('--home-settings-file', result.stderr)
        self.assertIn('Nothing was changed', result.stderr)

    def test_a_settings_file_of_its_own_is_handed_to_the_home_installer(self):
        own = self.root / 'my-home.env'
        own.write_text(f'ODP_PARTNERS_FILE={self.root}/mine.json\n')
        own.chmod(0o600)
        result = self.run_installer('--home-settings-file', str(own))
        self.assertEqual(result.returncode, 0, result.stderr)
        line = self.home_line(result.stdout)
        self.assertIn(str(own).replace('/', '/'), line)
        self.assertIn(f'--partners-file {self.root}/mine.json', line)

    def test_an_older_install_pointing_at_the_apps_own_file_is_moved_to_the_homes_file(self):
        self.settings(f'{self.root}/etc-cs/demo-seed.partners.json')
        result = self.run_installer()
        self.assertIn(f'--partners-file {self.root}/odp-partners.json', self.home_line(result.stdout))
        self.assertNotIn('etc-cs/demo-seed.partners.json --skip', result.stdout)

    def test_the_new_home_flow_never_puts_the_apps_entry_into_a_file_of_the_app(self):
        text = CHERRY.read_text(encoding='utf-8')
        self.assertNotIn('\npartners_file="$answers_dir/$slug.partners.json"', text)
        self.assertIn('\npartners_file="$home_partners"', text)
        self.assertIn('rm -f "$old_partners_file"', text)


@linux
class MistypedAnswersAreAskedAgain(unittest.TestCase):
    def functions(self):
        return '\n'.join(function_source(CHERRY, name) for name in ('check_dns_and_mail',))

    def run_check(self, interactive, mail_results, stdin=''):
        script = textwrap.dedent(f'''
            die() {{ printf '%s\\n' "$1" >&2; exit "${{2:-1}}"; }}
            interactive={interactive}; answers=/etc/cherry-seed/demo.env; CHERRY_SEED_DOMAIN=dates.example.org
            CHERRY_SEED_SMTP_URL='smtps://u:wrong@smtp.example.org:465/'; domain_re='^[a-z.]+$'
            calls=0
            check_dns() {{ return 0; }}
            check_mail() {{ calls=$((calls+1)); [[ "$calls" -gt {mail_results} ]]; }}
            ask_smtp() {{ echo "ASKED AGAIN FOR: $1"; CHERRY_SEED_SMTP_URL='smtps://u:right@smtp.example.org:465/'; }}
            save_answers() {{ :; }}
            {self.functions()}
            check_dns_and_mail; echo PASSED "$CHERRY_SEED_SMTP_URL"
        ''')
        return bash(script, input=stdin)

    def test_unattended_the_flag_and_the_saved_file_are_named(self):
        result = self.run_check('false', 99)
        self.assertEqual(result.returncode, 1)
        self.assertIn('--smtp-url-file', result.stderr)
        self.assertIn('/etc/cherry-seed/demo.env', result.stderr)
        self.assertIn('was not saved', result.stderr)

    def test_at_a_terminal_the_failed_account_is_asked_for_again_not_retried_unchanged(self):
        result = self.run_check('true', 1)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('ASKED AGAIN FOR: smtps://u:wrong@', result.stdout)
        self.assertIn('PASSED smtps://u:right@', result.stdout)

    def test_a_domain_that_fails_can_be_changed_at_the_prompt(self):
        script = textwrap.dedent(f'''
            die() {{ printf '%s\\n' "$1" >&2; exit "${{2:-1}}"; }}
            interactive=true; answers=/x; CHERRY_SEED_DOMAIN=dates.exmple.org; domain_re='^[a-z.]+$'; CHERRY_SEED_SMTP_URL=smtps://x@y/
            check_dns() {{ [[ "$CHERRY_SEED_DOMAIN" == dates.example.org ]]; }}
            check_mail() {{ return 0; }}
            ask_smtp() {{ :; }}
            save_answers() {{ echo "SAVED $CHERRY_SEED_DOMAIN"; }}
            {self.functions()}
            check_dns_and_mail; echo PASSED "$CHERRY_SEED_DOMAIN"
        ''')
        result = bash(script, input='dates.example.org\n')
        self.assertIn('PASSED dates.example.org', result.stdout)
        self.assertIn('SAVED dates.example.org', result.stdout)

    def test_a_mail_account_that_was_not_tried_yet_is_not_saved_with_the_answers(self):
        script = textwrap.dedent(f'''
            dry_run=false; saved_smtp='smtps://old@h/'; CHERRY_SEED_NAME=Demo; CHERRY_SEED_SMTP_URL='smtps://u:typo@h/'
            CHERRY_SEED_DOMAIN=d.example.org; redacted_smtp=x; answers=/nonexistent/a.env
            put_file() {{ printf '%s\\n' "$4"; }}
            {function_source(CHERRY, 'save_answers')}
            echo ---not-yet; save_answers no; echo ---tried; save_answers yes
        ''')
        out = bash(script).stdout
        before, after = out.split('---tried')
        self.assertNotIn('typo', before)
        self.assertIn('old@h', before)  # the one that works is not lost to one that was never tried
        self.assertNotIn('old@h', after)
        self.assertIn('CHERRY_SEED_DOMAIN=d.example.org', before)
        self.assertIn('typo', after)

    def test_the_mail_account_an_earlier_run_saved_stays_in_the_answers(self):
        script = textwrap.dedent(f'''
            dry_run=false; saved_smtp='smtps://u:good@h/'; CHERRY_SEED_SMTP_URL='smtps://u:good@h/'; answers=/x
            put_file() {{ printf '%s\\n' "$4"; }}
            {function_source(CHERRY, 'save_answers')}
            save_answers no
        ''')
        self.assertIn('good', bash(script).stdout)

    def test_the_home_keeps_the_mail_account_that_works_until_the_new_one_has_passed(self):
        with tempfile.TemporaryDirectory() as tmp:
            script = textwrap.dedent(f'''
                save_target={tmp}/home.env; file_smtp='smtps://old@h/'; skip_smtp=false; ODP_SMTP_URL='smtps://u:typo@h/'; ODP_PDS_HOST=pds.example.org
                {function_source(HOME, 'save_settings')}
                save_settings; cat "$save_target"; echo ---tried; save_settings yes; cat "$save_target"
            ''')
            before, after = bash(script).stdout.split('---tried')
        self.assertIn('ODP_PDS_HOST=pds.example.org', before)
        self.assertIn('ODP_SMTP_URL=smtps://old@h/', before)
        self.assertNotIn('typo', before)
        self.assertIn('typo', after)

    def test_a_password_is_never_on_a_command_line_when_the_mail_account_is_asked_for_again(self):
        for path, var in ((HOME, 'ODP_SMTP_URL'), (CHERRY, 'CHERRY_SEED_SMTP_URL')):
            with self.subTest(path.name), tempfile.TemporaryDirectory() as tmp:
                stub = Path(tmp) / 'python3'
                stub.write_text(f'#!/bin/bash\nprintf "%s\\n" "$*" >>{tmp}/commands\nexec {sys.executable} "$@"\n')
                stub.chmod(0o755)
                result = bash(textwrap.dedent(f'''
                    PATH={tmp}:$PATH; interactive=true; missing=()
                    {function_source(path, 'ask')}
                    {function_source(path, 'ask_smtp')}
                    ask_smtp 'smtps://me%40example.org:first-secret@smtp.example.org:465/'
                    echo "BUILT ${var}"
                '''), input='\n\n\nsecond-secret\n')
                self.assertIn('BUILT smtps://me%40example.org:second-secret@smtp.example.org:465/', result.stdout, result.stderr)
                commands = (Path(tmp) / 'commands').read_text()
                self.assertTrue(commands)
                self.assertNotIn('secret', commands)

    def test_an_address_that_cannot_be_read_does_not_stop_the_questions(self):
        for path, var in ((HOME, 'ODP_SMTP_URL'), (CHERRY, 'CHERRY_SEED_SMTP_URL')):
            for failed in ('smtps://u:pa55/word@h.example.org:465/', 'smtps://u:pa55#word@h.example.org:465/', 'smtps://u:[pa55@h.example.org:465/',
                           'smtps://u:12/34@h.example.org:465/'):
                with self.subTest(script=path.name, failed=failed):
                    result = bash(textwrap.dedent(f'''
                        set -Eeuo pipefail
                        interactive=true; missing=()
                        {function_source(path, 'ask')}
                        {function_source(path, 'ask_smtp')}
                        ask_smtp '{failed}'
                        echo "BUILT ${var}"
                    '''), input='smtp.example.org\n\nme\nb/a#d\n')
                    self.assertIn('BUILT smtps://me:b%2Fa%23d@smtp.example.org:465/', result.stdout, result.stderr)
                    self.assertNotIn('pa55', result.stdout + result.stderr)


@linux
class AuthorityEmailIsComparedBeforeAnythingIsSavedOrChanged(unittest.TestCase):
    def block(self):
        text = HOME.read_text(encoding='utf-8')
        start = text.index('# The authority account belongs to the home once it exists.')
        return text[start:text.index('save_target=', start)]

    def test_a_different_email_is_refused_in_the_early_check_and_names_what_differs(self):
        with tempfile.TemporaryDirectory() as tmp:
            authority = Path(tmp) / 'authority.env'
            authority.write_text('ODP_SPACE_AUTHORITY_PASSWORD=' + 'p' * 40 + '\nODP_SPACE_AUTHORITY_RECOVERY_DID=did:key:zabc\n'
                                 'ODP_SPACE_AUTHORITY_EMAIL=first@example.org\n')
            script = (f'config={tmp}; ODP_AUTHORITY_PASSWORD={"p" * 40}; ODP_AUTHORITY_RECOVERY_DID=did:key:zabc\n'
                      f'ODP_AUTHORITY_EMAIL=second@example.org\n{self.block()}\necho CONTINUED')
            result = bash(script)
            self.assertEqual(result.returncode, 1)
            self.assertIn('email address', result.stderr)
            self.assertIn('Nothing was changed', result.stderr)
            self.assertNotIn('CONTINUED', result.stdout)
            same = bash(script.replace('second@', 'first@'))
            self.assertIn('CONTINUED', same.stdout)

    def test_the_check_comes_before_the_first_save_of_the_settings(self):
        text = HOME.read_text(encoding='utf-8')
        self.assertLess(text.index('# The authority account belongs to the home once it exists.'), text.index('\nsave_settings\n'))

    def test_an_existing_home_keeps_its_authority_email_as_the_default(self):
        text = HOME.read_text(encoding='utf-8')
        self.assertIn("sed -n 's/^ODP_SPACE_AUTHORITY_EMAIL=//p' \"$config/authority.env\"", text)


# The generator point of P-256: a real public key.
GX = 'axfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpY'
GY = 'T-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU'


@linux
class TheAppsPublicKeyIsChecked(unittest.TestCase):
    def check(self, key):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / 'key.jwk'
            file.write_text(key if isinstance(key, str) else json.dumps(key))
            return subprocess.run([sys.executable, str(SELF_HOST / 'check-app-key.py'), str(file)], capture_output=True, text=True)

    def good(self, **change):
        key = {'kty': 'EC', 'crv': 'P-256', 'x': GX, 'y': GY, 'kid': 'app-1'}
        key.update(change)
        return {k: v for k, v in key.items() if v is not None}

    def test_a_public_p256_key_with_a_kid_is_accepted_and_printed_as_one_line(self):
        result = self.check(self.good())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), self.good())

    def test_a_private_key_is_refused_and_never_printed(self):
        result = self.check(self.good(d='A' * 43))
        self.assertEqual(result.returncode, 1)
        self.assertIn('PRIVATE', result.stderr)
        self.assertNotIn('A' * 43, result.stdout + result.stderr)

    def test_other_keys_are_refused_with_the_reason(self):
        for change, reason in ((dict(kid=None), 'kid'), (dict(crv='P-384'), 'P-256'), (dict(kty='RSA'), 'P-256'),
                               (dict(y=GX), 'not a point'), (dict(x='AAAA'), '32 bytes')):
            result = self.check(self.good(**change))
            self.assertEqual(result.returncode, 1, change)
            self.assertIn(reason, result.stderr)
        self.assertIn('not JSON', self.check('nope').stderr)

    def test_the_first_partner_entry_carries_the_name_and_key(self):
        text = HOME.read_text(encoding='utf-8')
        block = re.search(r"python3 - \"\$default_partners\" <<'PY'\nimport json, os, sys\npartner = .*?\nPY\n", text, re.S).group(0)
        code = block.split("<<'PY'\n", 1)[1].rsplit('\nPY\n', 1)[0]
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'partners.json'
            env = {**os.environ, 'ODP_PARTNER_ID': 'first-client', 'ODP_PARTNER_ORIGIN': 'https://app.example.org',
                   'ODP_PARTNER_VERIFY_URL': 'https://app.example.org/verify', 'ODP_PARTNER_SECRET': 's' * 40,
                   'ODP_PARTNER_NAME': 'First Client', 'ODP_PARTNER_PUBLIC_JWK': json.dumps(self.good())}
            subprocess.run([sys.executable, '-c', code, str(target)], env=env, check=True)
            entry = json.loads(target.read_text())['first-client']
            self.assertEqual(entry['name'], 'First Client')
            self.assertEqual(entry['profilePublicJwk'], self.good())
            target.unlink()
            subprocess.run([sys.executable, '-c', code, str(target)], env={**env, 'ODP_PARTNER_NAME': '', 'ODP_PARTNER_PUBLIC_JWK': ''}, check=True)
            self.assertNotIn('name', json.loads(target.read_text())['first-client'])

    def test_a_bad_key_file_stops_an_unattended_run_before_anything_is_written(self):
        functions = '\n'.join(function_source(HOME, name) for name in ('load_partner_key', 'ask_partner_details'))
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / 'private.jwk'
            bad.write_text(json.dumps(self.good(d='A' * 43)))
            script = (f'die() {{ printf "%s\\n" "$1" >&2; exit "${{2:-1}}"; }}\nself_host={SELF_HOST}; interactive=false\n'
                      f'ODP_PARTNER_NAME=X; ODP_PARTNER_PUBLIC_JWK_FILE={bad}\n{functions}\nask_partner_details; echo WRITTEN')
            result = bash(script)
            self.assertEqual(result.returncode, 2)
            self.assertIn('--partner-public-jwk-file', result.stderr)
            self.assertNotIn('WRITTEN', result.stdout)

    def test_the_end_of_the_run_says_which_app_cannot_share_and_how_to_fix_it(self):
        text = HOME.read_text(encoding='utf-8')
        code = re.search(r"python3 - \"\$data/admission/partners.json\" \"\$ODP_PARTNERS_FILE\" <<'PY'\n(.*?)\nPY\n", text, re.S).group(1)
        with tempfile.TemporaryDirectory() as tmp:
            partners = Path(tmp) / 'partners.json'
            partners.write_text(json.dumps({'plain': {'type': 'http-adult'}, 'full': {'name': 'Full', 'profilePublicJwk': self.good()}}))
            out = subprocess.run([sys.executable, '-c', code, str(partners), '/root/odp-partners.json'], capture_output=True, text=True).stdout
            self.assertIn('Members cannot share their profile with plain yet', out)
            self.assertNotIn('full', out)
            self.assertIn('"profilePublicJwk"', out)
            partners.write_text(json.dumps({'full': {'name': 'Full', 'profilePublicJwk': self.good()}}))
            self.assertEqual(subprocess.run([sys.executable, '-c', code, str(partners), 'x'], capture_output=True, text=True).stdout, '')


@linux
class EveryHomeAnswersTheStandbyRoute(unittest.TestCase):
    def test_a_rerun_of_the_installer_keeps_the_standby_route(self):
        with tempfile.TemporaryDirectory() as directory:
            env = dict(os.environ, ODP_PDS_HOST='pds.example.org', ODP_ACCOUNTS_HOST='accounts.example.org',
                       ODP_CONTACT_EMAIL='admin@example.org', ODP_PDS_PORT='31338', ODP_CADDY_BIN='/usr/bin/caddy')
            for _ in range(2):
                subprocess.run([sys.executable, str(SELF_HOST / 'render-home-proxy.py'), directory], env=env, check=True)
            caddy = (Path(directory) / 'Caddyfile').read_text()
            site = caddy.split('accounts.example.org {', 1)[1].split('\n}\n', 1)[0]
            self.assertIn('handle /v1/standby/* {\n    reverse_proxy 127.0.0.1:31360\n  }', site)
            self.assertIn('handle {\n    reverse_proxy 127.0.0.1:31342\n  }', site)

    def test_the_standby_document_no_longer_sends_the_operator_to_edit_the_caddyfile_by_hand(self):
        text = (ROOT / 'docs' / 'STANDBY-HOME.md').read_text(encoding='utf-8')
        self.assertIn('Nothing to add by hand', text)


def fake_docker(bin_dir, log, storage_mount, fail_dump=False):
    """A docker that answers like the app's containers and records every call."""
    stub = bin_dir / 'docker'
    dump = 'exit 1' if fail_dump else 'printf "PGDMP\\001\\012 dump of $*"'  # outside the f-string: Python 3.11 takes no backslash there
    stub.write_text(textwrap.dedent(f'''\
        #!/bin/bash
        echo "docker $*" >>{log}
        case "$1" in
          ps) echo "$*" | grep -q 'service=db' && echo dbcontainer; echo "$*" | grep -q 'service=storage' && echo storagecontainer; exit 0 ;;
          volume)
            [[ "$2" == ls ]] && echo cherry-seed-demo_storage-data
            [[ "$2" == inspect ]] && echo {storage_mount}
            exit 0 ;;
          pause|unpause) exit 0 ;;
          exec)
            shift; [[ "$1" == -i ]] && shift; shift
            case "$1" in
              psql) printf 'auth\\ninformation_schema\\nvault\\nprivate\\npublic\\nstorage\\nextensions\\n' ;;
              pg_dump) {dump} ;;
              pg_restore) cat >/dev/null ;;
              pg_dumpall) echo 'CREATE ROLE anon;' ;;
              cat) echo pgsodium-key ;;
            esac
            exit 0 ;;
        esac
        exit 0
        '''))
    stub.chmod(0o755)


@linux
class TheAppsSnapshot(unittest.TestCase):
    SCRIPT = SELF_HOST / 'cherry-seed-app-backup.sh'

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.log = self.root / 'docker.log'
        self.mount = self.root / 'volume'
        (self.mount / 'stub').mkdir(parents=True)
        (self.mount / 'stub' / 'a.txt').write_text('uploaded file')
        self.state = self.root / 'state' / 'demo'
        self.state.mkdir(parents=True)
        (self.state / 'instance.env').write_text("CS_MANAGED_KEY='secret-managed-key'\n")
        self.answers = self.root / 'etc'
        self.answers.mkdir()
        (self.answers / 'demo.env').write_text('CHERRY_SEED_NAME=Demo\n')
        self.apps = self.root / 'odp' / 'apps'
        fake_docker(self.bin, self.log, self.mount)

    def run_script(self, *args):
        env = {**os.environ, 'PATH': f'{self.bin}:{os.environ["PATH"]}', 'CHERRY_SEED_STATE_ROOT': str(self.root / 'state'),
               'CHERRY_SEED_ANSWERS_DIR': str(self.answers), 'ODP_APPS_BACKUP_DIR': str(self.apps),
               'CHERRY_SEED_BACKUP_LOCK_DIR': str(self.root)}
        return subprocess.run(['bash', str(self.SCRIPT), *args], capture_output=True, text=True, env=env, timeout=60)

    def test_it_writes_a_complete_root_only_snapshot_with_the_secrets_that_open_it(self):
        result = self.run_script('demo')
        self.assertEqual(result.returncode, 0, result.stderr)
        snapshot = self.apps / 'demo'
        for name in ('snapshot.json', 'SHA256SUMS', 'database.dump', 'vault.dump', 'pgsodium_root.key', 'storage.tar', 'instance.env', 'roles.sql', 'etc/demo.env'):
            self.assertTrue((snapshot / name).is_file(), name)
        self.assertEqual((snapshot / 'instance.env').read_text(), "CS_MANAGED_KEY='secret-managed-key'\n")
        self.assertEqual(stat.S_IMODE((snapshot / 'instance.env').stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(snapshot.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.apps.stat().st_mode), 0o700)
        with tarfile.open(snapshot / 'storage.tar') as package:
            self.assertIn('./stub/a.txt', package.getnames())
        for line in (snapshot / 'SHA256SUMS').read_text().splitlines():
            digest, name = line.split('  ', 1)
            self.assertEqual(hashlib.sha256((snapshot / name).read_bytes()).hexdigest(), digest, name)
        self.assertEqual([p.name for p in (self.root / 'odp').iterdir()], ['apps'], 'no work folder is left beside the apps')

    def test_only_the_apps_own_schemas_are_dumped_and_the_file_store_is_frozen_meanwhile(self):
        self.run_script('demo')
        log = self.log.read_text()
        dump = next(line for line in log.splitlines() if ' pg_dump ' in line and '--data-only' not in line)
        for schema in ('auth', 'private', 'public', 'storage'):
            self.assertIn(f'-n {schema}', dump)
        for schema in ('vault', 'extensions', 'information_schema'):
            self.assertNotIn(f'-n {schema}', dump)
        self.assertLess(log.index('docker pause storagecontainer'), log.index(' pg_dump '))
        self.assertLess(log.index(' pg_dump '), log.index('docker unpause storagecontainer'))

    def test_a_failed_run_leaves_yesterdays_snapshot_and_unfreezes_the_file_store(self):
        self.assertEqual(self.run_script('demo').returncode, 0)
        before = (self.apps / 'demo' / 'snapshot.json').read_text()
        (self.state / 'instance.env').write_text("CS_MANAGED_KEY='changed'\n")
        fake_docker(self.bin, self.log, self.mount, fail_dump=True)
        result = self.run_script('demo')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.apps / 'demo' / 'snapshot.json').read_text(), before)
        self.assertIn('secret-managed-key', (self.apps / 'demo' / 'instance.env').read_text())
        self.assertGreaterEqual(self.log.read_text().count('docker unpause storagecontainer'), 1)
        self.assertEqual([p.name for p in (self.root / 'odp').iterdir()], ['apps'])

    def test_a_run_that_was_killed_leaves_no_half_made_copy_and_no_frozen_file_store(self):
        left = self.root / 'odp' / '.apps-demo.new.abc123'
        left.mkdir(parents=True)
        (left / 'instance.env').write_text('secret')
        other = self.root / 'odp' / '.apps-demo-two.new.abc123'  # another app may be in the middle of its own run
        other.mkdir()
        stub = self.bin / 'docker'
        stub.write_text(stub.read_text().replace('case "$1" in', 'case "$1" in\n  inspect) echo true; exit 0 ;;', 1))
        result = self.run_script('demo')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(sorted(p.name for p in (self.root / 'odp').iterdir()), ['.apps-demo-two.new.abc123', 'apps'])
        log = self.log.read_text()
        self.assertLess(log.index('docker unpause storagecontainer'), log.index('docker pause storagecontainer'))
        self.assertEqual(log.count('docker unpause storagecontainer'), 2)

    def test_the_second_good_run_replaces_the_snapshot(self):
        self.run_script('demo')
        (self.state / 'instance.env').write_text("CS_MANAGED_KEY='rotated'\n")
        self.assertEqual(self.run_script('demo').returncode, 0)
        self.assertIn('rotated', (self.apps / 'demo' / 'instance.env').read_text())

    def test_a_snapshot_that_died_between_its_two_renames_is_put_back(self):
        self.run_script('demo')
        (self.root / 'odp' / '.apps-demo.old').parent.mkdir(exist_ok=True)
        (self.apps / 'demo').rename(self.root / 'odp' / '.apps-demo.old')
        (self.bin / 'docker').write_text('#!/bin/sh\nexit 0\n')  # this run fails, but only after the recovery
        self.assertNotEqual(self.run_script('demo').returncode, 0)
        self.assertTrue((self.apps / 'demo' / 'snapshot.json').is_file())

    def test_a_run_that_fails_between_its_two_renames_puts_yesterdays_snapshot_back_itself(self):
        self.run_script('demo')
        before = (self.apps / 'demo' / 'snapshot.json').read_text()
        # The new snapshot cannot be moved into place; every other rename works.
        (self.bin / 'mv').write_text(f'#!/bin/bash\ncase "$*" in *.apps-demo.new.*) exit 1 ;; esac\nexec {shutil.which("mv")} "$@"\n')
        (self.bin / 'mv').chmod(0o755)
        self.assertNotEqual(self.run_script('demo').returncode, 0)
        self.assertEqual((self.apps / 'demo' / 'snapshot.json').read_text(), before)
        self.assertEqual([p.name for p in (self.root / 'odp').iterdir()], ['apps'])

    def test_the_check_fails_for_no_snapshot_and_for_an_old_one_and_passes_for_a_fresh_one(self):
        missing = self.run_script('--check', 'demo')
        self.assertEqual(missing.returncode, 1)
        self.assertIn('no snapshot', missing.stderr)
        self.run_script('demo')
        self.assertEqual(self.run_script('--check', 'demo').returncode, 0)
        file = self.apps / 'demo' / 'snapshot.json'
        file.write_text(re.sub(r'"createdEpoch": \d+', '"createdEpoch": 1000', file.read_text()))
        old = self.run_script('--check', 'demo')
        self.assertEqual(old.returncode, 1)
        self.assertIn('hours old', old.stderr)

    def test_a_stopped_database_is_a_failure_not_an_empty_snapshot(self):
        (self.bin / 'docker').write_text('#!/bin/sh\nexit 0\n')
        result = self.run_script('demo')
        self.assertEqual(result.returncode, 1)
        self.assertIn('is not running', result.stderr)
        self.assertFalse((self.apps / 'demo').exists())


@linux
class TheSnapshotIsPartOfTheHomesBackup(unittest.TestCase):
    def test_a_missed_snapshot_waits_for_the_app_after_a_restart_of_the_server(self):
        text = (SELF_HOST / 'systemd' / 'cherry-seed-backup@.service').read_text(encoding='utf-8')
        self.assertRegex(text, r'(?m)^After=.*\bcherry-seed-%i\.service\b')

    def test_the_guide_removes_what_a_stopped_snapshot_leaves(self):
        text = (SELF_HOST / 'README.md').read_text(encoding='utf-8')
        self.assertIn('rm -rf /var/lib/open-dating-protocol/.apps-<slug>.*', text.split('**Remove** (one app')[1].split('## Backups')[0])

    def test_the_units_alert_like_the_other_checks_and_run_before_the_home_backup(self):
        systemd = SELF_HOST / 'systemd'
        for name in ('cherry-seed-backup@.service', 'cherry-seed-backup-check@.service'):
            text = (systemd / name).read_text()
            self.assertIn('OnFailure=odp-alert@%n.service', text)
            self.assertIn('odp-alert.py clear %n', text)
        hour = lambda name: re.search(r'OnCalendar=\*-\*-\* (\d\d):(\d\d)', (systemd / name).read_text()).groups()
        self.assertLess(hour('cherry-seed-backup@.timer'), hour('odp-pds-backup.timer'))

    def test_the_installer_installs_script_units_and_takes_the_first_snapshot(self):
        text = CHERRY.read_text(encoding='utf-8')
        for fragment in ('cherry-seed-app-backup.sh', 'cherry-seed-backup@.timer', 'cherry-seed-backup-check@.timer',
                         'systemctl enable --now "cherry-seed-backup@$slug.timer"', 'systemctl start "cherry-seed-backup@$slug.service"'):
            self.assertIn(fragment, text)

    def test_the_dry_run_lists_the_snapshot_steps(self):
        result = subprocess.run(['bash', str(CHERRY), *[f for f in APP_FLAGS if f not in ('existing', '--home', '--authority-email', 'someone-else@example.org', '--home-name', 'Another Name', '--home-pds-host', 'pds.example.org')],
                                 '--home-pds-host', 'pds.example.org', '--print-recovery-key-once'], capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('Snapshot the app\'s data every night', result.stdout)
        self.assertIn('/var/lib/open-dating-protocol/apps/demo-seed', result.stdout)
        self.assertIn('systemctl start cherry-seed-backup@demo-seed.service', result.stdout)

    def test_verify_backup_refuses_a_snapshot_without_its_database_dump(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            stage = tmp / 'stage'
            for name in ('open-dating-protocol/pds.env', 'open-dating-protocol/deploy.env', 'open-dating-protocol/authority.env',
                         'open-dating-protocol/admission.env', 'pds/x', 'admission/x', 'apps/demo/snapshot.json', 'apps/demo/SHA256SUMS'):
                (stage / name).parent.mkdir(parents=True, exist_ok=True)
                (stage / name).write_text('x')
            archive = tmp / 'odp-pds-20261228T000000Z.tar.gz'
            with tarfile.open(archive, 'w:gz') as package:
                for name in sorted(p.relative_to(stage).as_posix() for p in stage.rglob('*') if p.is_file()):
                    package.add(stage / name, arcname=name)
            (tmp / (archive.name + '.sha256')).write_text(f'{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n')
            result = subprocess.run(['bash', str(SELF_HOST / 'verify-backup.sh'), str(archive)], capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 1)
            self.assertIn('the app demo but its snapshot has no database.dump', result.stderr)


class TheOffsiteCheckReadsTheAppSnapshots(unittest.TestCase):
    def setUp(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('verify_offsite_apps', SELF_HOST / 'verify-offsite.py')
        self.verifier = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.verifier)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.restored = Path(self.temp.name)
        self.snapshot = self.restored / 'apps' / 'demo'
        self.snapshot.mkdir(parents=True)
        for name in ('database.dump', 'vault.dump'):
            (self.snapshot / name).write_bytes(b'PGDMP\x01\x0e' + b'data')
        for name in ('pgsodium_root.key', 'instance.env', 'snapshot.json'):
            (self.snapshot / name).write_text('x')
        with tarfile.open(self.snapshot / 'storage.tar', 'w') as package:
            package.add(self.snapshot / 'snapshot.json', arcname='./a')
        names = ['database.dump', 'vault.dump', 'pgsodium_root.key', 'instance.env', 'snapshot.json', 'storage.tar']
        (self.snapshot / 'SHA256SUMS').write_text(''.join(f'{hashlib.sha256((self.snapshot / n).read_bytes()).hexdigest()}  ./{n}\n' for n in names))

    def test_a_complete_snapshot_is_counted_and_a_home_without_apps_is_valid(self):
        self.assertEqual(self.verifier.check_apps(self.restored), 1)
        shutil.rmtree(self.restored / 'apps')
        self.assertEqual(self.verifier.check_apps(self.restored), 0)

    def test_a_missing_file_a_changed_file_and_a_foreign_dump_are_refused(self):
        (self.snapshot / 'instance.env').write_text('changed')
        with self.assertRaisesRegex(ValueError, 'does not match its checksums'):
            self.verifier.check_apps(self.restored)
        (self.snapshot / 'instance.env').write_text('x')
        (self.snapshot / 'vault.dump').write_bytes(b'not a dump')
        sums = (self.snapshot / 'SHA256SUMS')
        sums.write_text(re.sub(r'^\w+(  \./vault\.dump)$', hashlib.sha256(b'not a dump').hexdigest() + r'\1', sums.read_text(), flags=re.M))
        with self.assertRaisesRegex(ValueError, 'not a database dump'):
            self.verifier.check_apps(self.restored)
        (self.snapshot / 'storage.tar').unlink()
        with self.assertRaisesRegex(ValueError, 'lacks storage.tar'):
            self.verifier.check_apps(self.restored)


@linux
class TheRestoreRefusesWhatItCannotTrust(unittest.TestCase):
    SCRIPT = SELF_HOST / 'restore-cherry-seed.sh'

    def snapshot(self, tmp):
        snapshot = Path(tmp) / 'apps' / 'demo'
        snapshot.mkdir(parents=True)
        for name in ('snapshot.json', 'database.dump', 'vault.dump', 'pgsodium_root.key', 'storage.tar'):
            (snapshot / name).write_text('x')
        (snapshot / 'instance.env').write_text("CS_SLUG='demo'\n")
        (snapshot / 'SHA256SUMS').write_text(''.join(f'{hashlib.sha256((snapshot / n).read_bytes()).hexdigest()}  ./{n}\n'
                                                      for n in ('snapshot.json', 'database.dump', 'vault.dump', 'pgsodium_root.key', 'storage.tar', 'instance.env')))
        return snapshot

    def run_restore(self, slug, snapshot, tmp):
        stub = Path(tmp) / 'bin'
        stub.mkdir(exist_ok=True)
        (stub / 'docker').write_text('#!/bin/sh\nexit 0\n')
        (stub / 'docker').chmod(0o755)
        env = {**os.environ, 'PATH': f'{stub}:{os.environ["PATH"]}', 'CHERRY_SEED_STATE_ROOT': f'{tmp}/state', 'CHERRY_SEED_ANSWERS_DIR': f'{tmp}/etc'}
        return subprocess.run(['bash', str(self.SCRIPT), slug, str(snapshot)], capture_output=True, text=True, env=env, timeout=60)

    def test_an_incomplete_snapshot_a_changed_snapshot_and_another_apps_snapshot_are_refused_before_anything_is_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            snapshot = self.snapshot(tmp)
            (snapshot / 'vault.dump').unlink()
            self.assertIn('has no vault.dump', self.run_restore('demo', snapshot, tmp).stderr)
            (snapshot / 'vault.dump').write_text('x')
            (snapshot / 'database.dump').write_text('changed')
            self.assertIn('does not match its checksums', self.run_restore('demo', snapshot, tmp).stderr)
            (snapshot / 'database.dump').write_text('x')
            self.assertIn('not of the app other', self.run_restore('other', snapshot, tmp).stderr)
            self.assertFalse((Path(tmp) / 'state').exists())


@root
class AnUnfinishedRestoreCanBeRunAgain(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.tmp = Path(self.temp.name)
        self.state = self.tmp / 'state' / 'demo'
        self.volumes = self.tmp / 'volumes'  # there while Docker has volumes of the app
        self.fail = self.tmp / 'fail'        # there while the database refuses the dump
        self.mount = self.tmp / 'mount'
        self.mount.mkdir()
        self.snapshot = self.tmp / 'apps' / 'demo'
        (self.snapshot / 'etc').mkdir(parents=True)
        for name in ('snapshot.json', 'database.dump', 'vault.dump', 'pgsodium_root.key'):
            (self.snapshot / name).write_text('x')
        (self.snapshot / 'instance.env').write_text("CS_SLUG='demo'\n")
        (self.snapshot / 'etc' / 'demo.env').write_text('CHERRY_SEED_NAME=Demo\n')
        with tarfile.open(self.snapshot / 'storage.tar', 'w') as package:
            package.add(self.snapshot / 'snapshot.json', arcname='./a')
        (self.snapshot / 'SHA256SUMS').write_text(''.join(
            f'{hashlib.sha256(p.read_bytes()).hexdigest()}  ./{p.relative_to(self.snapshot)}\n' for p in sorted(self.snapshot.rglob('*')) if p.is_file() and p.name != 'SHA256SUMS'))
        stub = self.tmp / 'bin' / 'docker'
        stub.parent.mkdir()
        stub.write_text(textwrap.dedent(f'''\
            #!/bin/bash
            case "$1 $2" in
              'volume ls') [[ ! -e {self.volumes} ]] || echo demo_storage-data ;;
              'volume rm') rm {self.volumes} ;;
              'volume inspect') echo {self.mount} ;;
              'compose '*) case "$*" in *' up '*) touch {self.volumes} ;; *' ps '*) echo dbcontainer ;; esac ;;
              'exec '*) [[ "$2" != -i ]] || cat >/dev/null; case "$*" in *pg_restore*) [[ ! -e {self.fail} ]] ;; esac ;;
            esac
        '''))
        stub.chmod(0o755)

    def restore(self):
        env = {**os.environ, 'PATH': f'{self.tmp}/bin:{os.environ["PATH"]}', 'CHERRY_SEED_STATE_ROOT': f'{self.tmp}/state', 'CHERRY_SEED_ANSWERS_DIR': f'{self.tmp}/etc'}
        return subprocess.run(['bash', str(SELF_HOST / 'restore-cherry-seed.sh'), 'demo', str(self.snapshot)], capture_output=True, text=True, env=env, timeout=60)

    def test_a_restore_that_fails_removes_what_it_created_and_the_same_command_then_works(self):
        self.fail.touch()
        failed = self.restore()
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn('you can run it again', failed.stderr)
        self.assertEqual([self.volumes.exists(), self.state.exists(), (self.tmp / 'etc').exists()], [False, False, False])
        self.fail.unlink()
        again = self.restore()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual([p.name for p in self.state.iterdir()], ['instance.env'])
        self.assertEqual((self.tmp / 'etc' / 'demo.env').read_text(), 'CHERRY_SEED_NAME=Demo\n')
        self.assertTrue((self.mount / 'a').is_file())

    def test_a_restore_that_was_killed_is_cleared_first_but_an_app_with_data_is_never_touched(self):
        self.state.mkdir(parents=True)
        (self.state / 'instance.env.restoring').write_text('half')
        self.volumes.touch()
        again = self.restore()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn('start over', again.stdout)
        for leftover in (False, True):  # also when a leftover of a restore lies beside an app that runs
            if leftover:
                (self.state / 'instance.env.restoring').write_text('half')
            refused = self.restore()
            self.assertEqual(refused.returncode, 1)
            self.assertIn('already has data', refused.stderr)
            self.assertTrue(self.volumes.exists())
            self.assertTrue((self.state / 'instance.env').is_file())

    def test_saved_answers_that_differ_are_kept_beside_the_restored_ones(self):
        (self.tmp / 'etc').mkdir()
        (self.tmp / 'etc' / 'demo.env').write_text('CHERRY_SEED_NAME=Other\n')
        self.assertEqual(self.restore().returncode, 0)
        self.assertEqual((self.tmp / 'etc' / 'demo.env').read_text(), 'CHERRY_SEED_NAME=Demo\n')
        self.assertEqual((self.tmp / 'etc' / 'demo.env.before-restore').read_text(), 'CHERRY_SEED_NAME=Other\n')


class TheDocumentsMatchTheInstallers(unittest.TestCase):
    def test_every_unit_the_remove_section_names_exists(self):
        text = (SELF_HOST / 'FULL-HOME.md').read_text(encoding='utf-8')
        section = text.split('### Remove a home', 1)[1].split('### What gets installed', 1)[0]
        written = ''.join(path.read_text(encoding='utf-8') for path in (SELF_HOST / 'install.sh', SELF_HOST / 'install-home.sh'))
        shipped = {path.name for path in (SELF_HOST / 'systemd').iterdir()} | {'odp-authority-service.service'}
        shipped |= {path.name for path in (ROOT / 'deploy' / 'authority-service').iterdir() if path.suffix in ('.service', '.timer')}
        shipped |= {'odp-caddy.service', 'odp-standby-service.service'}  # the standby service is documented in docs/STANDBY-HOME.md
        for unit in sorted(set(re.findall(r'odp-[a-z-]+(?:@)?\.(?:service|timer)', section))):
            self.assertIn(unit, shipped, unit)
        for user in re.findall(r'userdel (odp-[a-z-]+)', section):
            self.assertRegex(written, rf'{user}\b')

    def test_the_full_home_guide_uses_the_recovery_key_command_that_runs_on_a_fresh_clone(self):
        text = (SELF_HOST / 'FULL-HOME.md').read_text(encoding='utf-8')
        self.assertIn('python3 deploy/self-host/make-recovery-key.py /secure/location/key.json', text)
        self.assertNotIn('node deploy/authority-service/create-recovery-key.mjs /secure', text)
        self.assertIn('install-cherry-seed.sh', text.split('For people')[0])
        self.assertIn('401', text)
        self.assertIn('empty body', text)

    @linux
    def test_the_recovery_key_script_runs_with_only_python_and_openssl(self):
        if not shutil.which('openssl'):
            self.skipTest('openssl is required')
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'key.json'
            result = subprocess.run([sys.executable, '-I', str(SELF_HOST / 'make-recovery-key.py'), str(target)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertRegex(result.stdout.strip(), r'^did:key:zQ3')
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)


if __name__ == '__main__':
    unittest.main()
