"""install-home.sh, run for real on a server that already has its home, against stand-in commands (Linux only).

The script text is the real one with its fixed paths pointed into a temporary directory; the scripts it calls that have
tests of their own (install.sh, install-authority.sh, install-prerequisites.sh) are stand-ins here.
"""
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

import installer_stubs as stubs

ROOT = Path(__file__).resolve().parents[1]
PRODUCTION = ROOT / 'deploy' / 'self-host' / 'install-production-authority.sh'
# A stand-in that also notes whether the lock of the backup is held while it is called.
NOTE_LOCK = '''
if flock -n "$ODP_PDS_LOCK" true; then state=free; else state=held; fi
'''


@unittest.skipIf(os.name == 'nt', 'bash only')
class HomeRuns(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin, self.state = self.root / 'bin', self.root / 'state'
        self.config, self.data = self.root / 'etc-odp', self.root / 'lib-odp'
        self.pds, self.app = self.root / 'opt-pds', self.root / 'opt-app'
        for path in (self.bin, self.state, self.config, self.data / 'pds', self.data / 'admission', self.pds, self.app / 'node_modules', self.root / 'systemd'):
            path.mkdir(parents=True)
        self.lock = self.root / 'lock'
        self.make_stubs()
        self.make_tree()
        self.lay_out_the_home()

    def make_stubs(self):
        stubs.standard_stubs(self.bin)
        stubs.write_stub(self.bin, 'id', '[[ "$1" == odp-* ]] && exit 0\nexec /usr/bin/id "$@"\n')
        # The accounts of the services do not exist on the machine of the test; the log shows what would be given to them.
        stubs.write_stub(self.bin, 'chown', NOTE_LOCK + 'echo "lock $state: chown $*" >>"$STUB_LOG"\n')
        stubs.write_stub(self.bin, 'install', '''
arguments=()
while (($#)); do
  case "$1" in -o|-g) shift 2 ;; *) arguments+=("$1"); shift ;; esac
done
exec /usr/bin/install "${arguments[@]}"
''')
        stubs.write_stub(self.bin, 'docker', NOTE_LOCK + 'echo "lock $state: docker $*" >>"$STUB_LOG"\n')
        stubs.write_stub(self.bin, 'systemctl', NOTE_LOCK + 'echo "lock $state: systemctl $*" >>"$STUB_LOG"\n')
        stubs.write_stub(self.bin, 'curl', 'for a in "$@"; do [[ "$a" != --write-out ]] || printf 200; done\nexit 0\n')
        stubs.write_stub(self.bin, 'caddy', 'exit 0\n')
        stubs.write_stub(self.bin, 'node', '[[ "$1" != -p ]] || echo 24\n[[ "$1" != */register-client.mjs ]] || echo token >"$4"\nexit 0\n')
        stubs.write_stub(self.bin, 'npm', '''
rm -rf node_modules
[[ ! -f "$STUB_STATE/npm-fails" ]] || { echo 'npm error network request failed' >&2; exit 1; }
[[ -f package.json && -f package-lock.json ]] || exit 1
mkdir node_modules; echo new >node_modules/version
''')

    def make_tree(self):
        tree = self.root / 'tree'
        for name in ('deploy/self-host', 'deploy/authority-service', 'fixtures'):
            shutil.copytree(ROOT / name, tree / name, ignore=shutil.ignore_patterns('node_modules'))
        self.self_host = tree / 'deploy' / 'self-host'
        for name in ('install.sh', 'install-authority.sh', 'install-prerequisites.sh'):
            (self.self_host / name).write_text(f'#!/bin/bash\necho "{name} $*" >>"$STUB_LOG"\n', encoding='utf-8')
        self.settings, self.partners = self.root / 'odp-home.env', self.root / 'odp-partners.json'
        text = (self.self_host / 'install-home.sh').read_text(encoding='utf-8')
        for old, new in (('/etc/open-dating-protocol', self.config), ('/opt/open-dating-protocol-pds', self.pds),
                         ('/opt/open-dating-protocol-admission', self.app), ('/var/lib/open-dating-protocol', self.data),
                         ('/root/odp-home.env', self.settings), ('/root/odp-partners.json', self.partners),
                         ('/etc/systemd/system', self.root / 'systemd'), ('== 0:600', f'== {os.getuid()}:600')):
            self.assertIn(old, text)
            text = text.replace(old, str(new))
        text = text.replace('[[ "${EUID:-$(id -u)}" -eq 0 ]] ||', 'true ||')
        (self.self_host / 'install-home.sh').write_text(text, encoding='utf-8')

    def private(self, path, text):
        path.write_text(textwrap.dedent(text), encoding='utf-8')
        path.chmod(0o600)

    def lay_out_the_home(self):
        self.private(self.config / 'pds.env', '''\
            PDS_HOSTNAME=pds.example.org
            PDS_SERVICE_NAME=The Home
            PDS_ADMIN_PASSWORD=admin
            ''')
        self.private(self.config / 'deploy.env', 'PDS_LOCAL_PORT=31400\n')
        self.private(self.config / 'authority.env', f'''\
            ODP_SPACE_AUTHORITY_PASSWORD={'p' * 40}
            ODP_SPACE_AUTHORITY_RECOVERY_DID=did:key:z{'A' * 40}
            ODP_SPACE_AUTHORITY_EMAIL=ops@example.org
            ''')
        self.private(self.config / 'admission.env', 'ODP_ACCOUNTS_ORIGIN=https://accounts.example.org\nODP_HOME_APP_ID=first-app\n')
        self.private(self.config / 'space.json', '{"spaceUri": "at:space/x", "authorityDid": "did:plc:x", "authorityHandle": "authority.pds.example.org"}')
        self.private(self.partners, '{"first-app": {"type": "http-adult", "origin": "https://app.example.org", "verifyUrl": "https://app.example.org/v", "secret": "%s"}}' % ('s' * 40))
        self.private(self.settings, f'''\
            ODP_PDS_HOST=pds.example.org
            ODP_ACCOUNTS_HOST=accounts.example.org
            ODP_HOME_NAME=The\\ Home
            ODP_CONTACT_EMAIL=ops@example.org
            ODP_EMAIL_FROM=no-reply@example.org
            ODP_SMTP_URL=smtps://u:p@smtp.example.org:465/
            ODP_PARTNERS_FILE={self.partners}
            ODP_PDS_PORT=31400
            ''')
        (self.app / 'node_modules' / 'version').write_text('old\n', encoding='utf-8')
        (self.app / 'server.mjs').write_text('// the service that runs\n', encoding='utf-8')
        (self.data / 'admission' / 'admission.sqlite').write_text('members', encoding='utf-8')

    def update(self, *args, **env):
        return stubs.run_bash('exec bash "$@"', self.bin, self.state, {'ODP_PDS_LOCK': str(self.lock), **env},
                              [self.self_host / 'install-home.sh', '--non-interactive', '--skip-dns-check', '--skip-smtp-check', '--skip-partner-check', *args])

    def log(self):
        return stubs.log_lines(self.state)

    def files(self):
        return {str(path): path.read_bytes() for folder in (self.config, self.data, self.app, self.pds, self.root / 'systemd')
                for path in sorted(folder.rglob('*')) if path.is_file()} | {str(self.settings): self.settings.read_bytes(), str(self.partners): self.partners.read_bytes()}

    # The update as such

    def test_an_update_needs_no_answers_and_a_second_one_changes_nothing(self):
        done = self.update()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual((self.app / 'node_modules' / 'version').read_text(encoding='utf-8'), 'new\n')
        self.assertEqual((self.app / 'server.mjs').read_bytes(), (ROOT / 'deploy' / 'authority-service' / 'server.mjs').read_bytes())
        self.assertEqual([p.name for p in self.app.iterdir() if p.name.startswith('.')], [])
        before = self.files()
        again = self.update()
        self.assertEqual(again.returncode, 0, again.stdout + again.stderr)
        self.assertEqual(self.files(), before)

    # Names and port that belong to the home

    def test_another_name_or_port_is_refused_before_it_is_saved_and_the_next_update_works(self):
        for flag, value, right in (('--pds-host', 'pds.other.org', 'pds.example.org'), ('--accounts-host', 'accounts.other.org', 'accounts.example.org'),
                                   ('--pds-port', '31999', '31400')):
            with self.subTest(flag):
                before = self.files()
                done = self.update(flag, value)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                for word in (flag, value, right, str(self.settings), 'Nothing was changed'):
                    self.assertIn(word, done.stderr)
                self.assertEqual(self.files(), before)
        self.assertEqual(self.update().returncode, 0)

    def test_a_wrong_name_typed_at_the_prompt_is_not_saved(self):
        text = (self.self_host / 'install-home.sh').read_text(encoding='utf-8')
        functions = '\n'.join(re.search(rf'^{name}\(\) \{{[^\n]*\n.*?^\}}\n', text, re.S | re.M).group(0) for name in ('home_differs', 'check_outside_the_server'))
        script = textwrap.dedent(f'''
            config={self.config}; interactive=true; domain='^[a-z.]+$'; ODP_PDS_HOST=pds.example.org; ODP_ACCOUNTS_HOST=accounts.example.org; ODP_PDS_PORT=31400
            calls=0
            preflight() {{ [[ "$1" != dns ]] || (( ++calls > 1 )); }}
            save_settings() {{ echo "SAVED $ODP_PDS_HOST $ODP_ACCOUNTS_HOST"; }}
            ''') + functions + '\ncheck_outside_the_server; echo "PASSED $ODP_PDS_HOST $ODP_ACCOUNTS_HOST"'
        done = subprocess.run(['bash', '-c', script], input='pds.other.org\naccounts.other.org\n', capture_output=True, text=True, timeout=60)
        self.assertIn('PASSED pds.example.org accounts.example.org', done.stdout, done.stderr)
        self.assertNotIn('SAVED', done.stdout)
        self.assertIn('its account server is pds.example.org', done.stdout)

    # Data of the Spaces alpha

    def test_data_of_the_alpha_is_refused_before_anything_is_changed(self):
        database = sqlite3.connect(self.data / 'pds' / 'account.sqlite')
        database.execute('CREATE TABLE kem_key_backfill_lease (id INTEGER)')
        database.commit()
        database.close()
        before = self.files()
        done = self.update()
        self.assertEqual(done.returncode, 1)
        self.assertIn('docs/ACCOUNT-MIGRATION.md', done.stderr)
        self.assertEqual(self.files(), before)
        self.assertEqual([line for line in self.log() if line.startswith(('docker', 'npm', 'systemctl', 'install.sh'))], [])

    # The account service: its packages, its data and the lock

    def test_packages_that_cannot_be_downloaded_leave_the_running_service_as_it_was(self):
        (self.state / 'npm-fails').write_text('', encoding='utf-8')
        done = self.update()
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('npm error network request failed', done.stderr)
        self.assertIn('was not changed', done.stderr)
        self.assertEqual({path.relative_to(self.app).as_posix(): path.read_text(encoding='utf-8') for path in self.app.rglob('*') if path.is_file()},
                         {'node_modules/version': 'old\n', 'server.mjs': '// the service that runs\n'})
        self.assertFalse(any('odp-authority-service' in line for line in self.log()))
        (self.state / 'npm-fails').unlink()
        self.assertEqual(self.update().returncode, 0)
        self.assertEqual((self.app / 'node_modules' / 'version').read_text(encoding='utf-8'), 'new\n')

    def test_packages_left_under_their_old_name_by_a_stopped_run_are_not_lost_when_the_download_fails(self):
        (self.app / 'node_modules').rename(self.app / '.packages-old')
        (self.state / 'npm-fails').write_text('', encoding='utf-8')
        self.assertNotEqual(self.update().returncode, 0)
        self.assertEqual((self.app / 'node_modules' / 'version').read_text(encoding='utf-8'), 'old\n')

    def test_the_admission_data_is_given_to_the_local_account_before_the_service_starts(self):
        self.assertEqual(self.update().returncode, 0)
        log = self.log()
        given = log.index(f'chown -hR odp-admission:odp-admission {self.data}/admission')
        self.assertLess(given, next(i for i, line in enumerate(log) if line.startswith('systemctl') and 'odp-authority-service' in line))

    def test_the_server_and_the_service_are_started_only_while_the_lock_of_the_backup_is_held(self):
        done = self.update()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        noted = [line for line in self.log() if line.startswith('lock ') and (' up ' in line or 'odp-authority-service' in line or 'chown' in line)]
        self.assertGreaterEqual(len(noted), 4, noted)
        self.assertEqual([line for line in noted if not line.startswith('lock held')], [])
        self.assertEqual(subprocess.run(['flock', '-n', str(self.lock), 'true']).returncode, 0, 'the lock is free at the end')

    def test_an_update_during_a_backup_says_so_and_waits(self):
        holder = subprocess.Popen(['bash', '-c', f'exec 9>"{self.lock}"; flock 9; echo held; sleep 3; echo "backup finished" >>"{self.state}/calls.log"'],
                                  stdout=subprocess.PIPE, text=True)
        self.addCleanup(holder.wait)
        self.addCleanup(holder.stdout.close)
        self.assertEqual(holder.stdout.readline().strip(), 'held')
        done = self.update()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn('Waiting for it to finish', done.stderr)
        log = self.log()
        self.assertLess(log.index('backup finished'), next(i for i, line in enumerate(log) if line.startswith('docker')))


class TheOverlayForTheFirstHome(unittest.TestCase):
    """install-production-authority.sh needs that one server, so its order is read from its text."""

    def setUp(self):
        self.text = PRODUCTION.read_text(encoding='utf-8')

    def before(self, *parts):
        places = [self.text.index(part) for part in parts]
        self.assertEqual(places, sorted(places), parts)

    def test_alpha_data_is_refused_before_the_first_change(self):
        self.before('require_recent_compose\n', 'pds_refuse_alpha_data "$DATA/pds"', 'pds_take_lock\n', 'pds_ensure_run_as')

    def test_the_packages_are_complete_before_the_service_files_change_and_the_service_is_not_stopped_for_them(self):
        self.before('install_service_packages "$SOURCE/deploy/authority-service" "$APP"', '"$APP/server.mjs"')
        self.assertNotIn('systemctl stop odp-authority-service', self.text)
        self.assertNotIn('npm ci', self.text)

    def test_the_data_and_the_restart_of_the_service_are_under_the_lock_of_the_backup(self):
        second = self.text.rindex('pds_take_lock\n')
        self.assertGreater(second, self.text.index('pds_release_lock\n'))
        self.assertLess(second, self.text.index('chown -hR odp-admission:odp-admission "$DATA/admission"'))
        self.before('chown -hR odp-admission:odp-admission "$DATA/admission"', '"$DATA/admission/partners.json"\n', 'systemctl restart odp-authority-service.service')
        self.assertLess(self.text.index('systemctl restart odp-authority-service.service'), self.text.rindex('pds_release_lock\n'))
        self.assertLess(self.text.rindex('pds_release_lock\n'), self.text.index('systemctl start odp-authority-health.service'))


if __name__ == '__main__':
    unittest.main()
