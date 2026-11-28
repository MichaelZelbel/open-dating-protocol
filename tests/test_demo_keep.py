import fcntl
import os
import re
import subprocess
import tempfile
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
RUN = (ROOT / 'demo/run.sh').read_text(encoding='utf-8')


class DemoKeepTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name)
        self.log = self.scratch / 'docker.log'
        docker = self.scratch / 'docker'
        docker.write_text('''#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG"
if [[ "$GATE_STARTUP" == true ]]; then
  if [[ "$1" == compose && " $* " == *" config --images "* ]]; then
    touch "$TMPDIR/provisioning"
    for _ in $(seq 200); do
      [[ -e "$TMPDIR/release" ]] && exit 9
      sleep 0.05
    done
    exit 10
  fi
  if [[ "$1" == ps ]]; then echo abc123; fi
fi
if [[ "$1" == ps && -n "$EXISTING_PROJECT" && "$*" == *"project=$EXISTING_PROJECT" ]]; then echo abc123; fi
exit 0
''', encoding='utf-8')
        docker.chmod(0o755)
        self.env = {**os.environ, 'PATH': f'{self.scratch}:{os.environ["PATH"]}', 'TMPDIR': str(self.scratch),
                    'DOCKER_LOG': str(self.log), 'EXISTING_PROJECT': '', 'GATE_STARTUP': 'false'}

    def state_env(self, name):
        return {**self.env, 'XDG_STATE_HOME': str(self.scratch / name)}

    def make_record(self, name, token):
        state = self.scratch / name
        work = self.scratch / f'odp-two-homes.{token}'
        work.mkdir()
        record = state / 'odp-demo/run'
        record.parent.mkdir(parents=True, mode=0o700)
        project = f'odp-two-homes-{token}'
        record.write_bytes(f'{state}\0{project}\0{work}\0'.encode())
        return record, project, work

    def run_demo(self, name, option, **env):
        return subprocess.run(['bash', str(ROOT / 'demo/run.sh'), option], capture_output=True, text=True,
                              env={**self.state_env(name), **env}, timeout=15)

    def test_keep_refuses_while_a_kept_demo_exists(self):
        self.make_record('a', 'abc000000001')
        result = self.run_demo('a', '--keep')
        self.assertEqual(result.returncode, 1)
        self.assertIn('already running', result.stderr)
        self.assertIn(f'XDG_STATE_HOME={self.scratch / "a"} bash demo/run.sh --stop', result.stderr)
        self.assertNotIn('ps ', self.log.read_text())

    def test_stop_removes_every_owned_project_and_leaves_sibling(self):
        for reverse in (False, True):
            names = ['a', 'b']
            if reverse:
                names.reverse()
            first, project, work = self.make_record(names[0] + str(reverse), f'abc00000000{1 + 2 * reverse}')
            sibling, _, sibling_work = self.make_record(names[1] + str(reverse), f'abc00000000{2 + 2 * reverse}')
            self.log.write_text('')
            result = self.run_demo(first.parent.parent.name, '--stop', TMPDIR=str(self.scratch / 'changed'))
            self.assertEqual(result.returncode, 0, result.stderr)
            projects = set(re.findall(r'label=com\.docker\.compose\.project=(\S+)', self.log.read_text()))
            self.assertEqual(projects, {project + suffix for suffix in
                                       ('', '-home', '-cherry-seed', '-city-walks', '-world-hangouts')})
            self.assertFalse(first.exists())
            self.assertFalse(work.exists())
            self.assertTrue(sibling.is_file())
            self.assertTrue(sibling_work.is_dir())

    def test_stop_without_record_cannot_claim_sibling_or_legacy(self):
        sibling, _, _ = self.make_record('a', 'abc000000001')
        legacy = self.scratch / f'odp-demo-keep-{os.getuid()}.env'
        legacy.touch()
        result = self.run_demo('b', '--stop')
        self.assertEqual(result.returncode, 1)
        self.assertIn('No kept demo', result.stderr)
        self.assertNotIn('ps ', self.log.read_text())
        self.assertTrue(sibling.is_file())
        self.assertTrue(legacy.is_file())

    def test_failed_cleanup_retains_record_and_work_for_retry(self):
        record, project, work = self.make_record('a', 'abc000000001')
        sibling, _, _ = self.make_record('b', 'abc000000002')
        result = self.run_demo('a', '--stop', EXISTING_PROJECT=project)
        self.assertEqual(result.returncode, 1)
        self.assertIn('could not be removed completely', result.stderr)
        self.assertTrue(record.is_file())
        self.assertTrue(work.is_dir())
        self.assertTrue(sibling.is_file())
        self.assertEqual(self.run_demo('a', '--stop').returncode, 0)
        self.assertFalse(record.exists())
        self.assertTrue(sibling.is_file())

    def test_stop_rejects_record_copied_from_another_state(self):
        first, _, _ = self.make_record('a', 'abc000000001')
        second, _, _ = self.make_record('b', 'abc000000002')
        second.write_bytes(first.read_bytes())
        result = self.run_demo('b', '--stop')
        self.assertEqual(result.returncode, 1)
        self.assertIn('Invalid kept demo record', result.stderr)
        self.assertNotIn('ps ', self.log.read_text())

    def test_concurrent_keeps_in_same_state_hold_state_lock(self):
        command = ['bash', str(ROOT / 'demo/run.sh'), '--keep']
        env = {**self.state_env('a'), 'GATE_STARTUP': 'true'}
        with subprocess.Popen(command, env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True) as first:
            try:
                for _ in range(100):
                    if (self.scratch / 'provisioning').exists():
                        break
                    if first.poll() is not None:
                        self.fail(first.communicate()[1])
                    time.sleep(0.05)
                self.assertTrue((self.scratch / 'provisioning').exists())
                record = self.scratch / 'a/odp-demo/run'
                self.assertTrue(record.is_file())
                fd = os.open(record.parent, os.O_RDONLY)
                try:
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                finally:
                    os.close(fd)
                with subprocess.Popen(command, env=env, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, text=True) as second:
                    try:
                        with self.assertRaises(subprocess.TimeoutExpired):
                            second.wait(timeout=0.2)
                    finally:
                        (self.scratch / 'release').touch()
                        _, diagnostic = second.communicate(timeout=10)
                    self.assertEqual(second.returncode, 1)
                    self.assertIn('already running', diagnostic)
            finally:
                (self.scratch / 'release').touch()
                first.communicate(timeout=10)
        self.assertTrue(record.is_file())
        self.assertEqual(self.log.read_text().count(' config --images'), 1)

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
