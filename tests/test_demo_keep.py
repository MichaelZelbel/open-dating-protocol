import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
RUN = (ROOT / 'demo/run.sh').read_text(encoding='utf-8')


class DemoKeepTests(unittest.TestCase):
    def run_keep(self, existing_instance, marker=False, option='--keep', marker_text='work=/nowhere\n'):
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
                (scratch / f'odp-demo-keep-{os.getuid()}.env').write_text(marker_text, encoding='utf-8')
            env = {**os.environ, 'PATH': f'{scratch}:{os.environ["PATH"]}', 'TMPDIR': str(scratch),
                   'DOCKER_LOG': str(log), 'EXISTING_PROJECT': existing_instance}
            result = subprocess.run(['bash', str(ROOT / 'demo/run.sh'), option], env=env, capture_output=True, text=True)
            calls = log.read_text(encoding='utf-8') if log.exists() else ''
            return result, calls

    def test_keep_refuses_while_a_kept_demo_exists(self):
        result, calls = self.run_keep('none', marker=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn('already running', result.stderr)
        self.assertNotIn('ps ', calls)

    def test_stop_removes_every_project_the_kept_demo_recorded_and_no_other(self):
        result, calls = self.run_keep('none', marker=True, option='--stop',
                                      marker_text='work=/nowhere\nproject=odp-two-homes-abc\n')
        self.assertEqual(result.returncode, 0, result.stderr)
        projects = set(re.findall(r'label=com\.docker\.compose\.project=(\S+)', calls))
        self.assertEqual(projects, {'odp-two-homes-abc', 'odp-two-homes-abc-home', 'odp-two-homes-abc-cherry-seed',
                                    'odp-two-homes-abc-city-walks', 'odp-two-homes-abc-world-hangouts'})

    def test_kept_instances_never_use_the_names_up_sh_gives_a_persons_own_instance(self):
        self.assertNotIn('up.sh', re.sub(r'#.*', '', RUN))
        self.assertNotIn('cherry-seed-$', RUN)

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
