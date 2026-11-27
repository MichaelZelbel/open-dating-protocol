import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
RUN = (ROOT / 'demo/run.sh').read_text(encoding='utf-8')


class DemoKeepTests(unittest.TestCase):
    def test_keep_starts_standalone_instances_with_their_own_home(self):
        self.assertFalse((ROOT / 'demo/instance.keep.yaml').exists())
        self.assertNotIn('instance.keep.yaml', RUN)
        self.assertNotIn('KEEP_PORT', RUN)
        keep = RUN[RUN.index('if [[ "$keep" == true ]]; then\n  # The scripted'):]
        self.assertIn('up.sh" --with-home', keep)
        self.assertIn('--app-id', keep)
        self.assertIn('--look', keep)

    def test_stop_removes_instances_by_name(self):
        stop = RUN[RUN.index('if [[ "$stop" == true ]]'):RUN.index('if [[ "$keep" == true ]]')]
        self.assertIn('down.sh" --name', stop)

    def test_scenario_isolation_checks_remain(self):
        self.assertIn('An instance publishes a port.', RUN)
        self.assertIn('check_internal "$ODP_DEMO_LAB_NETWORK"', RUN)
        self.assertIn('check_internal "$(instance_project "$instance")_internal"', RUN)

    def run_keep(self, existing_instance, marker=False):
        with tempfile.TemporaryDirectory() as temp:
            scratch = Path(temp)
            log = scratch / 'docker.log'
            docker = scratch / 'docker'
            docker.write_text('''#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG"
if [[ "$1" == ps && "$*" == *"$EXISTING_PROJECT"* ]]; then echo abc123; fi
exit 0
''', encoding='utf-8')
            docker.chmod(0o755)
            if marker:
                (scratch / f'odp-demo-keep-{os.getuid()}.env').write_text('work=/nowhere\n', encoding='utf-8')
            env = {**os.environ, 'PATH': f'{scratch}:{os.environ["PATH"]}', 'TMPDIR': str(scratch),
                   'DOCKER_LOG': str(log), 'EXISTING_PROJECT': existing_instance}
            result = subprocess.run(['bash', str(ROOT / 'demo/run.sh'), '--keep'], env=env, capture_output=True, text=True)
            calls = log.read_text(encoding='utf-8') if log.exists() else ''
            return result, calls

    def test_keep_refuses_a_same_named_instance_before_touching_anything(self):
        result, calls = self.run_keep('cherry-seed-city-walks')
        self.assertEqual(result.returncode, 1)
        self.assertIn('already exists', result.stderr)
        self.assertNotRegex(calls, r'(^|\n)(rm|compose --progress)')

    def test_keep_refuses_while_a_kept_demo_exists(self):
        result, calls = self.run_keep('none', marker=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn('already running', result.stderr)
        self.assertNotIn('ps ', calls)

    def test_instance_slugs_equal_slug_of_name(self):
        rows = re.search(r'^instances=\((.*)\)$', RUN, re.M).group(1)
        lib = str(ROOT / 'deploy/cherry-seed/lib.mjs')
        found = re.findall(r'"([^:"]+):([^:"]+):([^:"]+)"', rows)
        self.assertEqual(len(found), 3)
        for name, slug, _look in found:
            computed = subprocess.run(
                ['node', '--input-type=module', '-e', f'import {{ slugOf }} from "{lib}"; console.log(slugOf(process.argv[1]))', name],
                capture_output=True, text=True, check=True).stdout.strip()
            self.assertEqual(computed, slug)


if __name__ == '__main__':
    unittest.main()
