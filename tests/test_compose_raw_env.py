"""pds.env reaches the container exactly as written, and the installer insists on a Compose that can do it."""
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = ROOT / 'deploy' / 'self-host' / 'compose.yaml'
INSTALL = ROOT / 'deploy' / 'self-host' / 'install.sh'
PREREQUISITES = ROOT / 'deploy' / 'self-host' / 'install-prerequisites.sh'


def function_source(path, name):
    text = path.read_text(encoding='utf-8')
    return re.search(rf'^{name}\(\) \{{\n.*?^\}}\n', text, re.S | re.M).group(0)


class RawEnvFile(unittest.TestCase):
    def test_the_env_file_is_read_raw(self):
        text = COMPOSE.read_text(encoding='utf-8')
        self.assertRegex(text, r'(?s)env_file:\s*\n\s*- path: \$\{PDS_ENV_FILE[^\n]*\n\s*required: true\n\s*format: raw')

    @unittest.skipUnless(shutil.which('docker') and subprocess.run(['docker', 'compose', 'version'], capture_output=True).returncode == 0,
                         'needs docker compose')
    def test_dollar_hash_and_quotes_survive_docker_compose_config(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            (temp / 'deploy.env').write_text(
                f'PDS_IMAGE=example\nPDS_ENV_FILE={temp}/pds.env\nPDS_DATA_DIR={temp}\nPDS_LOCAL_PORT=31338\n', encoding='utf-8')
            (temp / 'pds.env').write_text(
                'PDS_EMAIL_SMTP_URL=smtps://u:a$b#c@h:465/\nPLAIN=x #y\nQUOTED="q"\n', encoding='utf-8')
            result = subprocess.run(['docker', 'compose', '--env-file', str(temp / 'deploy.env'), '-f', str(COMPOSE),
                                     'config', '--format', 'json'], capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)
            environment = json.loads(result.stdout)['services']['pds']['environment']
            # `config` prints a dollar sign doubled; the container gets the single one (checked with a real run)
            self.assertEqual(environment['PDS_EMAIL_SMTP_URL'], 'smtps://u:a$$b#c@h:465/')
            self.assertEqual(environment['PLAIN'], 'x #y')
            self.assertEqual(environment['QUOTED'], '"q"')


class ComposeVersionCheck(unittest.TestCase):
    def check(self, version, path=INSTALL):
        with tempfile.TemporaryDirectory() as temp:
            stub = Path(temp) / 'docker'
            stub.write_text(f'#!/bin/sh\necho "{version}"\n', encoding='utf-8')
            stub.chmod(0o755)
            script = f'{function_source(path, "compose_is_recent_enough")}\ncompose_is_recent_enough\n'
            return subprocess.run(['bash', '-c', script], env=dict(os.environ, PATH=f'{temp}:{os.environ["PATH"]}'),
                                  capture_output=True, check=False).returncode == 0

    @unittest.skipIf(os.name == 'nt', 'bash only')
    def test_only_2_30_or_newer_passes(self):
        for path in (INSTALL, PREREQUISITES):
            for version, expected in (('2.29.9', False), ('v2.29.7', False), ('2.30.0', True), ('v2.40.1', True),
                                      ('5.5.1', True), ('1.29.2', False), ('', False), ('garbage', False)):
                self.assertEqual(self.check(version, path), expected, f'{path.name} {version}')

    def test_the_installer_stops_with_a_clear_message(self):
        text = INSTALL.read_text(encoding='utf-8')
        self.assertIn('Docker Compose 2.30 or newer is required', text)


if __name__ == '__main__':
    unittest.main()
