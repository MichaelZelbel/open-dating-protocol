"""The PDS runs as its own locked system account, never as number 1000 (deploy/self-host/pds-user.sh).

The real helper text runs against stand-in commands in a temporary directory. Linux only.
"""
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

import installer_stubs as stubs

ROOT = Path(__file__).resolve().parents[1]
SELF_HOST = ROOT / 'deploy' / 'self-host'
HELPER = SELF_HOST / 'pds-user.sh'
COMPOSE = SELF_HOST / 'compose.yaml'
INSTALL = SELF_HOST / 'install.sh'
PRODUCTION = SELF_HOST / 'install-production-authority.sh'
WANTED = f'{stubs.ACCOUNT_UID}:{stubs.ACCOUNT_GID}'


@unittest.skipIf(os.name == 'nt', 'bash only')
class PdsUserHelper(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / 'bin'
        self.state = self.root / 'state'
        self.data = self.root / 'data'
        for path in (self.bin, self.state, self.data):
            path.mkdir()
        stubs.standard_stubs(self.bin)
        stubs.write_stub(self.bin, 'docker', '''
if [[ "$1" == inspect ]]; then
  [[ -f "$STUB_STATE/running" ]] && { echo true; exit 0; }
  echo false; exit 0
fi
exit 0
''')
        self.deploy = self.root / 'deploy.env'
        self.deploy.write_text('PDS_IMAGE=example\nPDS_ENV_FILE=/x/pds.env\nPDS_DATA_DIR=/x\nPDS_LOCAL_PORT=31338\n',
                               encoding='utf-8')
        self.deploy.chmod(0o600)
        (self.data / 'account.sqlite').write_text('x', encoding='utf-8')
        (self.data / 'blocks').mkdir()
        (self.data / 'blocks' / 'one').write_text('x', encoding='utf-8')
        self.login_defs = self.root / 'login.defs'
        self.login_defs.write_text('UID_MIN 100000\n', encoding='utf-8')
        # As root the files really change owner; hand them to someone else first so that there is work to do.
        if os.getuid() == 0:
            subprocess.run(['chown', '-R', '1000:1000', str(self.data)], check=True)

    def account_exists(self):
        (self.state / 'account').write_text(
            f'odp-pds:x:{stubs.ACCOUNT_UID}:{stubs.ACCOUNT_GID}::/nonexistent:/usr/sbin/nologin\n', encoding='utf-8')

    def ensure(self, **env):
        script = f'source "{HELPER}"; pds_ensure_run_as "{self.deploy}" "{self.data}"'
        return stubs.run_bash(script, self.bin, self.state, dict(ODP_LOGIN_DEFS=str(self.login_defs), **env))

    def calls(self, word):
        return [line for line in stubs.log_lines(self.state) if line.split(' ')[0] == word]

    def test_a_missing_account_is_created_as_a_locked_system_account(self):
        done = self.ensure()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.calls('useradd'),
                         ['useradd --system --user-group --no-create-home --shell /usr/sbin/nologin odp-pds'])
        self.assertIn(f'PDS_RUN_AS={WANTED}\n', self.deploy.read_text(encoding='utf-8'))

    def test_the_data_directory_is_given_to_the_account_without_following_links(self):
        self.account_exists()
        done = self.ensure()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.calls('useradd'), [])
        owned = [line for line in self.calls('chown') if '--reference' not in line]
        self.assertEqual(owned, [f'chown -hR {WANTED} {self.data}'])
        if os.getuid() == 0:
            self.assertEqual(os.stat(self.data / 'blocks' / 'one').st_uid, 998)

    def test_a_running_container_is_stopped_before_the_owner_changes(self):
        self.account_exists()
        (self.state / 'running').write_text('', encoding='utf-8')
        done = self.ensure()
        self.assertEqual(done.returncode, 0, done.stderr)
        log = stubs.log_lines(self.state)
        stop = [i for i, line in enumerate(log) if line.startswith('docker stop')]
        self.assertEqual(len(stop), 1, log)
        # The value is written before anything else happens, so a run that stops half way can be repeated.
        self.assertIn(f'PDS_RUN_AS={WANTED}\n', self.deploy.read_text(encoding='utf-8'))
        for index, line in enumerate(log):
            if line.startswith('chown -hR'):
                self.assertGreater(index, stop[0])

    def test_a_second_run_changes_nothing_and_stops_nothing(self):
        self.account_exists()
        (self.state / 'running').write_text('', encoding='utf-8')
        self.assertEqual(self.ensure().returncode, 0)
        before = self.deploy.read_bytes()
        (self.state / 'calls.log').write_text('', encoding='utf-8')
        done = self.ensure()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.deploy.read_bytes(), before)
        self.assertEqual(self.calls('docker'), [])
        self.assertEqual([line for line in self.calls('chown') if '--reference' not in line], [])
        self.assertEqual(done.stdout, '')

    @unittest.skipUnless(os.getuid() == 0, 'needs root to leave one file with another owner')
    def test_a_run_that_stopped_half_way_is_finished_by_running_again(self):
        self.account_exists()
        self.assertEqual(self.ensure().returncode, 0)
        # deploy.env and the top directory are done, but a file below is not (the state an interrupted chown leaves).
        subprocess.run(['chown', '1000:1000', str(self.data / 'blocks' / 'one')], check=True)
        (self.state / 'running').write_text('', encoding='utf-8')
        (self.state / 'calls.log').write_text('', encoding='utf-8')
        self.assertEqual(self.ensure().returncode, 0)
        self.assertEqual(len(self.calls('docker')), 2)  # the check and the stop
        self.assertEqual(os.stat(self.data / 'blocks' / 'one').st_uid, 998)

    def test_deploy_env_is_replaced_whole_with_its_mode_and_every_other_line(self):
        self.account_exists()
        self.deploy.write_text('PDS_IMAGE=example\nPDS_RUN_AS=1000:1000\nPDS_LOCAL_PORT=31338', encoding='utf-8')
        self.deploy.chmod(0o600)
        before = os.stat(self.deploy)
        done = self.ensure()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.deploy.read_text(encoding='utf-8'),
                         f'PDS_IMAGE=example\nPDS_RUN_AS={WANTED}\nPDS_LOCAL_PORT=31338\n')
        self.assertEqual(os.stat(self.deploy).st_mode & 0o777, 0o600)
        self.assertEqual(os.stat(self.deploy).st_uid, before.st_uid)
        self.assertEqual([p.name for p in self.root.iterdir() if p.name.startswith('.deploy.env')], [])

    def test_an_account_that_is_not_a_system_account_is_refused(self):
        for entry, defs in ((f'odp-pds:x:1000:1000::/home/odp-pds:/bin/bash', 'UID_MIN 1000\n'),
                            ('odp-pds:x:0:0::/root:/bin/bash', 'UID_MIN 1000\n'),
                            ('odp-pds:x:2000:2000::/home/x:/bin/bash', ''),  # no UID_MIN at all: the default is 1000
                            ):
            with self.subTest(entry=entry):
                (self.state / 'account').write_text(entry + '\n', encoding='utf-8')
                self.login_defs.write_text(defs, encoding='utf-8')
                before = self.deploy.read_bytes()
                (self.state / 'calls.log').write_text('', encoding='utf-8')
                done = self.ensure()
                self.assertNotEqual(done.returncode, 0)
                self.assertIn('not a system account', done.stderr)
                self.assertEqual(self.deploy.read_bytes(), before)
                self.assertEqual(self.calls('docker'), [])
                self.assertEqual([line for line in self.calls('chown') if '--reference' not in line], [])

    def test_the_lock_is_the_one_the_backup_uses_and_a_busy_lock_is_reported(self):
        lock = self.root / 'odp-pds.lock'
        holder = subprocess.Popen(['bash', '-c', f'exec 9>"{lock}"; flock 9; echo held; sleep 30'],
                                  stdout=subprocess.PIPE, text=True)
        self.addCleanup(holder.stdout.close)
        self.addCleanup(holder.kill)
        self.assertEqual(holder.stdout.readline().strip(), 'held')
        done = stubs.run_bash(f'source "{HELPER}"; pds_take_lock', self.bin, self.state,
                              {'ODP_PDS_LOCK': str(lock), 'ODP_PDS_LOCK_WAIT': '1'})
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('busy', done.stderr)
        self.assertIn('Waiting for it to finish', done.stderr)
        self.assertIn('Run this again', done.stderr)
        holder.kill()
        holder.wait()
        done = stubs.run_bash(f'source "{HELPER}"; pds_take_lock && pds_release_lock && pds_take_lock && echo again',
                              self.bin, self.state, {'ODP_PDS_LOCK': str(lock), 'ODP_PDS_LOCK_WAIT': '1'})
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('again', done.stdout)
        self.assertEqual(done.stderr, '', 'a free lock needs no message')
        # Same lock file as backup.sh, so the two exclude each other.
        self.assertIn('/run/odp-pds.lock', HELPER.read_text(encoding='utf-8'))
        self.assertIn('/run/odp-pds.lock', (SELF_HOST / 'backup.sh').read_text(encoding='utf-8'))


class NoLoginAccountNumber(unittest.TestCase):
    def test_compose_takes_the_numbers_from_deploy_env_and_has_no_fixed_number(self):
        text = COMPOSE.read_text(encoding='utf-8')
        self.assertRegex(text, r'user: "\$\{PDS_RUN_AS:\?[^}]*--resume[^}]*\}"')
        self.assertNotRegex(text, r'user: "?\d')

    def test_no_installer_hands_the_data_to_number_1000(self):
        for path in (INSTALL, PRODUCTION, HELPER):
            self.assertNotRegex(path.read_text(encoding='utf-8'), r'\b1000:1000\b', path.name)
        self.assertNotRegex(INSTALL.read_text(encoding='utf-8'), r'chown 1000')

    def test_both_installers_use_the_helper_and_the_lock(self):
        for path in (INSTALL, PRODUCTION):
            text = path.read_text(encoding='utf-8')
            self.assertIn('pds-user.sh', text, path.name)
            self.assertIn('pds_ensure_run_as', text, path.name)
            self.assertLess(text.index('pds_take_lock'), text.index('pds_ensure_run_as'), path.name)
            self.assertIn('pds_release_lock', text, path.name)

    def test_the_production_installer_moves_the_data_before_the_new_compose_file_is_put_in_place(self):
        text = PRODUCTION.read_text(encoding='utf-8')
        helper = text.index('pds_ensure_run_as "$CONFIG/deploy.env"')
        install = text.index('install -m 0644 "$SOURCE/deploy/self-host/compose.yaml" "$PDS/compose.yaml"')
        recreate = text.index('up --detach --force-recreate --no-deps pds')
        self.assertLess(helper, install)
        self.assertLess(install, recreate)
        self.assertLess(recreate, text.index('pds_release_lock'))

    def test_the_restore_instructions_name_the_account_not_a_number(self):
        readme = (SELF_HOST / 'README.md').read_text(encoding='utf-8')
        self.assertNotRegex(readme, r"UID and GID 1000")
        self.assertRegex(readme, r'Give PDS data to the local `odp-pds` account')
        self.assertIn('install.sh --resume', readme[readme.index('Give PDS data to the local'):][:900])

    def test_the_helper_refuses_login_account_numbers(self):
        text = HELPER.read_text(encoding='utf-8')
        self.assertRegex(text, r'--system --user-group --no-create-home --shell /usr/sbin/nologin')
        self.assertIn('UID_MIN', text)
        self.assertIn('chown -hR', text)


if __name__ == '__main__':
    unittest.main()
