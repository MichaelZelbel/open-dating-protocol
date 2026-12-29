"""install.sh, run for real against stand-in commands in a temporary directory (Linux only).

The script text is the real one with its fixed paths pointed into the temporary directory. Covers: the account the
server runs as, the sign-in limits, the home's own name instead of the project's, and what a failed first install
removes.
"""
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path

import installer_stubs as stubs

ROOT = Path(__file__).resolve().parents[1]
# A test can point this at another copy of deploy/self-host (for example the one before a change) to see it fail.
SELF_HOST = Path(os.environ.get('ODP_SELF_HOST_UNDER_TEST', ROOT / 'deploy' / 'self-host'))
WANTED = f'{stubs.ACCOUNT_UID}:{stubs.ACCOUNT_GID}'
KEY_LINE = re.compile(r'^PDS_RATE_LIMIT_BYPASS_KEY=([0-9a-f]{64})$', re.M)
OLD_COMPOSE = 'name: x\nservices:\n  pds:\n    user: "1000:1000"\n'
DOCKER = r'''
case "$1" in
  info) exit 0 ;;
  inspect)
    [[ -f "$STUB_STATE/container" ]] || exit 1
    [[ "$2" == --format ]] && echo true
    exit 0 ;;
  stop) rm -f "$STUB_STATE/container"; exit 0 ;;
  compose)
    if [[ "$2" == version ]]; then echo 5.5.1; exit 0; fi
    for argument in "$@"; do
      if [[ "$argument" == up ]]; then
        : >"$STUB_STATE/container"
        touch "$ODP_TEST_DATA/account.sqlite"
        grep -h 'user:' "$STUB_STATE/compose-in-use" 2>/dev/null
      fi
    done
    prev=''
    for argument in "$@"; do
      [[ "$prev" != -f ]] || cp "$argument" "$STUB_STATE/compose-in-use"
      prev="$argument"
    done
    exit 0 ;;
esac
exit 0
'''
CURL = r'''
for argument in "$@"; do
  [[ "$argument" != --write-out ]] || { printf 200; exit 0; }
  [[ "$argument" != *space.getRepo ]] || { echo 'Invalid com.atproto.space.getRepo params'; exit 0; }
done
echo '{}'
'''


@unittest.skipIf(os.name == 'nt', 'bash only')
class InstallRuns(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / 'bin'
        self.state = self.root / 'state'
        self.paths = {name: self.root / name for name in ('opt', 'etc', 'lib', 'backups', 'systemd')}
        for path in (self.bin, self.state, self.paths['systemd']):
            path.mkdir()
        self.base = self.paths['opt'] / 'pds'
        self.config = self.paths['etc'] / 'odp'
        self.lib = self.paths['lib'] / 'odp'
        self.data = self.lib / 'pds'
        self.backups = self.paths['backups'] / 'odp'
        stubs.standard_stubs(self.bin)
        stubs.write_stub(self.bin, 'docker', DOCKER)
        stubs.write_stub(self.bin, 'curl', CURL)
        self.tree = self.root / 'tree'
        self.build_tree(with_compose=True)

    def build_tree(self, with_compose):
        shutil.rmtree(self.tree, ignore_errors=True)
        shutil.copytree(SELF_HOST, self.tree / 'self-host', ignore=shutil.ignore_patterns('integrations'))
        if not with_compose:
            (self.tree / 'self-host' / 'compose.yaml').unlink()
        (self.tree / 'pds-patched').mkdir()
        (self.tree / 'pds-patched' / 'build.sh').write_text('#!/bin/bash\necho odp-pds-lab:test\n', encoding='utf-8')
        text = (SELF_HOST / 'install.sh').read_text(encoding='utf-8')
        for old, new in (('/etc/systemd/system', self.paths['systemd']),
                         ('/opt/open-dating-protocol-pds', self.base),
                         ('/etc/open-dating-protocol', self.config),
                         ('/var/lib/open-dating-protocol', self.lib),
                         ('/var/backups/open-dating-protocol', self.backups)):
            text = text.replace(old, str(new))
        text = text.replace('[[ "${EUID:-$(id -u)}" -eq 0 ]] ||', 'true ||')
        self.installer = self.tree / 'self-host' / 'install.sh'
        self.installer.write_text(text, encoding='utf-8')

    def install(self, *args):
        env = {'ODP_PDS_LOCK': str(self.root / 'lock'), 'ODP_LOGIN_DEFS': str(self.root / 'login.defs'),
               'ODP_TEST_DATA': str(self.data)}
        (self.root / 'login.defs').write_text('UID_MIN 100000\n', encoding='utf-8')
        return stubs.run_bash('exec bash "$@"', self.bin, self.state, env, [self.installer, *args])

    def first_install(self, port='41338'):
        return self.install('--hostname', 'pds.example.org', '--contact', 'admin@example.org', '--port', port)

    def lay_out_an_old_home(self):
        """The layout before this change: data owned by 1000, an old compose file, no PDS_RUN_AS, no limits."""
        for path in (self.base, self.config, self.data, self.backups):
            path.mkdir(parents=True)
        (self.base / 'compose.yaml').write_text(OLD_COMPOSE, encoding='utf-8')
        (self.config / 'deploy.env').write_text(
            f'PDS_IMAGE=odp-pds-lab:old\nPDS_ENV_FILE={self.config}/pds.env\nPDS_DATA_DIR={self.data}\nPDS_LOCAL_PORT=41338\n',
            encoding='utf-8')
        (self.config / 'deploy.env').chmod(0o600)
        (self.config / 'pds.env').write_text('PDS_HOSTNAME=pds.example.org\nPDS_SERVICE_NAME=Open Dating Protocol\n',
                                             encoding='utf-8')
        (self.config / 'pds.env').chmod(0o600)
        (self.data / 'account.sqlite').write_text('x', encoding='utf-8')
        (self.state / 'container').write_text('', encoding='utf-8')
        if os.getuid() == 0:
            subprocess.run(['chown', '-R', '1000:1000', str(self.data)], check=True)

    def calls(self, prefix):
        return [i for i, line in enumerate(stubs.log_lines(self.state)) if line.startswith(prefix)]

    # A fresh install

    def test_a_fresh_install_runs_as_the_locked_account_with_limits_on_and_the_operators_own_name(self):
        done = self.first_install()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        deploy = (self.config / 'deploy.env').read_text(encoding='utf-8')
        self.assertIn(f'PDS_RUN_AS={WANTED}\n', deploy)
        self.assertEqual(os.stat(self.config / 'deploy.env').st_mode & 0o777, 0o600)
        self.assertIn(' user: "${PDS_RUN_AS:?', (self.base / 'compose.yaml').read_text(encoding='utf-8'))
        self.assertEqual(self.calls('useradd --system --user-group --no-create-home --shell /usr/sbin/nologin odp-pds'),
                         [self.calls('useradd')[0]])
        pds_env = (self.config / 'pds.env').read_text(encoding='utf-8')
        self.assertIn('PDS_RATE_LIMITS_ENABLED=true\n', pds_env)
        key = KEY_LINE.search(pds_env)
        self.assertTrue(key, pds_env)
        self.assertNotIn(key.group(1), done.stdout + done.stderr)
        self.assertIn('PDS_SERVICE_NAME=pds.example.org\n', pds_env)
        self.assertIn('PDS_HOME_URL=https://pds.example.org\n', pds_env)
        self.assertIn('PDS_SUPPORT_URL=mailto:admin@example.org\n', pds_env)
        self.assertNotIn('PDS_LOGO_URL', pds_env)
        self.assertNotIn('opendatingprotocol.com', pds_env)
        self.assertNotIn('Open Dating Protocol', pds_env)
        # The account exists before the container is started.
        self.assertLess(self.calls('useradd')[0], self.calls('docker compose')[-1])

    def test_two_fresh_installs_get_different_keys(self):
        self.assertEqual(self.first_install().returncode, 0)
        first = KEY_LINE.search((self.config / 'pds.env').read_text(encoding='utf-8')).group(1)
        shutil.rmtree(self.base), shutil.rmtree(self.config), shutil.rmtree(self.lib), shutil.rmtree(self.backups)
        (self.state / 'container').unlink()
        self.assertEqual(self.first_install().returncode, 0)
        second = KEY_LINE.search((self.config / 'pds.env').read_text(encoding='utf-8')).group(1)
        self.assertNotEqual(first, second)

    # A failed first install

    def test_a_failed_first_install_keeps_a_configuration_folder_that_was_there_with_its_partner_tokens(self):
        self.build_tree(with_compose=False)  # the run fails after it has started to create things
        self.config.mkdir(parents=True)
        self.config.chmod(0o755)
        (self.config / 'partner-cherishly-feed-token').write_text('token\n', encoding='utf-8')
        done = self.first_install()
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual((self.config / 'partner-cherishly-feed-token').read_text(encoding='utf-8'), 'token\n')
        self.assertEqual(sorted(p.name for p in self.config.iterdir()), ['partner-cherishly-feed-token'])
        self.assertEqual(os.stat(self.config).st_mode & 0o777, 0o755)
        for gone in (self.base, self.lib, self.backups):
            self.assertFalse(gone.exists(), gone)

    def test_a_failed_first_install_removes_everything_it_created(self):
        self.build_tree(with_compose=False)
        done = self.first_install()
        self.assertNotEqual(done.returncode, 0)
        for gone in (self.base, self.config, self.lib, self.backups):
            self.assertFalse(gone.exists(), gone)

    # An older home, brought up by --resume

    def test_resume_moves_a_home_from_number_1000_to_the_account_and_switches_the_limits_on(self):
        self.lay_out_an_old_home()
        done = self.install('--resume')
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        deploy = (self.config / 'deploy.env').read_text(encoding='utf-8')
        self.assertIn(f'PDS_RUN_AS={WANTED}\n', deploy)
        self.assertIn('PDS_IMAGE=odp-pds-lab:test\n', deploy)
        self.assertEqual(os.stat(self.config / 'deploy.env').st_mode & 0o777, 0o600)
        stop, up = self.calls('docker stop')[0], self.calls('docker compose')[-1]
        self.assertLess(stop, up)
        if os.getuid() == 0:
            owner = [i for i, line in enumerate(stubs.log_lines(self.state)) if line.startswith('chown -hR')]
            self.assertEqual(len(owner), 1)
            self.assertTrue(stop < owner[0] < up)
            self.assertEqual(os.stat(self.data / 'account.sqlite').st_uid, 998)
        self.assertIn('${PDS_RUN_AS', (self.base / 'compose.yaml').read_text(encoding='utf-8'))
        pds_env = (self.config / 'pds.env').read_text(encoding='utf-8')
        self.assertIn('PDS_RATE_LIMITS_ENABLED=true\n', pds_env)
        key = KEY_LINE.search(pds_env).group(1)
        self.assertEqual(len(re.findall('x-ratelimit-bypass', done.stdout)), 1, done.stdout)
        self.assertNotIn(key, done.stdout + done.stderr)
        # Settings the operator already had are not touched.
        self.assertIn('PDS_SERVICE_NAME=Open Dating Protocol\n', pds_env)

    def test_a_second_resume_changes_nothing_and_stops_nothing(self):
        self.lay_out_an_old_home()
        self.assertEqual(self.install('--resume').returncode, 0)
        before = {name: (self.config / name).read_bytes() for name in ('pds.env', 'deploy.env')}
        (self.state / 'calls.log').write_text('', encoding='utf-8')
        done = self.install('--resume')
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual({name: (self.config / name).read_bytes() for name in before}, before)
        self.assertEqual(self.calls('docker stop'), [])
        self.assertEqual(self.calls('useradd'), [])
        self.assertEqual([i for i, line in enumerate(stubs.log_lines(self.state))
                          if line.startswith('chown -hR')], [])
        self.assertNotIn('x-ratelimit-bypass', done.stdout)

    def test_resume_keeps_limits_an_operator_switched_off_and_adds_only_the_missing_key(self):
        self.lay_out_an_old_home()
        with (self.config / 'pds.env').open('a', encoding='utf-8') as handle:
            handle.write('PDS_RATE_LIMITS_ENABLED=false')  # no final newline on purpose
        done = self.install('--resume')
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        pds_env = (self.config / 'pds.env').read_text(encoding='utf-8')
        self.assertEqual(pds_env.count('PDS_RATE_LIMITS_ENABLED='), 1)
        self.assertIn('\nPDS_RATE_LIMITS_ENABLED=false\n', pds_env)
        self.assertTrue(KEY_LINE.search(pds_env))
        self.assertNotIn('x-ratelimit-bypass', done.stdout)  # nothing was switched on now
        # An existing key is kept as it is.
        key = KEY_LINE.search(pds_env).group(1)
        self.assertEqual(self.install('--resume').returncode, 0)
        self.assertEqual(KEY_LINE.search((self.config / 'pds.env').read_text(encoding='utf-8')).group(1), key)

    def write_database(self, *tables):
        (self.data / 'account.sqlite').unlink()
        database = sqlite3.connect(self.data / 'account.sqlite')
        for table in ('account', *tables):
            database.execute(f'CREATE TABLE {table} (id INTEGER)')
        database.commit()
        database.close()

    def test_resume_refuses_data_of_the_alpha_before_anything_is_changed(self):
        self.lay_out_an_old_home()
        self.write_database('space_notification_lease', 'kem_key_backfill_lease')
        files = [self.config / 'pds.env', self.config / 'deploy.env', self.base / 'compose.yaml', self.data / 'account.sqlite']
        before = [(path.read_bytes(), path.stat().st_uid) for path in files]
        done = self.install('--resume')
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn('Spaces alpha', done.stderr)
        self.assertIn('docs/ACCOUNT-MIGRATION.md', done.stderr)
        self.assertIn('Nothing was changed', done.stderr)
        self.assertEqual([(path.read_bytes(), path.stat().st_uid) for path in files], before)
        for call in ('docker stop', 'docker compose --env-file', 'useradd', 'chown', 'systemctl'):
            self.assertEqual(self.calls(call), [], call)

    def test_resume_updates_a_home_of_the_beta(self):
        self.lay_out_an_old_home()
        self.write_database('space_notification_lease', 'spaces_migration_state')
        done = self.install('--resume')
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)

    def test_resume_refuses_an_account_that_is_not_a_system_account(self):
        self.lay_out_an_old_home()
        (self.state / 'account').write_text('odp-pds:x:1000:1000::/home/odp-pds:/bin/bash\n', encoding='utf-8')
        (self.root / 'login.defs').write_text('UID_MIN 1000\n', encoding='utf-8')
        env = {'ODP_PDS_LOCK': str(self.root / 'lock'), 'ODP_LOGIN_DEFS': str(self.root / 'login.defs'),
               'ODP_TEST_DATA': str(self.data)}
        done = stubs.run_bash('exec bash "$@"', self.bin, self.state, env, [self.installer, '--resume'])
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('not a system account', done.stderr)
        self.assertEqual(self.calls('docker stop'), [])


if __name__ == '__main__':
    unittest.main()
