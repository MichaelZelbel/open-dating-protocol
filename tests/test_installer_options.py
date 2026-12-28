"""An installer option without its value shows the usage and exits 2 instead of ending without a word (Linux only)."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SELF_HOST = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host'
SENDER = SELF_HOST / 'install-offsite-sender.sh'


@unittest.skipIf(os.name == 'nt', 'bash only')
class OptionWithoutValue(unittest.TestCase):
    def sender(self, *args):
        # The same text, run without the check for root, so that the option handling is reached.
        text = SENDER.read_text(encoding='utf-8').replace('[[ "${EUID:-$(id -u)}" -eq 0 ]] ||', 'true ||')
        with tempfile.TemporaryDirectory() as temp:
            script = Path(temp) / 'install-offsite-sender.sh'
            script.write_text(text, encoding='utf-8')
            return subprocess.run(['bash', str(script), *args], capture_output=True, text=True, timeout=60)

    def test_each_option_of_the_sender_without_a_value_shows_the_usage(self):
        for option in ('--recipient', '--host', '--host-key-file'):
            with self.subTest(option=option):
                done = self.sender(option)
                self.assertEqual(done.returncode, 2, done.stdout + done.stderr)
                self.assertIn('Usage:', done.stderr)
        done = self.sender('--host', 'a.example', '--recipient')
        self.assertEqual(done.returncode, 2)
        self.assertIn('Usage:', done.stderr)

    def test_the_receiver_and_the_name_option_already_check(self):
        receiver = SELF_HOST / 'install-offsite-receiver.sh'
        for script, args in ((receiver, ['--peer']), (receiver, ['--peer', 'x-home']), (SENDER, ['--name'])):
            done = subprocess.run(['bash', str(script), *args], capture_output=True, text=True, timeout=60)
            self.assertEqual(done.returncode, 2, (script.name, args, done.stderr))
            self.assertIn('Usage:', done.stdout + done.stderr)


if __name__ == '__main__':
    unittest.main()
