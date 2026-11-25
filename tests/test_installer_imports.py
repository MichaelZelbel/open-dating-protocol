"""Every relative import of the admission service must be installed by both installers."""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVICE = ROOT / 'deploy' / 'authority-service' / 'server.mjs'
INSTALLERS = [
    ROOT / 'deploy' / 'self-host' / 'install-home.sh',
    ROOT / 'deploy' / 'self-host' / 'install-production-authority.sh',
]


class InstallerImports(unittest.TestCase):
    def test_every_relative_import_is_installed(self):
        imports = set(re.findall(r"from '\./([\w.-]+\.mjs)'", SERVICE.read_text()))
        self.assertIn('apps-config.mjs', imports)
        for installer in INSTALLERS:
            text = installer.read_text()
            for name in imports:
                self.assertIn(name, text, f'{installer.name} does not install {name}')


if __name__ == '__main__':
    unittest.main()
