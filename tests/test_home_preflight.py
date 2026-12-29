import base64
import importlib.util
import socket
import socketserver
import threading
import unittest
import urllib.error
import urllib.parse
from pathlib import Path
from unittest import mock


MODULE_PATH = Path(__file__).resolve().parents[1] / "deploy/self-host/home-preflight.py"
SPEC = importlib.util.spec_from_file_location("home_preflight", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

SERVER = "203.0.113.7"


def fake_resolver(table):
    def resolve(host, family):
        if family != socket.AF_INET:
            return []
        for pattern, addresses in table.items():
            if host == pattern or (pattern.startswith("*.") and host.endswith(pattern[1:])):
                return addresses
        return []
    return resolve


class DnsTests(unittest.TestCase):
    def run_dns(self, table):
        problems, notes = [], []
        with mock.patch.object(MODULE, "resolve", fake_resolver(table)), \
                mock.patch.object(MODULE, "local_addresses", return_value=set()):
            MODULE.check_dns("pds.example.org", "accounts.example.org", [SERVER], problems, notes)
        return problems, notes

    def test_all_records_present(self):
        problems, _ = self.run_dns({
            "pds.example.org": [SERVER], "*.pds.example.org": [SERVER], "accounts.example.org": [SERVER]})
        self.assertEqual(problems, [])

    def test_each_missing_record_is_named_with_the_value_to_add(self):
        problems, _ = self.run_dns({"pds.example.org": [SERVER]})
        self.assertEqual(len(problems), 2)
        self.assertIn("*.pds.example.org", problems[0])
        self.assertIn(f"-> {SERVER}", problems[0])
        self.assertIn("accounts.example.org", problems[1])

    def test_record_pointing_elsewhere_is_reported(self):
        problems, _ = self.run_dns({
            "pds.example.org": ["198.51.100.1"], "*.pds.example.org": [SERVER], "accounts.example.org": [SERVER]})
        self.assertEqual(len(problems), 1)
        self.assertIn("198.51.100.1", problems[0])


class FakeSmtp(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(b"220 test\r\n")
        for raw in self.rfile:
            line = raw.decode().strip().upper()
            if line.startswith("EHLO"):
                self.wfile.write(b"250-test\r\n250 AUTH PLAIN\r\n")
            elif line.startswith("AUTH PLAIN"):
                password = base64.b64decode(raw.split()[2]).split(b"\0")[-1]
                self.wfile.write(b"235 ok\r\n" if password == b"good" else b"535 no\r\n")
            elif line.startswith("QUIT"):
                self.wfile.write(b"221 bye\r\n")
                return
            else:
                self.wfile.write(b"250 ok\r\n")


class SmtpTests(unittest.TestCase):
    def setUp(self):
        socketserver.TCPServer.allow_reuse_address = True
        self.server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), FakeSmtp)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def check(self, url):
        problems, notes, warnings = [], [], []
        with mock.patch.object(MODULE, "spf_note"):
            MODULE.check_smtp(url, "no-reply@example.org", problems, notes, warnings)
        return problems, notes

    def test_good_login_passes(self):
        problems, notes = self.check(f"smtp://u:good@127.0.0.1:{self.port}/")
        self.assertEqual(problems, [])
        self.assertTrue(any("signed in" in note for note in notes))

    def test_refused_password_is_named(self):
        problems, _ = self.check(f"smtp://u:bad@127.0.0.1:{self.port}/")
        self.assertEqual(len(problems), 1)
        self.assertIn("refused the user name or password", problems[0])

    def test_unreachable_server_is_named(self):
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        problems, _ = self.check(f"smtp://u:p@127.0.0.1:{port}/")
        self.assertEqual(len(problems), 1)
        self.assertIn("cannot use", problems[0])

    def test_a_password_that_is_not_url_encoded_is_explained_and_never_repeated(self):
        for password in ("pa55/tail", "pa55#tail", "pa55?tail", "12/34", "12#34", "[pa55"):
            with self.subTest(password=password):
                problems, notes = self.check(f"smtps://mailer:{password}@smtp.example.org:465/")
                self.assertEqual(len(problems), 1, problems)
                self.assertIn("URL-encoded", problems[0])
                for part in ("pa55", "tail", "12", "34", "mailer"):
                    self.assertNotIn(part, problems[0])
                self.assertEqual(notes, [])

    def test_an_encoded_password_is_read(self):
        problems, _ = self.check(f"smtp://u:{urllib.parse.quote('b/a#d?[', safe='')}@127.0.0.1:{self.port}/")
        self.assertIn("refused the user name or password", problems[0])


class PlainSmtpClient:
    """A mail server that is not on this machine and offers no STARTTLS."""
    logins = []

    def __init__(self, host, port, timeout=None):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def ehlo(self):
        pass

    def has_extn(self, name):
        return False

    def login(self, user, password):
        PlainSmtpClient.logins.append(user)


class SmtpWithoutTlsTests(unittest.TestCase):
    def check(self, url):
        problems, notes, warnings = [], [], []
        PlainSmtpClient.logins = []
        with mock.patch.object(MODULE, "spf_note"), mock.patch.object(MODULE.smtplib, "SMTP", PlainSmtpClient):
            MODULE.check_smtp(url, "no-reply@example.org", problems, notes, warnings)
        return problems, notes, warnings

    def test_no_starttls_on_a_remote_server_is_a_problem_and_nobody_signs_in(self):
        problems, notes, warnings = self.check("smtp://u:secret@mail.example.org:587/")
        self.assertEqual(len(problems), 1)
        self.assertIn("STARTTLS", problems[0])
        self.assertNotIn("secret", problems[0])
        self.assertEqual(PlainSmtpClient.logins, [])
        self.assertFalse(any("signed in" in note for note in notes))

    def test_a_relay_on_this_machine_may_skip_tls(self):
        for host in ("127.0.0.1", "localhost", "[::1]"):
            problems, notes, _ = self.check(f"smtp://u:secret@{host}:25/")
            self.assertEqual(problems, [], host)
            self.assertEqual(PlainSmtpClient.logins, ["u"], host)

    def test_a_name_that_merely_starts_like_localhost_is_remote(self):
        problems, _, _ = self.check("smtp://u:secret@localhost.example.org:25/")
        self.assertEqual(len(problems), 1)
        self.assertEqual(PlainSmtpClient.logins, [])


class PartnerTests(unittest.TestCase):
    PARTNER = {"type": "http-adult", "origin": "https://app.example.org",
               "verifyUrl": "https://app.example.org/odp/verify-adult", "secret": "x" * 40}

    def run_partner(self, status=None, error=None, resolves=True):
        problems, notes = [], []
        def fake_open(request, timeout):
            if error:
                raise error
            raise urllib.error.HTTPError(request.full_url, status, "x", {}, None)
        with mock.patch.object(MODULE, "resolve", lambda host, family: ["192.0.2.1"] if resolves and family == socket.AF_INET else []), \
                mock.patch.object(MODULE.urllib.request, "build_opener", lambda *a: mock.Mock(open=fake_open)):
            MODULE.check_partner("app", self.PARTNER, problems, notes)
        return problems

    def test_endpoint_that_rejects_unknown_tokens_passes(self):
        self.assertEqual(self.run_partner(status=401), [])
        self.assertEqual(self.run_partner(status=403), [])

    def test_redirect_is_reported_and_not_followed(self):
        self.assertIn("redirects", self.run_partner(status=302)[0])

    def test_wrong_path_is_reported(self):
        self.assertIn("404", self.run_partner(status=404)[0])

    def test_server_error_is_reported(self):
        self.assertIn("500", self.run_partner(status=500)[0])

    def test_unreachable_is_reported(self):
        self.assertIn("cannot reach", self.run_partner(error=OSError("refused"))[0])

    def test_unresolvable_app_is_reported(self):
        self.assertIn("does not resolve", self.run_partner(status=401, resolves=False)[0])

    def test_endpoint_accepting_a_made_up_token_is_reported(self):
        problems, notes = [], []
        class Reply:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *a): return False
        with mock.patch.object(MODULE, "resolve", lambda host, family: ["192.0.2.1"] if family == socket.AF_INET else []), \
                mock.patch.object(MODULE.urllib.request, "build_opener", lambda *a: mock.Mock(open=lambda request, timeout: Reply())):
            MODULE.check_partner("app", self.PARTNER, problems, notes)
        self.assertIn("accepted a made-up", problems[0])


if __name__ == "__main__":
    unittest.main()
