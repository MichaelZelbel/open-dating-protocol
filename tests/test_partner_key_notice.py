"""The generated partner key is announced by every run until one has finished, and never printed into a log."""
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HOME = Path(__file__).resolve().parents[1] / 'deploy' / 'self-host' / 'install-home.sh'
SECRET = 'k' * 40


def function_source():
    text = HOME.read_text(encoding='utf-8')
    return re.search(r'^announce_partner_key\(\) \{\n.*?^\}\n', text, re.S | re.M).group(0)


@unittest.skipUnless(sys.platform.startswith('linux'), 'needs Linux')
class PartnerKeyNotice(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.partners = root / 'odp-partners.json'
        self.partners.write_text(json.dumps({'first-app': {
            'type': 'http-adult', 'origin': 'https://app.example.org',
            'verifyUrl': 'https://app.example.org/verify', 'secret': SECRET}}), encoding='utf-8')
        self.pending = root / 'odp-partners.json.key-not-yet-given'
        self.pending.write_text('', encoding='utf-8')
        self.prefix = (f'default_partners={self.partners}; ODP_PARTNERS_FILE={self.partners}; '
                       f'partner_key_pending={self.pending}\n{function_source()}\n')

    def announce(self):
        """A later run reaching the end, with its output going to a log file (not a terminal)."""
        log = Path(self.temp.name) / 'log'
        with log.open('w') as handle:
            subprocess.run(['bash', '-c', f'{self.prefix}announce_partner_key'], stdout=handle, check=True)
        return log.read_text(encoding='utf-8')

    def test_a_later_run_still_says_the_key_must_go_to_the_app(self):
        # the first run stopped before the end: it never called the announcement, so the marker is still there
        self.assertTrue(self.pending.exists())
        text = self.announce()
        self.assertIn("'first-app'", text)
        self.assertIn(str(self.partners), text)

    def test_into_a_log_the_key_is_not_printed_only_its_file_is_named(self):
        self.assertNotIn(SECRET, self.announce())

    def test_the_notice_ends_when_a_run_has_finished(self):
        self.announce()
        self.assertFalse(self.pending.exists())
        self.assertEqual(self.announce(), '')

    def test_on_a_terminal_the_key_is_shown(self):
        import pty
        output = bytearray()

        def read(fd):
            data = os.read(fd, 4096)
            output.extend(data)
            return data
        pty.spawn(['bash', '-c', f'{self.prefix}announce_partner_key'], read)
        self.assertIn(SECRET, output.decode('utf-8', 'replace'))
        self.assertFalse(self.pending.exists())

    def test_no_marker_means_no_notice(self):
        self.pending.unlink()
        self.assertEqual(self.announce(), '')

    def test_another_partners_file_is_not_this_installers_key(self):
        other = Path(self.temp.name) / 'other.json'
        other.write_text(self.partners.read_text(encoding='utf-8'), encoding='utf-8')
        log = Path(self.temp.name) / 'log2'
        with log.open('w') as handle:
            subprocess.run(['bash', '-c', f'{self.prefix}ODP_PARTNERS_FILE={other}\nannounce_partner_key'], stdout=handle, check=True)
        self.assertEqual(log.read_text(encoding='utf-8'), '')

    def test_the_installer_leaves_the_marker_when_it_generates_the_key(self):
        text = HOME.read_text(encoding='utf-8')
        self.assertLess(text.index('PY\n      # A run that stops'), text.index('"$partner_key_pending"; fi'))
        self.assertGreater(text.rindex('announce_partner_key'), text.index('Public HTTPS'))


def reuse_source():
    text = HOME.read_text(encoding='utf-8')
    return re.search(r'^reuse_partner_file\(\) \{\n.*?^\}\n', text, re.S | re.M).group(0)


@unittest.skipUnless(sys.platform.startswith('linux'), 'needs Linux')
class RepeatedRunWithTheSamePartner(unittest.TestCase):
    """The first run stopped early; the operator repeats the same command, with --partner-id this time."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.partners = root / 'odp-partners.json'
        self.partners.write_text(json.dumps({'first-app': {
            'type': 'http-adult', 'origin': 'https://app.example.org',
            'verifyUrl': 'https://app.example.org/verify', 'secret': SECRET}}), encoding='utf-8')
        self.pending = root / 'odp-partners.json.key-not-yet-given'
        self.pending.write_text('', encoding='utf-8')

    def run_reuse(self, **given):
        env = {**os.environ, 'ODP_PARTNER_ID': '', 'ODP_PARTNER_ORIGIN': '', 'ODP_PARTNER_VERIFY_URL': '', 'ODP_PARTNER_SECRET': '', **given}
        script = (f'die() {{ printf "%s\\n" "$1" >&2; exit "${{2:-1}}"; }}\nlog() {{ printf "==> %s\\n" "$*"; }}\n'
                  f'default_partners={self.partners}; partner_key_pending={self.pending}\n{reuse_source()}\nreuse_partner_file\necho CONTINUED')
        return subprocess.run(['bash', '-c', script], env=env, capture_output=True, text=True, check=False)

    def test_the_same_settings_reuse_the_file_and_the_run_goes_on(self):
        result = self.run_reuse(ODP_PARTNER_ID='first-app', ODP_PARTNER_ORIGIN='https://app.example.org',
                                ODP_PARTNER_VERIFY_URL='https://app.example.org/verify')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('CONTINUED', result.stdout)
        self.assertTrue(self.pending.exists(), 'the key still has to be announced at the end of a finished run')

    def test_no_partner_flags_at_all_also_goes_on(self):
        self.assertIn('CONTINUED', self.run_reuse().stdout)

    def test_different_settings_are_refused_but_the_open_key_is_still_mentioned(self):
        result = self.run_reuse(ODP_PARTNER_ID='first-app', ODP_PARTNER_ORIGIN='https://other.example.org')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('CONTINUED', result.stdout)
        self.assertIn('already exists', result.stderr)
        self.assertIn('has not been given to the app yet', result.stderr)
        self.assertNotIn(SECRET, result.stderr + result.stdout)

    def test_a_different_id_is_refused_and_without_a_marker_nothing_is_said_about_a_key(self):
        self.pending.unlink()
        result = self.run_reuse(ODP_PARTNER_ID='second-app')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('has not been given', result.stderr)

    def test_a_given_secret_must_match_too(self):
        self.assertNotEqual(self.run_reuse(ODP_PARTNER_ID='first-app', ODP_PARTNER_SECRET='z' * 40).returncode, 0)
        self.assertEqual(self.run_reuse(ODP_PARTNER_ID='first-app', ODP_PARTNER_SECRET=SECRET).returncode, 0)


if __name__ == '__main__':
    unittest.main()
