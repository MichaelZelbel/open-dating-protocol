"""The alert mail for a failing PDS check, backup, off-site copy or account-service check."""
import importlib.util
import os
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SELF_HOST = ROOT / 'deploy' / 'self-host'
SCRIPT = SELF_HOST / 'odp-alert.py'
SPEC = importlib.util.spec_from_file_location('odp_alert', SCRIPT)
ALERT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ALERT)

SECRET = 'Pa$$w0rd #not-a-comment "quoted"'


class MailBox(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self):
        self.messages = []
        super().__init__(('127.0.0.1', 0), MailHandler)


class MailHandler(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(b'220 test\r\n')
        data = None
        for raw in self.rfile:
            line = raw.decode('utf-8', 'replace').rstrip('\r\n')
            if data is not None:
                if line == '.':
                    self.server.messages.append('\n'.join(data))
                    data = None
                    self.wfile.write(b'250 ok\r\n')
                else:
                    data.append(line)
                continue
            verb = line.split(' ')[0].upper()
            if verb == 'EHLO':
                self.wfile.write(b'250 test\r\n')
            elif verb == 'DATA':
                data = []
                self.wfile.write(b'354 go\r\n')
            elif verb == 'QUIT':
                self.wfile.write(b'221 bye\r\n')
                return
            else:
                self.wfile.write(b'250 ok\r\n')


class FakeSMTP:
    """Records what the sender does; offers STARTTLS or not."""
    offers_starttls = True
    calls = []

    def __init__(self, host, port, timeout=None, context=None):
        FakeSMTP.calls = [('connect', host, port)]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def ehlo(self):
        FakeSMTP.calls.append(('ehlo',))

    def has_extn(self, name):
        return name == 'starttls' and FakeSMTP.offers_starttls

    def starttls(self, context=None):
        FakeSMTP.calls.append(('starttls',))

    def login(self, user, password):
        FakeSMTP.calls.append(('login', user))

    def send_message(self, message):
        FakeSMTP.calls.append(('send',))


class TransportRules(unittest.TestCase):
    def message(self):
        return ALERT.build_message(
            {'PDS_HOSTNAME': 'home.example', 'PDS_CONTACT_EMAIL_ADDRESS': 'ops@home.example'},
            'odp-pds-health.service', 0)

    def test_no_starttls_means_no_login_and_no_mail(self):
        FakeSMTP.offers_starttls = False
        with self.assertRaises(ALERT.AlertError) as caught:
            ALERT.deliver('smtp://user:secret@mail.example:587', self.message(), smtp_cls=FakeSMTP)
        self.assertNotIn(('login', 'user'), FakeSMTP.calls)
        self.assertNotIn(('send',), FakeSMTP.calls)
        self.assertNotIn('secret', str(caught.exception))
        self.assertNotIn('mail.example', str(caught.exception))

    def test_starttls_comes_before_login(self):
        FakeSMTP.offers_starttls = True
        ALERT.deliver('smtp://user:secret@mail.example:587', self.message(), smtp_cls=FakeSMTP)
        names = [call[0] for call in FakeSMTP.calls]
        self.assertLess(names.index('starttls'), names.index('login'))
        self.assertIn('send', names)

    def test_a_relay_on_loopback_may_skip_tls(self):
        FakeSMTP.offers_starttls = False
        for host in ('127.0.0.1', 'localhost', '[::1]'):
            ALERT.deliver(f'smtp://user:secret@{host}:25', self.message(), smtp_cls=FakeSMTP)
            self.assertIn(('send',), FakeSMTP.calls)

    def test_a_name_that_only_looks_like_loopback_is_not_loopback(self):
        FakeSMTP.offers_starttls = False
        with self.assertRaises(ALERT.AlertError):
            ALERT.deliver('smtp://user:secret@localhost.example.org:25', self.message(), smtp_cls=FakeSMTP)

    def test_smtps_uses_the_encrypted_connection_from_the_start(self):
        used = []

        class FakeSSL(FakeSMTP):
            def __init__(self, host, port, timeout=None, context=None):
                used.append((host, port, context is not None))
                super().__init__(host, port)
        ALERT.deliver('smtps://user:secret@mail.example/', self.message(), smtp_cls=FakeSMTP, ssl_cls=FakeSSL)
        self.assertEqual(used, [('mail.example', 465, True)])


class Incidents(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.box = MailBox()
        threading.Thread(target=self.box.serve_forever, daemon=True).start()
        self.addCleanup(self.box.server_close)
        self.addCleanup(self.box.shutdown)
        self.state = self.root / 'state'
        self.env_file = self.root / 'pds.env'
        self.write_env(f'smtp://127.0.0.1:{self.box.server_address[1]}')

    def write_env(self, url):
        self.env_file.write_text(
            '# a comment\n'
            'PDS_HOSTNAME=home.example\n'
            f'PDS_EMAIL_SMTP_URL={url}\n'
            'PDS_EMAIL_FROM_ADDRESS=no-reply@home.example\n'
            'PDS_CONTACT_EMAIL_ADDRESS=ops@home.example\n', encoding='utf-8')

    def run_alert(self, *args, interval='3600'):
        env = dict(os.environ, ODP_ALERT_ENV=str(self.env_file), ODP_ALERT_STATE=str(self.state),
                   ODP_ALERT_MIN_INTERVAL=interval)
        return subprocess.run([sys.executable, str(SCRIPT), *args], env=env, capture_output=True, text=True, check=False)

    def test_the_mail_names_home_unit_time_and_the_journal_command_only(self):
        result = self.run_alert('notify', 'odp-pds-backup.service')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.box.messages), 1)
        body = self.box.messages[0]
        self.assertIn('home.example', body)
        self.assertIn('odp-pds-backup.service', body)
        self.assertIn('journalctl -u odp-pds-backup.service', body)
        self.assertIn('To: ops@home.example', body)
        self.assertRegex(body, r'\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC')

    def test_one_mail_per_incident_and_a_success_ends_it(self):
        for _ in range(3):
            self.assertEqual(self.run_alert('notify', 'odp-pds-health.service').returncode, 0)
        self.assertEqual(len(self.box.messages), 1)
        self.run_alert('clear', 'odp-pds-health.service')
        # a flapping check must not mail again within the hour
        self.run_alert('notify', 'odp-pds-health.service')
        self.assertEqual(len(self.box.messages), 1)
        # once the hour has passed, the next failure after a success is a new incident
        (self.state / 'odp-pds-health.service.last-mail').write_text(f'{int(time.time()) - 4000}\n')
        self.run_alert('notify', 'odp-pds-health.service')
        self.assertEqual(len(self.box.messages), 2)

    def test_a_problem_that_lasts_past_the_hour_still_mails_only_once(self):
        self.run_alert('notify', 'odp-pds-health.service')
        (self.state / 'odp-pds-health.service.last-mail').write_text(f'{int(time.time()) - 4000}\n')
        self.run_alert('notify', 'odp-pds-health.service')
        self.assertEqual(len(self.box.messages), 1)

    def test_units_are_independent(self):
        self.run_alert('notify', 'odp-pds-health.service')
        self.run_alert('notify', 'odp-pds-offsite.service')
        self.assertEqual(len(self.box.messages), 2)

    def test_a_failed_send_leaves_no_marker_and_does_not_print_the_address(self):
        free = socket.socket()
        free.bind(('127.0.0.1', 0))
        port = free.getsockname()[1]
        free.close()
        self.write_env(f'smtp://user:{SECRET}@127.0.0.1:{port}')
        result = self.run_alert('notify', 'odp-pds-health.service')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(list(self.state.glob('*')) if self.state.exists() else [])
        for text in (result.stdout, result.stderr):
            self.assertNotIn('Pa$$w0rd', text)
            self.assertNotIn(str(port), text)
        # and the next failure tries again, now that a mail server answers
        self.write_env(f'smtp://127.0.0.1:{self.box.server_address[1]}')
        self.assertEqual(self.run_alert('notify', 'odp-pds-health.service').returncode, 0)
        self.assertEqual(len(self.box.messages), 1)

    def test_a_password_with_dollar_hash_and_quotes_is_read_as_written(self):
        self.write_env(f'smtp://user:{SECRET.replace(" ", "%20").replace("#", "%23").replace(chr(34), "%22")}@127.0.0.1:{self.box.server_address[1]}')
        self.assertEqual(ALERT.read_env(self.env_file)['PDS_EMAIL_SMTP_URL'].count('$$'), 1)

    def test_clearing_never_fails_even_when_the_marker_cannot_be_removed(self):
        self.run_alert('notify', 'odp-pds-health.service')
        incident = self.state / 'odp-pds-health.service.incident'
        incident.unlink()
        incident.mkdir()  # unlink raises IsADirectoryError / PermissionError, which must not escape
        self.assertEqual(self.run_alert('clear', 'odp-pds-health.service').returncode, 0)

    def test_a_bad_unit_name_is_refused(self):
        for unit in ('../etc/passwd', 'x', 'a b.service', 'a\nb.service'):
            self.assertEqual(self.run_alert('notify', unit).returncode, 2)
        self.assertEqual(len(self.box.messages), 0)

    def test_an_empty_smtp_setting_is_a_clear_failure(self):
        self.write_env('')
        result = self.run_alert('notify', 'odp-pds-health.service')
        self.assertEqual(result.returncode, 1)
        self.assertIn('PDS_EMAIL_SMTP_URL', result.stderr)


class Wiring(unittest.TestCase):
    UNITS = ('odp-pds-health.service', 'odp-pds-backup.service', 'odp-pds-offsite.service')

    def test_every_check_unit_alerts_on_failure(self):
        paths = [SELF_HOST / 'systemd' / name for name in self.UNITS]
        paths.append(ROOT / 'deploy' / 'authority-service' / 'odp-authority-health.service')
        for path in paths:
            self.assertIn('OnFailure=odp-alert@%n.service', path.read_text(encoding='utf-8'), path.name)

    def test_backup_and_offsite_end_the_incident_on_success_but_the_health_checks_do_it_themselves(self):
        for name in ('odp-pds-backup.service', 'odp-pds-offsite.service'):
            self.assertIn('odp-alert.py clear %n', (SELF_HOST / 'systemd' / name).read_text(encoding='utf-8'), name)
        # a health check exits 0 for "starting", a held lock and a first repair: only a healthy answer may end the incident
        for path in (SELF_HOST / 'systemd' / 'odp-pds-health.service', ROOT / 'deploy' / 'authority-service' / 'odp-authority-health.service'):
            self.assertNotIn('ExecStartPost', path.read_text(encoding='utf-8'), path.name)
        for path in (SELF_HOST / 'health.sh', SELF_HOST / 'authority-health-generic.sh', ROOT / 'deploy' / 'authority-service' / 'health.sh'):
            self.assertIn('odp-alert.py', path.read_text(encoding='utf-8'), path.name)

    def test_the_template_unit_runs_the_script_for_its_instance(self):
        text = (SELF_HOST / 'systemd' / 'odp-alert@.service').read_text(encoding='utf-8')
        self.assertIn('odp-alert.py notify %i', text)

    def test_there_is_one_mail_path_for_the_account_service(self):
        for path in (ROOT / 'deploy' / 'authority-service' / 'health.sh', SELF_HOST / 'authority-health-generic.sh'):
            text = path.read_text(encoding='utf-8')
            self.assertNotIn('smtplib', text, path.name)
            self.assertNotIn('resend', text.lower(), path.name)

    def test_every_installer_of_these_units_also_installs_the_alert(self):
        for name in ('install.sh', 'install-offsite-sender.sh', 'install-production-authority.sh'):
            text = (SELF_HOST / name).read_text(encoding='utf-8')
            self.assertIn('odp-alert.py', text, name)
            self.assertIn('odp-alert@.service', text, name)
        # install-home.sh and install-authority.sh get it through install.sh, which they run first
        self.assertIn('install.sh', (SELF_HOST / 'install-home.sh').read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()
