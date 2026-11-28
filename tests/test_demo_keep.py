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
if [[ "$1 $2" == 'context show' ]]; then printf '%s\n' "${SELECTED_CONTEXT:-default}"; exit 0; fi
if [[ "$1 $2" == 'context export' ]]; then printf 'endpoint-and-tls'; exit 0; fi
if [[ "$1 $2" == 'context import' ]]; then
  cat > "$DOCKER_CONFIG/snapshot"
  exit "${IMPORT_STATUS:-0}"
fi
if [[ -n "$CONTEXT_RACE" && "$1" != compose ]]; then
  endpoint=original
  if [[ "$DOCKER_CONTEXT" != default &&
    "$(cat "${DOCKER_CONFIG:-/nonexistent}/snapshot" 2>/dev/null)" != endpoint-and-tls &&
    -e "$TMPDIR/rebound" ]]; then endpoint=wrong; fi
  if [[ "$1" == info ]]; then
    touch "$TMPDIR/rebound"
  elif [[ "$endpoint" == wrong ]]; then
    touch "$TMPDIR/queried-wrong"
    exit 0
  elif [[ "$1 $2" == 'ps --all' && -e "$TMPDIR/owned" && "$*" == *"project=$EXISTING_PROJECT" ]]; then
    echo owned
  elif [[ "$1" == rm && "${@: -1}" == owned ]]; then
    rm "$TMPDIR/owned"
  fi
fi
if [[ "$1" == info && "$*" == *'{{.ID}}'* ]]; then
  printf '%s' "$ENGINE_ID"
  exit "${ENGINE_STATUS:-0}"
fi
if [[ "$*" == "$FAILED_LIST"* && -n "$FAILED_LIST" && "$*" == *"project=$FAILED_PROJECT" ]]; then exit 9; fi
if [[ "$1 $2" == 'volume ls' && -n "$EXISTING_VOLUME" && "$*" == *"project=$EXISTING_VOLUME" ]]; then
  echo owned-volume
fi
if [[ "$1 $2" == 'volume rm' && "$3" == owned-volume ]]; then exit 9; fi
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
if [[ -z "$CONTEXT_RACE" && "$1" == ps && -n "$EXISTING_PROJECT" && "$*" == *"project=$EXISTING_PROJECT" ]]; then echo abc123; fi
exit 0
''', encoding='utf-8')
        docker.chmod(0o755)
        self.env = {**os.environ, 'PATH': f'{self.scratch}:{os.environ["PATH"]}', 'TMPDIR': str(self.scratch),
                    'DOCKER_LOG': str(self.log), 'EXISTING_PROJECT': '', 'GATE_STARTUP': 'false', 'ENGINE_ID': 'original-engine', 'FAILED_LIST': '',
                    'EXISTING_VOLUME': '', 'XDG_CACHE_HOME': str(self.scratch / 'cache'),
                    'CONTEXT_RACE': '', 'DOCKER_HOST': '', 'DOCKER_CONTEXT': '',
                    'DOCKER_CONFIG': str(self.scratch / 'docker-config')}

    def state_env(self, name):
        return {**self.env, 'XDG_STATE_HOME': str(self.scratch / name)}

    def make_record(self, name, token):
        state = self.scratch / name
        work = self.scratch / f'odp-two-homes.{token}'
        work.mkdir()
        record = state / 'odp-demo/run'
        record.parent.mkdir(parents=True, mode=0o700)
        project = f'odp-two-homes-{token}'
        subprocess.run(['bash', '-c', 'source "$1"; shift; write_keep_record "$@"',
                        'bash', ROOT / 'demo/keep-record.sh', record, state, project, work, 'original-engine'],
                       check=True, timeout=15)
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

    def test_stop_distinguishes_trailing_newline_state_root(self):
        record, _, work = self.make_record('a', 'abc000000001')
        result = self.run_demo('a\n', '--stop')
        self.assertIn('No kept demo', result.stderr)
        self.assertTrue(record.is_file())
        self.assertTrue(work.is_dir())
        self.assertNotIn('ps ', self.log.read_text())

    def test_stop_refuses_wrong_or_unavailable_daemon_and_can_retry(self):
        record, _, work = self.make_record('a', 'abc000000001')
        for identity, status in [('other-engine', '0'), ('', '0'), ('original-engine', '1')]:
            with self.subTest(identity=identity, status=status):
                result = self.run_demo('a', '--stop', ENGINE_ID=identity, ENGINE_STATUS=status)
                self.assertEqual(result.returncode, 1)
                self.assertIn('same Docker daemon', result.stderr)
                self.assertTrue(record.is_file())
                self.assertTrue(work.is_dir())
        self.assertNotIn('ps ', self.log.read_text())
        self.assertEqual(self.run_demo('a', '--stop').returncode, 0)

    def test_keep_refuses_unidentified_daemon_before_acquisition(self):
        result = self.run_demo('a', '--keep', ENGINE_ID='', SELECTED_CONTEXT='named')
        self.assertEqual(result.returncode, 1)
        self.assertIn('Could not identify', result.stderr)
        self.assertFalse(list(self.scratch.glob('odp-two-homes.*')))
        self.assertFalse(list((self.scratch / 'a/odp-demo').glob('run*')))
        self.assertFalse((self.scratch / 'a/odp-demo/docker-connection').exists())

    def test_stop_uses_the_validated_connection_after_context_changes(self):
        for index, (selected, explicit) in enumerate([('default', ''), ('named', ''), ('named', 'named')]):
            with self.subTest(selected=selected, explicit=explicit):
                name = f'state-{index}'
                record, project, work = self.make_record(name, f'abc00000000{index}')
                (self.scratch / 'rebound').unlink(missing_ok=True)
                (self.scratch / 'owned').touch()
                result = self.run_demo(name, '--stop', CONTEXT_RACE='yes', SELECTED_CONTEXT=selected,
                                       DOCKER_CONTEXT=explicit, EXISTING_PROJECT=project)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertFalse((self.scratch / 'queried-wrong').exists())
                self.assertFalse((self.scratch / 'owned').exists())
                self.assertFalse(record.exists())
                self.assertFalse(work.exists())
                self.assertFalse((record.parent / 'docker-connection').exists())

    def test_stop_retains_record_when_context_snapshot_fails(self):
        record, _, work = self.make_record('a', 'abc000000001')
        result = self.run_demo('a', '--stop', SELECTED_CONTEXT='named', IMPORT_STATUS='1')
        self.assertEqual(result.returncode, 1)
        self.assertIn('Could not pin', result.stderr)
        self.assertTrue(record.is_file())
        self.assertTrue(work.is_dir())
        self.assertFalse((record.parent / 'docker-connection').exists())
        self.assertNotIn('ps ', self.log.read_text())

    def test_stop_accepts_setgid_private_state_directory(self):
        state = self.scratch / 'a'
        state.mkdir()
        state.chmod(0o2700)
        result = self.run_demo('a', '--stop')
        self.assertIn('No kept demo', result.stderr)
        self.assertEqual((state / 'odp-demo').stat().st_mode & 0o7777, 0o2700)

    def test_stop_rejects_trailing_record_data(self):
        record, _, work = self.make_record('a', 'abc000000001')
        valid = record.read_bytes()
        for trailing in (b'junk', b'\0'):
            with self.subTest(trailing=trailing):
                record.write_bytes(valid + trailing)
                result = self.run_demo('a', '--stop')
                self.assertIn('Invalid kept demo record', result.stderr)
                self.assertTrue(work.is_dir())
        self.assertNotIn('ps ', self.log.read_text())

    def test_term_at_record_rename_cleans_acquired_paths(self):
        shim = self.scratch / 'mv'
        for published in ('false', 'true'):
            with self.subTest(published=published):
                shim.write_text('#!/usr/bin/env bash\n'
                                'if [[ "$PUBLISH" == true ]]; then /bin/mv "$@"; fi\n'
                                'kill -TERM "$PPID"\n'
                                '[[ "$PUBLISH" == true ]]\n')
                shim.chmod(0o755)
                result = self.run_demo('a', '--keep', PUBLISH=published)
                self.assertEqual(result.returncode, 143 if published == 'true' else 1, result.stderr)
                self.assertFalse(list(self.scratch.glob('odp-two-homes.*')))
                self.assertFalse(list((self.scratch / 'a/odp-demo').glob('run*')))
                self.assertIn('No kept demo', self.run_demo('a', '--stop').stderr)

    def test_listing_failure_still_checks_each_kind_in_each_project(self):
        record, project, work = self.make_record('a', 'abc000000001')
        for kind in ('ps --all', 'network ls', 'volume ls'):
            with self.subTest(kind=kind):
                self.log.write_text('')
                result = self.run_demo('a', '--stop', FAILED_LIST=kind, FAILED_PROJECT=f'{project}-home')
                self.assertEqual(result.returncode, 1)
                self.assertTrue(record.is_file())
                self.assertTrue(work.is_dir())
                for suffix in ('', '-home', '-cherry-seed', '-city-walks', '-world-hangouts'):
                    for listing in ('ps --all', 'network ls', 'volume ls'):
                        entry = f'{listing} --quiet --filter label=com.docker.compose.project={project}{suffix}'
                        self.assertEqual(self.log.read_text().splitlines().count(entry), 2, entry)
        self.assertEqual(self.run_demo('a', '--stop').returncode, 0)

    def test_surviving_volume_retains_recovery_paths(self):
        record, project, work = self.make_record('a', 'abc000000001')
        result = self.run_demo('a', '--stop', EXISTING_VOLUME=f'{project}-world-hangouts')
        self.assertEqual(result.returncode, 1)
        self.assertIn('left behind (volume ls)', result.stderr)
        self.assertIn('volume rm owned-volume', self.log.read_text())
        self.assertTrue(record.is_file())
        self.assertTrue(work.is_dir())
        self.assertEqual(self.run_demo('a', '--stop').returncode, 0)
        self.assertFalse(record.exists())
        self.assertFalse(work.exists())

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

    def test_real_writer_round_trips_through_stop_with_newline_tmpdir(self):
        temp = self.scratch / 'temporary\n'
        temp.mkdir()
        (temp / 'release').touch()
        result = self.run_demo('a\n', '--keep', TMPDIR=str(temp), GATE_STARTUP='true')
        self.assertNotEqual(result.returncode, 0)
        record = self.scratch / 'a\n/odp-demo/run'
        self.assertTrue(record.is_file(), result.stderr)
        work, = temp.glob('odp-two-homes.*')
        result = self.run_demo('a\n', '--stop')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(record.exists())
        self.assertFalse(work.exists())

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
