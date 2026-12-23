"""The recovery key is shown on a real terminal and never on standard output (Linux only: a pseudo-terminal)."""
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HOME = ROOT / 'deploy' / 'self-host' / 'install-home.sh'
SEED = ROOT / 'deploy' / 'self-host' / 'install-cherry-seed.sh'
MARK = 'PRIVATE-KEY-FOR-THE-TEST'


def functions():
    text = HOME.read_text(encoding='utf-8')
    return ''.join(re.search(rf'^{name}\(\) .*?^\}}\n|^{name}\(\) \{{[^\n]*\}}\n', text, re.S | re.M).group(0)
                   for name in ('recovery_terminal', 'show_recovery_key'))


@unittest.skipUnless(sys.platform.startswith('linux'), 'needs a Linux pseudo-terminal')
class RecoveryKeyDisplay(unittest.TestCase):
    def run_on_terminal(self, script):
        """Run bash with a controlling terminal, its standard output redirected as given in the script."""
        import pty
        output = bytearray()

        def read(fd):
            data = os.read(fd, 4096)
            output.extend(data)
            return data
        status = pty.spawn(['bash', '-c', script], read)
        return os.waitstatus_to_exitcode(status), output.decode('utf-8', 'replace')

    def test_the_key_goes_to_the_terminal_and_not_to_standard_output(self):
        with tempfile.TemporaryDirectory() as temp:
            key = Path(temp) / 'key'
            key.write_text(MARK + '\n', encoding='utf-8')
            log = Path(temp) / 'log'
            status, terminal = self.run_on_terminal(
                f'{functions()}\nrecovery_terminal && show_recovery_key {key} > {log} 2>&1')
            self.assertIn(MARK, terminal)
            self.assertNotIn(MARK, log.read_text(encoding='utf-8'))

    def test_with_output_piped_through_tee_the_key_still_stays_off_the_pipe(self):
        with tempfile.TemporaryDirectory() as temp:
            key = Path(temp) / 'key'
            key.write_text(MARK + '\n', encoding='utf-8')
            log = Path(temp) / 'log'
            self.run_on_terminal(f'({functions()}\nshow_recovery_key {key}) 2>&1 | cat > {log}')
            self.assertEqual(log.read_text(encoding='utf-8'), '')

    def test_without_a_terminal_there_is_none(self):
        script = f'{functions()}\nrecovery_terminal'
        result = subprocess.run(['setsid', 'bash', '-c', script], stdin=subprocess.DEVNULL,
                                capture_output=True, check=False)
        self.assertNotEqual(result.returncode, 0)

    def test_the_installer_stops_before_a_key_is_made_when_there_is_no_terminal(self):
        text = HOME.read_text(encoding='utf-8')
        check = text.index('recovery_terminal ||')
        self.assertLess(check, text.index('make-recovery-key.py" "$shown_key"'))
        self.assertLess(check, text.index('mktemp -u /dev/shm/odp-recovery'))
        self.assertIn('--recovery-did', text[check:check + 400])
        self.assertIn('ssh -t', text[check:check + 400])
        self.assertNotIn('cat "$shown_key"\n    echo', text)

    def test_the_cherry_seed_installer_checks_before_installing_anything(self):
        text = SEED.read_text(encoding='utf-8')
        self.assertIn('{ : >/dev/tty; }', text)
        self.assertLess(text.index('{ : >/dev/tty; }'), text.index('step "Register the app'))

    def test_the_cherry_seed_installer_refuses_without_a_terminal(self):
        # The installer wants root; a copy beside it (it finds its helper files by its own folder) skips only that check.
        copy = SEED.with_name('.install-cherry-seed-test-copy.sh')
        copy.write_text(SEED.read_text(encoding='utf-8').replace('[[ "${EUID:-$(id -u)}" -eq 0 ]] ||', 'true ||', 1), encoding='utf-8')
        try:
            with tempfile.TemporaryDirectory() as temp:
                result = subprocess.run(
                    ['setsid', 'bash', str(copy), '--non-interactive', '--name', 'Demo', '--domain', 'dates.example.org',
                     '--contact-email', 'ops@example.org', '--email-from', 'hello@example.org',
                     '--smtp-url', 'smtps://u:p@smtp.example.org:465/', '--home-pds-host', 'pds.example.org',
                     '--print-recovery-key-once', '--look', 'harbour', '--purpose', 'x'],
                    stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False, cwd=temp)
        finally:
            copy.unlink()
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn('no terminal', result.stderr)


if __name__ == '__main__':
    unittest.main()
