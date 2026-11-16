import importlib.util
import sqlite3
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen


MODULE_PATH = Path(__file__).resolve().parents[1] / "deploy/self-host/tls-ask.py"
SPEC = importlib.util.spec_from_file_location("tls_ask", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class TlsAskTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.database = Path(self.temp.name) / "account.sqlite"
        with sqlite3.connect(self.database) as db:
            db.execute(
                'CREATE TABLE actor (did TEXT, handle TEXT, "takedownRef" TEXT, '
                '"deactivatedAt" TEXT, "deleteAfter" TEXT)'
            )
            db.execute('CREATE TABLE account (did TEXT PRIMARY KEY)')
            db.executemany(
                'INSERT INTO actor VALUES (?, ?, ?, ?, ?)',
                [
                    ("did:plc:alice", "alice.pds.example.org", None, None, None),
                    ("did:plc:banned", "banned.pds.example.org", "mod", None, None),
                    ("did:plc:paused", "paused.pds.example.org", None, "now", None),
                    ("did:plc:deleting", "deleting.pds.example.org", None, None, "soon"),
                    ("did:plc:orphan", "orphan.pds.example.org", None, None, None),
                ],
            )
            db.executemany(
                'INSERT INTO account VALUES (?)',
                [("did:plc:alice",), ("did:plc:banned",), ("did:plc:paused",), ("did:plc:deleting",)],
            )
        self.documents = Path(self.temp.name) / "examples" / "did"
        for label in ("demo-01", "demo-10"):
            (self.documents / f"{label}.pds.example.org").mkdir(parents=True)
            (self.documents / f"{label}.pds.example.org" / "did.json").write_text("{}", encoding="utf-8")
        (self.documents / "demo-11.pds.example.org").mkdir(parents=True)
        (self.documents / "demo-11.pds.example.org" / "did.json").write_text("{}", encoding="utf-8")
        self.server = ThreadingHTTPServer(
            ("127.0.0.1", 0), MODULE.make_handler("pds.example.org", self.database, self.documents)
        )
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temp.cleanup()

    def status(self, path):
        url = f"http://127.0.0.1:{self.server.server_port}{path}"
        try:
            with urlopen(url, timeout=2) as response:
                return response.status
        except HTTPError as error:
            return error.code

    def test_service_hostname_and_active_account_allowed(self):
        self.assertEqual(self.status("/?domain=pds.example.org"), 200)
        self.assertEqual(self.status("/?domain=alice.pds.example.org"), 200)

    def test_inactive_and_unknown_accounts_denied(self):
        for domain in (
            "banned.pds.example.org",
            "paused.pds.example.org",
            "deleting.pds.example.org",
            "unknown.pds.example.org",
            "orphan.pds.example.org",
        ):
            self.assertEqual(self.status("/?domain=" + domain), 403)

    def test_prepared_example_names_allowed_before_their_accounts_exist(self):
        # A did:web account can only be created after its document resolves over
        # HTTPS, so the certificate has to come first for exactly these names.
        self.assertEqual(self.status("/?domain=demo-01.pds.example.org"), 200)
        self.assertEqual(self.status("/?domain=demo-10.pds.example.org"), 200)

    def test_example_names_outside_the_allowlist_denied(self):
        for domain in (
            "demo-11.pds.example.org",  # a prepared document is not enough
            "demo-00.pds.example.org",
            "demo-1.pds.example.org",
            "demo-02.pds.example.org",  # inside the allowlist, but not prepared
            "demo.pds.example.org",
        ):
            self.assertEqual(self.status("/?domain=" + domain), 403, domain)

    def test_other_domains_and_bad_requests_denied(self):
        for path in (
            "/?domain=evil.example.org",
            "/?domain=alice.pds.example.org.evil.com",
            "/?domain=deep.alice.pds.example.org",
            "/?domain=alice.pds.example.org&domain=evil.example.org",
            "/?domain=alice.pds.example.org&x=1",
            "/other?domain=pds.example.org",
            "/",
        ):
            self.assertEqual(self.status(path), 403)


if __name__ == "__main__":
    unittest.main()
