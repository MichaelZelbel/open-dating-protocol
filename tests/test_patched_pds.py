"""The home's PDS refuses an app whose client metadata no longer resolves, at once (#62).

The stock PDS caches an app's client metadata for an hour, so an app removed from the partners file kept
getting read credentials until the cache expired. The home runs a patched image instead (deploy/pds-patched).
"""

import hashlib
import json
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PATCHED = ROOT / 'deploy' / 'pds-patched'
PROBE = ROOT / 'tests' / 'pds_patched_probe.mjs'
STOCK = re.search(r'FROM (\S+)', (PATCHED / 'Dockerfile').read_text()).group(1)
TAG_PATTERN = r'odp-pds-lab:[0-9a-f]{12}'


def content_tag():
    digest = hashlib.sha256((PATCHED / 'Dockerfile').read_bytes() + (PATCHED / 'patch-pds.mjs').read_bytes())
    return 'odp-pds-lab:' + digest.hexdigest()[:12]


def docker_usable():
    try:
        return subprocess.run(['docker', 'info'], capture_output=True, timeout=30).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def run_patch(directory, text):
    target = Path(directory) / 'client-attestation-verifier.js'
    target.write_text(text)
    done = subprocess.run(['node', str(PATCHED / 'patch-pds.mjs'), str(target)], capture_output=True, text=True)
    return done, target.read_text()


class PatchedPdsIsPinned(unittest.TestCase):
    def test_tag_names_its_build_inputs_everywhere_it_is_used(self):
        for path in ('deploy/cherry-seed/compose.yaml', 'deploy/self-host/install.sh'):
            tags = set(re.findall(TAG_PATTERN, (ROOT / path).read_text()))
            self.assertEqual(tags, {content_tag()}, f'{path} must use the tag build.sh derives; bump it with the patch')

    def test_no_stock_pds_image_is_left_in_the_lab_compose_or_installer(self):
        for path in ('deploy/cherry-seed/compose.yaml', 'deploy/self-host/install.sh'):
            self.assertNotIn(STOCK, (ROOT / path).read_text())

    def test_patch_rewrites_exactly_one_occurrence_and_refuses_anything_else(self):
        import tempfile
        target = '.get(clientId)\n            .catch(invalid(`Could not resolve client metadata'
        with tempfile.TemporaryDirectory() as directory:
            done, text = run_patch(directory, f'before\n{target}\nafter\n')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('.get(clientId, { noCache: true })', text)
            for unpatchable in ('nothing to patch\n', target + '\n' + target + '\n'):
                done, text = run_patch(directory, unpatchable)
                self.assertNotEqual(done.returncode, 0)
                self.assertEqual(text, unpatchable)


@unittest.skipUnless(docker_usable(), 'needs a usable Docker daemon')
class PatchedPdsRefusesRemovedApps(unittest.TestCase):
    @staticmethod
    def probe(image):
        done = subprocess.run(
            ['docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'node',
             '-v', f'{PROBE}:/probe/probe.mjs:ro', image, '/probe/probe.mjs'],
            capture_output=True, text=True, timeout=300)
        assert done.returncode == 0, done.stderr
        return json.loads(done.stdout)

    def test_removed_app_is_refused_at_once_and_after_a_restart_while_the_listed_app_works(self):
        build = subprocess.run(['bash', str(PATCHED / 'build.sh')], capture_output=True, text=True, timeout=900)
        self.assertEqual(build.returncode, 0, build.stderr)
        self.assertEqual(build.stdout.strip(), content_tag())
        result = self.probe(content_tag())
        refused = 'InvalidClientAttestation'
        self.assertEqual(result, {
            'listedFirst': 'accepted', 'removedFirst': 'accepted',
            'removedAfter': refused, 'neverReadRemoved': refused, 'listedAfter': 'accepted',
            'removedAfterRestart': refused, 'listedAfterRestart': 'accepted',
        })

    def test_the_probe_sees_the_defect_in_the_stock_image(self):
        # Skipped when the stock image is not already local: the probe runs offline and must not pull.
        if subprocess.run(['docker', 'image', 'inspect', STOCK], capture_output=True).returncode != 0:
            self.skipTest('stock PDS image not present')
        self.assertEqual(self.probe(STOCK)['removedAfter'], 'accepted')


if __name__ == '__main__':
    unittest.main()
