"""install-cherry-seed.sh, run for real beside a home and beside other apps, against stand-in commands (Linux only).

The script and lib.mjs are the real ones, with the fixed paths pointed into a temporary directory. install-home.sh is a
stand-in that does what matters here: it saves the partners file it was given and copies it to the account service.
"""
import json
import os
import shutil
import socket
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

import installer_stubs as stubs

ROOT = Path(__file__).resolve().parents[1]
SELF_HOST = ROOT / 'deploy' / 'self-host'
HOME_STAND_IN = r'''#!/bin/bash
echo "install-home.sh $*" >>"$STUB_LOG"
settings="$ODP_TEST_ROOT/root/odp-home.env"
while (($#)); do
  case "$1" in
    --partners-file) partners="$2"; shift 2 ;;
    /*) settings="$1"; shift ;;
    *) shift ;;
  esac
done
touch "$settings"; chmod 600 "$settings"
sed -i '/^ODP_PARTNERS_FILE=/d' "$settings"; echo "ODP_PARTNERS_FILE=$partners" >>"$settings"
mkdir -p "$ODP_TEST_ROOT/var-odp/admission"
cp "$partners" "$ODP_TEST_ROOT/var-odp/admission/partners.json"
[[ -f "$ODP_TEST_ROOT/etc-odp/pds.env" ]] || echo PDS_HOSTNAME=pds.example.org >"$ODP_TEST_ROOT/etc-odp/pds.env"
echo '{"spaceUri": "at:space/did:plc:x/com.opendatingprotocol.datingSpace/main"}' >"$ODP_TEST_ROOT/etc-odp/space.json"
'''


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return str(sock.getsockname()[1])


@unittest.skipIf(os.name == 'nt' or not shutil.which('node'), 'bash and node')
class AppRuns(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin, self.state = self.root / 'bin', self.root / 'state'
        self.etc, self.data, self.home = self.root / 'etc-odp', self.root / 'var-odp', self.root / 'root'
        for path in (self.bin, self.state, self.home, self.root / 'systemd'):
            path.mkdir()
        stubs.standard_stubs(self.bin)
        stubs.write_stub(self.bin, 'docker', 'exit 0\n')
        stubs.write_stub(self.bin, 'curl', 'exit 0\n')
        stubs.write_stub(self.bin, 'caddy', '[[ ! -f "$STUB_STATE/caddy-refuses" ]] || { echo "Error: ambiguous site definition" >&2; exit 1; }\n')
        folder = self.root / 'checkout' / 'deploy' / 'self-host'
        shutil.copytree(SELF_HOST, folder)
        shutil.copytree(ROOT / 'deploy' / 'cherry-seed', self.root / 'checkout' / 'deploy' / 'cherry-seed', ignore=shutil.ignore_patterns('node_modules'))
        (self.root / 'checkout' / 'apps').symlink_to(ROOT / 'apps')  # lib.mjs reads the look presets there
        (folder / 'install-prerequisites.sh').write_text('#!/bin/bash\n', encoding='utf-8')
        (folder / 'install-home.sh').write_text(HOME_STAND_IN, encoding='utf-8')
        self.script = folder / 'install-cherry-seed.sh'
        text = self.script.read_text(encoding='utf-8')
        for old, new in (('home_config=/etc/open-dating-protocol', f'home_config={self.etc}'), ('home_data=/var/lib/open-dating-protocol', f'home_data={self.data}'),
                         ('answers_dir=/etc/cherry-seed', f'answers_dir={self.root}/etc-cs'), ('state_root=/var/lib/cherry-seed', f'state_root={self.root}/var-lib/cherry-seed'),
                         ('=/root/odp-', f'={self.home}/odp-'), ('backup_script=/opt', f'backup_script={self.root}/opt'), ('/etc/systemd/system', f'{self.root}/systemd'),
                         ('== 0:600', f'== {os.getuid()}:600'), ('0600 root:root', f'0600 {os.getuid()}:{os.getgid()}'), ('0644 root:root', f'0644 {os.getuid()}:{os.getgid()}'),
                         ('[[ "${EUID:-$(id -u)}" -eq 0 ]] ||', 'true ||')):
            self.assertIn(old, text)
            text = text.replace(old, new)
        self.script.write_text(text, encoding='utf-8')
        (self.root / 'var-lib').mkdir()

    def private(self, path, text):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')
        path.chmod(0o600)
        return path

    def lay_out_a_home(self, partners, saved=None, live=None):
        """A home its operator set up: `saved` is the file its settings name, `live` the copy the account service reads."""
        saved = saved or self.home / 'odp-partners.json'
        self.private(self.etc / 'pds.env', 'PDS_HOSTNAME=pds.example.org\nPDS_SERVICE_NAME=The Home\n')
        self.private(self.etc / 'authority.env', 'ODP_SPACE_AUTHORITY_EMAIL=owner@example.org\n')
        self.private(self.etc / 'admission.env', 'ODP_ACCOUNTS_ORIGIN=https://login.example.org\n')
        (self.etc / 'sites').mkdir()
        (self.etc / 'Caddyfile').write_text(f'{{\n  admin off\n}}\n\npds.example.org, *.pds.example.org {{\n  respond ok\n}}\n\nlogin.example.org {{\n  respond ok\n}}\n\nimport {self.etc}/sites/*.caddy\n', encoding='utf-8')
        self.private(self.home / 'odp-home.env', f'ODP_PDS_HOST=pds.example.org\nODP_HOME_NAME=The\\ Home\nODP_PARTNERS_FILE={saved}\n')
        self.private(self.data / 'admission' / 'partners.json', json.dumps({name: {} for name in (live or partners)}))
        if partners is not None:
            self.private(saved, json.dumps({name: {} for name in partners}))

    def install(self, *args, name='New App', domain='new.example.net', home='local'):
        flags = ['--non-interactive', '--skip-dns-check', '--skip-smtp-check', '--name', name, '--domain', domain, '--contact-email', 'ops@example.net',
                 '--email-from', 'hello@example.net', '--home', home, '--home-pds-host', 'pds.example.org', '--recovery-did', 'did:key:z' + 'A' * 40,
                 '--smtp-url', 'smtps://u:p@smtp.example.net:465/']
        if not (self.root / 'etc-cs' / f'{name.lower().replace(" ", "-")}.env').exists():
            flags += ['--app-port', free_port(), '--api-port', free_port()]
        return stubs.run_bash('exec bash "$@"', self.bin, self.state, {'ODP_TEST_ROOT': str(self.root)}, [self.script, *flags, *args])

    def installed(self, *args, **answers):
        done = self.install(*args, **answers)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        return done

    def home_call(self):
        return [line for line in stubs.log_lines(self.state) if line.startswith('install-home.sh ')][-1]

    def apps(self, path=None):
        return sorted(json.loads((path or self.data / 'admission' / 'partners.json').read_text(encoding='utf-8')))

    def everything(self):
        return {str(path.relative_to(self.root)): (path.read_bytes(), stat.S_IMODE(path.stat().st_mode))
                for folder in (self.etc, self.data, self.home, self.root / 'etc-cs', self.root / 'var-lib', self.root / 'systemd')
                if folder.exists() for path in folder.rglob('*') if path.is_file()}

    # The apps the home already has

    def test_every_app_of_the_home_stays_and_one_that_was_taken_out_does_not_come_back(self):
        # An old file at the default path still holds an app the operator took out; the home reads another file.
        own = self.root / 'etc' / 'odp-partners.json'
        self.lay_out_a_home(['first-app', 'second-app'], saved=own)
        self.private(self.home / 'odp-partners.json', json.dumps({'first-app': {}, 'taken-out': {}}))
        self.installed()
        self.assertEqual(self.apps(), ['first-app', 'new-app', 'second-app'])
        self.assertEqual(self.apps(own), ['first-app', 'new-app', 'second-app'])
        self.assertIn('taken-out', self.apps(self.home / 'odp-partners.json'))

    def test_an_old_file_at_the_default_path_does_not_replace_the_file_an_older_installer_named(self):
        self.lay_out_a_home(['first-app', 'second-app'], saved=self.root / 'etc-cs' / 'first-app.partners.json')
        self.private(self.home / 'odp-partners.json', json.dumps({'taken-out': {}}))
        for home in ('existing', 'local'):
            self.installed(home=home)
            self.assertEqual(self.apps(), ['first-app', 'new-app', 'second-app'])
        self.assertEqual(self.apps(self.home / 'odp-partners.json'), ['first-app', 'new-app', 'second-app'])

    def test_an_app_taken_out_of_the_saved_file_stays_out_although_the_service_still_has_it(self):
        self.lay_out_a_home(['first-app'], live=['first-app', 'taken-out'])
        self.installed()
        self.assertEqual(self.apps(), ['first-app', 'new-app'])

    def test_without_the_saved_file_the_apps_come_from_the_copy_the_service_runs_on(self):
        self.lay_out_a_home(None, saved=self.root / 'etc-cs' / 'gone.partners.json', live=['first-app', 'second-app'])
        self.private(self.home / 'odp-partners.json', json.dumps({'taken-out': {}}))
        self.installed()
        self.assertEqual(self.apps(), ['first-app', 'new-app', 'second-app'])

    # A home that is already here

    def test_local_on_a_server_that_has_this_home_leaves_the_homes_own_answers_alone(self):
        self.lay_out_a_home(['first-app'])
        done = self.installed('--home-name', 'New App', '--authority-email', 'ops@example.net', '--home-accounts-host', 'accounts.example.org')
        self.assertEqual(len([line for line in done.stdout.splitlines() if 'pds.example.org is already on this server' in line]), 1, done.stdout)
        for flag in ('--home-name', '--contact-email', '--email-from', '--authority-email', '--pds-host', '--accounts-host', '--recovery-did'):
            self.assertNotIn(flag, self.home_call())
        instance = (self.root / 'var-lib' / 'cherry-seed' / 'new-app' / 'instance.env').read_text(encoding='utf-8')
        self.assertIn('login.example.org', instance)
        self.assertNotIn('accounts.example.org', instance)

    def test_a_fresh_server_gets_its_home_and_the_next_run_changes_nothing(self):
        self.installed()
        self.assertIn('--pds-host pds.example.org', self.home_call())
        self.assertIn('--contact-email ops@example.net', self.home_call())
        self.private(self.etc / 'admission.env', 'ODP_ACCOUNTS_ORIGIN=https://accounts.example.org\n')
        self.private(self.etc / 'pds.env', 'PDS_HOSTNAME=pds.example.org\nPDS_SERVICE_NAME=New App\n')
        self.installed()  # from here on the home is there
        self.assertNotIn('--pds-host', self.home_call())
        before = self.everything()
        self.installed()
        self.assertEqual(self.everything(), before)

    def test_a_server_with_only_the_pds_gets_the_rest_of_the_home(self):
        self.private(self.etc / 'pds.env', 'PDS_HOSTNAME=pds.example.org\nPDS_SERVICE_NAME=pds.example.org\n')
        self.installed()
        self.assertIn('--home-app-id new-app', self.home_call())
        self.assertIn('--contact-email ops@example.net', self.home_call())

    def test_a_second_home_on_one_server_is_refused_before_anything_is_changed(self):
        self.lay_out_a_home(['first-app'])
        before = self.everything()
        done = self.install('--home-pds-host', 'pds.other.org')
        self.assertEqual(done.returncode, 2, done.stdout + done.stderr)
        self.assertIn('--home existing --home-pds-host pds.example.org', done.stderr)
        self.assertEqual(self.everything(), before)

    def test_a_home_with_data_of_the_alpha_is_refused_before_anything_is_changed(self):
        import sqlite3
        self.lay_out_a_home(['first-app'])
        (self.data / 'pds').mkdir()
        database = sqlite3.connect(self.data / 'pds' / 'account.sqlite')
        database.execute('CREATE TABLE kem_key_backfill_lease (id INTEGER)')
        database.commit()
        database.close()
        before = self.everything()
        done = self.install()
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn('docs/ACCOUNT-MIGRATION.md', done.stderr)
        self.assertEqual(self.everything(), before)

    # The folders of the home and of the operator

    def test_the_folders_that_are_there_keep_their_mode_and_access_list(self):
        own = self.root / 'etc' / 'odp-partners.json'
        self.lay_out_a_home(['first-app'], saved=own)
        own.parent.chmod(0o755)
        self.etc.chmod(0o700)
        real = shutil.which('setfacl')
        if real:
            subprocess.run([real, '-m', 'u:nobody:--x', str(self.etc)], check=True)
            before = subprocess.run(['getfacl', '-cp', str(self.etc)], capture_output=True, text=True, check=True).stdout
            self.assertIn('mask::--x', before)
        self.installed()
        self.assertEqual(stat.S_IMODE(own.parent.stat().st_mode), 0o755)
        if real:
            self.assertEqual(subprocess.run(['getfacl', '-cp', str(self.etc)], capture_output=True, text=True, check=True).stdout, before)

    # Domains and the proxy

    def test_a_domain_the_home_or_another_app_uses_is_refused_before_anything_is_changed(self):
        self.lay_out_a_home(['first-app'])
        self.installed(name='First App', domain='dates.example.net')
        (self.etc / 'sites' / 'by-hand.caddy').write_text('# api.free.example.net is not a site\nhttps://api.shop.example.net:443, blog.example.net {\n  respond ok\n}\n', encoding='utf-8')
        before = self.everything()
        for domain, why in (('dates.example.net', 'first-app.caddy'), ('login.example.org', 'the home'), ('pds.example.org', 'the home'),
                            ('shop.example.net', 'by-hand.caddy'), ('blog.example.net', 'by-hand.caddy')):
            with self.subTest(domain):
                done = self.install(domain=domain)
                self.assertEqual(done.returncode, 2, done.stdout + done.stderr)
                for word in (domain, why, '--domain', '--name', 'Nothing was changed'):
                    self.assertIn(word, done.stderr)
                self.assertEqual(self.everything(), before)
        self.installed(domain='free.example.net')
        self.installed(name='First App', domain='dates.example.net')  # an app's own domain is no clash

    def test_a_site_caddy_refuses_is_taken_back(self):
        self.lay_out_a_home(['first-app'])
        site = self.etc / 'sites' / 'new-app.caddy'
        (self.state / 'caddy-refuses').write_text('', encoding='utf-8')
        done = self.install()
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('ambiguous site definition', done.stderr)
        self.assertIn('was put back as it was', done.stderr)
        self.assertEqual(list(site.parent.iterdir()), [])
        self.assertNotIn('systemctl restart odp-caddy.service', stubs.log_lines(self.state))
        (self.state / 'caddy-refuses').unlink()
        self.installed()
        before = (site.read_bytes(), stat.S_IMODE(site.stat().st_mode))
        (self.state / 'caddy-refuses').write_text('', encoding='utf-8')
        self.assertNotEqual(self.install(domain='other.example.net').returncode, 0)
        self.assertEqual((site.read_bytes(), stat.S_IMODE(site.stat().st_mode)), before)
        self.assertEqual([path.name for path in site.parent.iterdir()], ['new-app.caddy'])


class TheTextsSayWhatANameDoes(unittest.TestCase):
    def test_the_help_and_the_guide_say_that_another_name_is_another_app(self):
        for text in ((SELF_HOST / 'install-cherry-seed.sh').read_text(encoding='utf-8'), (SELF_HOST / 'README.md').read_text(encoding='utf-8')):
            self.assertIn('another name installs a second app', text)
            self.assertNotIn('(ports, look, name) change', text)
            self.assertNotIn('`--look` and the name change', text)


if __name__ == '__main__':
    unittest.main()
