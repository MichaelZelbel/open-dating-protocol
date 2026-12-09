from pathlib import Path
import unittest

SNIPPET = Path(__file__).resolve().parents[1] / 'deploy' / 'authority-service' / 'accounts.opendatingprotocol.com.caddy'


class AccountsSnippetTests(unittest.TestCase):
    def test_standby_paths_go_to_the_standby_and_the_rest_to_accounts(self):
        # The production installer overwrites the live file with this snippet; losing the
        # standby route would take the backup home offline.
        text = SNIPPET.read_text()
        self.assertIn('handle /v1/standby/* {\n    reverse_proxy 127.0.0.1:31360\n  }', text)
        self.assertIn('  handle {\n    reverse_proxy 127.0.0.1:31342\n  }', text)
        self.assertLess(text.index('/v1/standby/*'), text.rindex('handle {'))
        self.assertEqual(text.count('reverse_proxy'), 2)


if __name__ == '__main__':
    unittest.main()
