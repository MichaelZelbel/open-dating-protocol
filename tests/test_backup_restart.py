"""backup.sh stops the home only while its own data is copied, and starts it again exactly once (Linux only).

The real script text runs against stand-in commands; fixed paths point into a temporary directory.
"""
import os
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

import installer_stubs as stubs

SCRIPT = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host' / 'backup.sh'


@unittest.skipIf(os.name == 'nt', 'bash only')
class BackupRestart(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = self.root = Path(self.temp.name)
        self.bin, self.state = root / 'bin', root / 'state'
        for path in (self.bin, self.state, root / 'lib' / 'pds', root / 'opt', root / 'etc'):
            path.mkdir(parents=True)
        (root / 'etc' / 'deploy.env').write_text('PDS_LOCAL_PORT=1\n', encoding='utf-8')
        (root / 'opt' / 'compose.yaml').write_text('x\n', encoding='utf-8')
        stubs.write_stub(self.bin, 'docker', '''
[[ "$1" == inspect ]] || exit 0
[[ "$2" == --format ]] && echo true
exit 0
''')
        stubs.write_stub(self.bin, 'systemctl', '''
case "$1" in
  is-active) exit 0 ;;
  start) [[ ! -f "$STUB_STATE/start-fails" ]] || exit 1 ;;
esac
exit 0
''')
        stubs.write_stub(self.bin, 'tar', '''
for argument in "$@"; do
  case "$argument" in -czf) next=1; continue ;; esac
  if [[ "${next:-}" == 1 ]]; then echo data >"$argument"; next=0; fi
done
[[ "$1" != -czf || ! -f "$STUB_STATE/tar-fails" ]] || exit 1
[[ ! -f "$STUB_STATE/tar-fails" || "$*" != *-czf* ]] || exit 1
exit 0
''')
        stubs.write_stub(self.bin, 'sha256sum', 'echo "abc  $1"\n')
        text = SCRIPT.read_text(encoding='utf-8')
        for old, new in (('/run/odp-pds.lock', root / 'lock'), ('/etc/open-dating-protocol/deploy.env', root / 'etc' / 'deploy.env'),
                         ('/opt/open-dating-protocol-pds/compose.yaml', root / 'opt' / 'compose.yaml'),
                         ('/var/backups/open-dating-protocol', root / 'backups'),
                         ('/var/lib/open-dating-protocol', root / 'lib')):
            text = text.replace(old, str(new))
        self.script = root / 'backup.sh'
        self.script.write_text(text, encoding='utf-8')

    def run_backup(self):
        done = stubs.run_bash('exec bash "$@"', self.bin, self.state, args=[self.script])
        return done, stubs.log_lines(self.state)

    @staticmethod
    def first(log, prefix):
        return next(i for i, line in enumerate(log) if line.startswith(prefix))

    def test_the_home_starts_before_the_archive_is_compressed_listed_and_summed(self):
        done, log = self.run_backup()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('Backup written', done.stdout)
        listed = self.first(log, 'tar -czf')
        self.assertLess(listed, self.first(log, 'tar -tzf'))
        for start in ('docker compose --env-file', 'systemctl start odp-authority-service.service',
                      'systemctl start odp-standby-service.service'):
            started = [i for i, line in enumerate(log) if line.startswith(start) and ' up ' in f'{line} ' or
                       (line.startswith(start) and 'compose' not in start)]
            self.assertEqual(len(started), 1, (start, log))
            self.assertLess(started[0], listed, log)
        self.assertLess(self.first(log, 'tar -tzf'), self.first(log, 'sha256sum'))

    def test_every_service_is_started_exactly_once(self):
        _, log = self.run_backup()
        for word in ('systemctl start odp-authority-service.service', 'systemctl start odp-standby-service.service'):
            self.assertEqual(log.count(word), 1, log)
        self.assertEqual(len([line for line in log if ' up --detach' in line]), 1, log)

    def test_a_failed_archive_still_starts_the_home_once_and_fails(self):
        (self.state / 'tar-fails').write_text('', encoding='utf-8')
        done, log = self.run_backup()
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(len([line for line in log if ' up --detach' in line]), 1, log)
        self.assertEqual(log.count('systemctl start odp-authority-service.service'), 1, log)

    def test_a_failed_copy_starts_the_home_once_fails_and_leaves_nothing_behind(self):
        stubs.write_stub(self.bin, 'cp', 'exit 1\n')
        done, log = self.run_backup()
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(len([line for line in log if ' up --detach' in line]), 1, log)
        self.assertEqual(log.count('systemctl start odp-authority-service.service'), 1, log)
        self.assertEqual(list((self.root / 'backups').iterdir()), [])

    def test_what_a_killed_run_left_is_removed_and_a_run_leaves_only_its_archive(self):
        left = self.root / 'backups' / '.odp-pds-backup.abc123'
        (left / 'pds').mkdir(parents=True)
        (self.root / 'backups' / '.odp-pds-backup.def456').write_text('half', encoding='utf-8')
        done, _ = self.run_backup()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(sorted(p.suffix for p in (self.root / 'backups').iterdir()), ['.gz', '.sha256'])

    def test_a_backup_that_cannot_get_the_lock_says_so(self):
        self.script.write_text(self.script.read_text(encoding='utf-8').replace('flock -w 120', 'flock -w 1'), encoding='utf-8')
        holder = subprocess.Popen(['bash', '-c', f'exec 9>"{self.root}/lock"; flock 9; echo held; exec sleep 30'], stdout=subprocess.PIPE, text=True)
        self.addCleanup(holder.stdout.close)
        self.addCleanup(holder.kill)
        holder.stdout.readline()
        done, log = self.run_backup()
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('No backup was made', done.stderr)
        self.assertEqual(log, [])

    def test_the_archive_holds_the_same_entries_as_before_with_the_apps_beside_the_home(self):
        (self.bin / 'tar').unlink()
        (self.bin / 'sha256sum').unlink()
        for name in ('pds/actors/one/store.sqlite', 'admission/admission.sqlite', 'examples/state.json', 'standby/standby.sqlite',
                     'apps/first-app/snapshot.json', 'offsite-last-receipt'):
            (self.root / 'lib' / name).parent.mkdir(parents=True, exist_ok=True)
            (self.root / 'lib' / name).write_text(name, encoding='utf-8')
        (self.root / 'lib' / 'admission' / 'admission.sqlite').chmod(0o600)
        done, _ = self.run_backup()
        self.assertEqual(done.returncode, 0, done.stderr)
        archive = next((self.root / 'backups').glob('*.tar.gz'))
        with tarfile.open(archive) as package:
            files = {member.name: member for member in package if member.isfile()}
            self.assertEqual(sorted(files), ['admission/admission.sqlite', 'apps/first-app/snapshot.json', 'examples/state.json',
                                             'open-dating-protocol/deploy.env', 'pds/actors/one/store.sqlite', 'standby/standby.sqlite'])
            self.assertEqual(files['admission/admission.sqlite'].mode & 0o777, 0o600)
            self.assertEqual(package.extractfile('pds/actors/one/store.sqlite').read(), b'pds/actors/one/store.sqlite')
        self.assertEqual(subprocess.run(['sha256sum', '--check', '--status', f'{archive.name}.sha256'], cwd=archive.parent).returncode, 0)

    def test_a_service_that_does_not_come_back_makes_the_backup_fail(self):
        (self.state / 'start-fails').write_text('', encoding='utf-8')
        done, log = self.run_backup()
        self.assertNotEqual(done.returncode, 0)
        # The other services still got their start.
        self.assertEqual(len([line for line in log if ' up --detach' in line]), 1, log)
        self.assertEqual(log.count('systemctl start odp-standby-service.service'), 1, log)

    def test_a_service_that_was_not_running_is_not_started(self):
        stubs.write_stub(self.bin, 'systemctl', 'case "$1" in is-active) exit 3 ;; esac\nexit 0\n')
        stubs.write_stub(self.bin, 'docker', '[[ "$1" == inspect ]] || exit 0\n[[ "$2" == --format ]] && echo false\nexit 0\n')
        done, log = self.run_backup()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([line for line in log if 'start' in line or ' up ' in f'{line} ' or ' stop ' in f'{line} '], [])


@unittest.skipIf(os.name == 'nt', 'bash only')
class VerifyNamesWhatIsMissing(unittest.TestCase):
    HOME = ('open-dating-protocol/pds.env', 'open-dating-protocol/deploy.env', 'open-dating-protocol/authority.env',
            'open-dating-protocol/admission.env', 'pds/account.sqlite', 'admission/admission.sqlite')
    PDS_ONLY = ('open-dating-protocol/pds.env', 'open-dating-protocol/deploy.env', 'pds/account.sqlite')

    def verify(self, names):
        import hashlib
        import sqlite3
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in names:
                (root / 'stage' / name).parent.mkdir(parents=True, exist_ok=True)
                if name.endswith('.sqlite'):
                    database = sqlite3.connect(root / 'stage' / name)
                    database.execute('CREATE TABLE t (v TEXT)')
                    database.commit()
                    database.close()
                else:
                    (root / 'stage' / name).write_text('x\n', encoding='utf-8')
            archive = root / 'odp-pds-20261229T000000Z.tar.gz'
            with tarfile.open(archive, 'w:gz') as package:
                for name in names:
                    package.add(root / 'stage' / name, arcname=name)
            (root / f'{archive.name}.sha256').write_text(f'{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n', encoding='utf-8')
            script = root / 'verify-backup.sh'
            (root / 'lib').mkdir()
            script.write_text((SCRIPT.parent / 'verify-backup.sh').read_text(encoding='utf-8').replace('/var/lib/open-dating-protocol', f'{root}/lib'), encoding='utf-8')
            done = subprocess.run(['bash', str(script), str(archive)], capture_output=True, text=True, timeout=60)
            self.assertEqual(list((root / 'lib').iterdir()), [], 'the check cleans up after itself')
            return done

    def test_a_whole_home_and_a_home_with_only_the_pds_pass(self):
        whole = self.verify(self.HOME)
        self.assertEqual(whole.returncode, 0, whole.stderr)
        self.assertNotIn('no account service', whole.stdout)
        pds = self.verify(self.PDS_ONLY)
        self.assertEqual(pds.returncode, 0, pds.stderr)
        self.assertIn('no account service', pds.stdout)

    def test_each_missing_part_is_named(self):
        for missing, word in ((1, 'deploy.env'), (2, 'authority.env'), (3, 'admission.env'), (4, 'pds/ folder'), (5, 'admission/ folder')):
            with self.subTest(self.HOME[missing]):
                done = self.verify([name for name in self.HOME if name != self.HOME[missing]])
                self.assertEqual(done.returncode, 1)
                self.assertIn(word, done.stderr)

    def test_an_archive_from_before_the_account_service_names_its_missing_part_too(self):
        self.assertEqual(self.verify(('pds.env', 'deploy.env', 'pds/account.sqlite')).returncode, 0)
        self.assertIn('pds.env', self.verify(('deploy.env', 'pds/account.sqlite')).stderr)


if __name__ == '__main__':
    unittest.main()
