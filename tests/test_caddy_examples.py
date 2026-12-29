"""Every Caddy site for the PDS that the documents and the repository show blocks the public blob route, as a home does."""
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RENDER = ROOT / 'deploy' / 'self-host' / 'render-home-proxy.py'
SKIP = {'node_modules', '.git', 'dist'}
FENCE = re.compile(r'^([ \t]*)```[^\n]*\n(.*?)^[ \t]*```', re.S | re.M)


def lines(text):
    """The text without comments and indentation."""
    return [line.strip() for line in text.splitlines() if line.strip() and not line.strip().startswith('#')]


def installed_rule():
    """The lines the installed home has for the route, from its matcher to the end of its handle block."""
    with tempfile.TemporaryDirectory() as directory:
        env = dict(os.environ, ODP_PDS_HOST='pds.example.org', ODP_ACCOUNTS_HOST='accounts.example.org',
                   ODP_CONTACT_EMAIL='admin@example.org', ODP_PDS_PORT='31338', ODP_CADDY_BIN='/usr/bin/caddy')
        subprocess.run([sys.executable, str(RENDER), directory], env=env, check=True)
        found = lines((Path(directory) / 'Caddyfile').read_text(encoding='utf-8'))
    start = next(i for i, line in enumerate(found) if line.startswith('@odp_public_blob '))
    return found[start:found.index('}', start) + 1]


def pds_sites():
    """(where, lines) of every Caddy text that sends a site to the PDS: code blocks of documents, and .caddy files."""
    for path in sorted(ROOT.rglob('*')):
        if SKIP & set(path.relative_to(ROOT).parts) or path.suffix not in ('.md', '.caddy') or not path.is_file():
            continue
        text = path.read_text(encoding='utf-8')
        for block in ([text] if path.suffix == '.caddy' else [found.group(2) for found in FENCE.finditer(text)]):
            if re.search(r'reverse_proxy\s+\S*:31338\b', block) or re.search(r'^\s*(\*\.)?pds\.\S+.*\{', block, re.M) and 'reverse_proxy' in block:
                yield path.relative_to(ROOT).as_posix(), lines(block)


class CaddyExamples(unittest.TestCase):
    def test_every_example_that_proxies_the_pds_has_the_rule_of_the_installed_home(self):
        rule = installed_rule()
        self.assertEqual(rule[-2:], ['respond "Not found" 404', '}'])
        sites = list(pds_sites())
        self.assertIn('deploy/self-host/README.md', [where for where, _ in sites])
        for where, site in sites:
            with self.subTest(where):
                self.assertTrue(any(site[i:i + len(rule)] == rule for i in range(len(site))), f'{where} lacks the rule {rule}')


if __name__ == '__main__':
    unittest.main()
