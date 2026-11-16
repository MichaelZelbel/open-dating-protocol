import importlib.util
import tempfile
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).resolve().parents[1] / "deploy/self-host/integrations/godspeed-caddy-ask.py"
SPEC = importlib.util.spec_from_file_location("godspeed_caddy_ask", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class CaddyAskTests(unittest.TestCase):
    def test_insert_once_and_preserve_other_sites(self):
        original = "{\n\tadmin off\n}\n\nexample.org {\n\trespond ok\n}\n"
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "Caddyfile"
            site = Path(directory) / "open-dating-protocol.caddy"
            source = Path(directory) / "source.caddy"
            file.write_text(original, encoding="utf-8")
            source.write_text("pds.example.org { reverse_proxy 127.0.0.1:31338 }\n", encoding="utf-8")
            MODULE.apply(file, site, source)
            first = file.read_text(encoding="utf-8")
            self.assertEqual(site.read_text(encoding="utf-8"), source.read_text(encoding="utf-8"))
            MODULE.apply(file, site, source)
            self.assertEqual(file.read_text(encoding="utf-8"), first)
            self.assertTrue(first.endswith("\nexample.org {\n\trespond ok\n}\n"))
            self.assertEqual(first.count("on_demand_tls"), 1)

    def test_reject_unexpected_global_block(self):
        for content in (
            "example.org {\n\trespond ok\n}\n",
            "{\n\tadmin off\n\tdebug\n}\n",
            "{\n\tadmin off\n\ton_demand_tls {\n\t\task http://evil/\n\t}\n}\n",
        ):
            with self.assertRaises(ValueError):
                MODULE.updated(content)

    def test_disables_only_dating_route_on_unknown_global_layout(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "Caddyfile"
            site = Path(directory) / "open-dating-protocol.caddy"
            source = Path(directory) / "source.caddy"
            content = "{\n\tadmin off\n\tdebug\n}\n\nexample.org { respond ok }\n"
            file.write_text(content, encoding="utf-8")
            site.write_text("old dating route\n", encoding="utf-8")
            source.write_text("new dating route\n", encoding="utf-8")
            MODULE.apply(file, site, source)
            self.assertEqual(file.read_text(encoding="utf-8"), content)
            self.assertFalse(site.exists())
            self.assertEqual(site.with_suffix(".disabled").read_text(encoding="utf-8"), "old dating route\n")


if __name__ == "__main__":
    unittest.main()
