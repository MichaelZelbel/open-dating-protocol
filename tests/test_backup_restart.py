"""backup.sh starts the home again as soon as the archive is written, and exactly once (Linux only).

The real script text runs against stand-in commands; fixed paths point into a temporary directory.
"""
import os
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

    def test_the_home_starts_before_the_archive_is_listed_and_summed(self):
        done, log = self.run_backup()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('Backup written', done.stdout)
        listed = self.first(log, 'tar -tzf')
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


if __name__ == '__main__':
    unittest.main()
