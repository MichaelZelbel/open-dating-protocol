import fcntl
import os
import re
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
RUN = (ROOT / 'demo/run.sh').read_text(encoding='utf-8')


class DemoKeepTests(unittest.TestCase):
    def test_bind_retry_accepts_only_selected_port_collisions(self):
        matcher = RUN.split('record_bind_conflict() {', 1)[1].split('\n}', 1)[0]
        script = 'record_bind_conflict() {' + matcher + '\n}\n'
        script += 'rejected_ports=(); record_bind_conflict "$@" || exit 1; printf "%s\n" "${rejected_ports[@]}"'
        for diagnostic, expected in (
            ('Bind for 127.0.0.1:9443 failed: port is already allocated', True),
            ('failed to bind host port 127.0.0.1:9443/tcp: address already in use', True),
            ('failed to bind host port 127.0.0.1:9443/tcp: bind: address already in use', True),
            ('RootlessKit PortManager.AddPort(): listen tcp4 127.0.0.1:9443: bind: address already in use', True),
            ('failed to bind host port 127.0.0.1:9444/tcp: address already in use', False),
            ('failed to bind host port 127.0.0.1:9443/tcp: permission denied', False),
            ('failed to bind host port 127.0.0.1:9443/tcp: address already in use\nservice failed', False),
        ):
            with self.subTest(diagnostic=diagnostic):
                result = subprocess.run(
                    ['bash', '-c', script, 'bash', '9443', f'Error response from daemon: fixture: {diagnostic}'],
                    capture_output=True, text=True, timeout=5,
                )
                self.assertEqual((result.returncode, result.stdout), (0, '9443\n') if expected else (1, ''))

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name)
        self.log = self.scratch / 'docker.log'
        endpoint = socket.socket(socket.AF_UNIX)
        endpoint.bind(str(self.scratch / 'engine.sock'))
        endpoint.listen()
        self.addCleanup(endpoint.close)
        docker = self.scratch / 'docker'
        docker.write_text('''#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG"
if [[ "$1 $2" == 'context show' ]]; then printf '%s\n' "${SELECTED_CONTEXT:-default}"; exit 0; fi
if [[ "$1 $2" == 'context inspect' ]]; then
  echo "${FIXTURE_ENDPOINT_OVERRIDE:-$FIXTURE_ENDPOINT}"
  exit 0
fi
if [[ "$1" == info && "$*" == *'{{.ID}}'* && -n "$KILL_AFTER_PIN" ]]; then
  [[ "$DOCKER_CONFIG" == "$FIXTURE_CALLER_CONFIG" && "$DOCKER_HOST" == unix:///proc/*/fd/* ]] || exit 44
  peer="${DOCKER_HOST#unix:///proc/}"
  kill -KILL "${peer%%/*}"
fi
if [[ -n "$CONTEXT_RACE" ]]; then
  endpoint=original
  if [[ "$DOCKER_HOST" != unix:///proc/*/fd/* &&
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
  elif [[ "$1 $2" == 'image inspect' ]]; then
    touch "$TMPDIR/inspected-original"
  elif [[ "$1" == compose && " $* " == *" build app migrate "* ]]; then
    exit 42
  fi
fi
if [[ "$1" == compose && " $* " == *" config --images "* && -n "$CONTEXT_RACE" ]]; then
  echo local-fixture-image
fi
if [[ "$1 $2" == 'ps --all' && "$SWITCH_ENGINE" == after-list ]]; then touch "$TMPDIR/listed"; fi
if [[ "$1" == info && "$*" == *'{{.ID}}'* ]]; then
  if [[ -n "$SWITCH_ENGINE" ]]; then
    if [[ -e "$TMPDIR/engine-checked" && ( "$SWITCH_ENGINE" != after-list || -e "$TMPDIR/listed" ) ]]; then
      [[ "$SWITCH_ENGINE" != unavailable ]] || exit 1
      echo rebound-engine
      exit 0
    fi
    touch "$TMPDIR/engine-checked"
  fi
  printf '%s' "$ENGINE_ID"
  exit "${ENGINE_STATUS:-0}"
fi
if [[ "$*" == "$FAILED_LIST"* && -n "$FAILED_LIST" && "$*" == *"project=$FAILED_PROJECT" ]]; then exit 9; fi
if [[ "$1 $2" == 'volume ls' && -n "$EXISTING_VOLUME" && "$*" == *"project=$EXISTING_VOLUME" ]]; then
  echo owned-volume
fi
if [[ "$1 $2" == 'volume rm' && "$3" == owned-volume ]]; then exit 9; fi
if [[ -n "$LEGACY_PROJECT" ]]; then
  if [[ "$1 $2" == 'ps --all' && "$*" == *"project=$LEGACY_PROJECT-home" && -e "$TMPDIR/legacy-container" ]]; then
    echo legacy-container
  elif [[ "$1 $2" == 'volume ls' && "$*" == *"project=$LEGACY_PROJECT-home" && -e "$TMPDIR/legacy-volume" ]]; then
    echo legacy-volume
  elif [[ "$1 $2" == 'volume inspect' && "${@: -1}" == legacy-volume ]]; then
    cat "$TMPDIR/legacy-volume"
  elif [[ "$1 $2" == 'volume rm' && "$3" == legacy-volume ]]; then
    [[ ! -e "$TMPDIR/block-volume-removal" ]] || exit 9
    rm "$TMPDIR/legacy-volume"
  elif [[ "$1 $2" == 'container inspect' && "${@: -1}" == legacy-container ]]; then
    if [[ -n "$REPLACE_LEGACY_WORK" ]]; then
      mv "$REPLACE_LEGACY_WORK" "$REPLACE_LEGACY_WORK.old"
      mkdir -p "$REPLACE_LEGACY_WORK/keep-home-config"
    fi
    printf '[{"Type":"bind","Source":"%s","Destination":"/config","RW":false}]\n' "$LEGACY_BIND"
  elif [[ "$1" == rm && "${@: -1}" == legacy-container ]]; then
    rm "$TMPDIR/legacy-container"
  fi
fi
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
                    'KILL_AFTER_PIN': '', 'SWITCH_ENGINE': '',
                    'LEGACY_PROJECT': '', 'LEGACY_BIND': '', 'REPLACE_LEGACY_WORK': '',
                    'FIXTURE_ENDPOINT': f'unix://{self.scratch / "engine.sock"}',
                    'FIXTURE_CALLER_CONFIG': str(self.scratch / 'docker-config'),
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

    def make_legacy_record(self, scratch=None, *, locale='C'):
        scratch = scratch or self.scratch
        work = scratch / 'odp-two-homes.aBcDeFgH'
        (work / 'keep-home-config').mkdir(parents=True)
        project = 'odp-two-homes-abc000000099'
        marker = scratch / f'odp-demo-keep-{os.getuid()}.env'
        with marker.open('wb') as stream:
            subprocess.run(
                ['bash', '-c', r'printf "work=%q\nproject=%q\n" "$1" "$2"', 'bash', work, project],
                env={**self.env, 'LC_ALL': locale}, stdout=stream, check=True, timeout=5,
            )
        return marker, project, work

    def test_keep_refuses_to_replace_legacy_marker(self):
        marker, _, work = self.make_legacy_record()
        contents = marker.read_bytes()
        result = self.run_demo('b', '--keep')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('legacy kept demo is already running', result.stderr)
        self.assertNotIn('ps ', self.log.read_text())
        self.assertEqual(marker.read_bytes(), contents)
        self.assertTrue(work.is_dir())

    def test_stop_recovers_only_verified_legacy_projects(self):
        marker, project, work = self.make_legacy_record()
        sibling, sibling_project, sibling_work = self.make_record('a', 'abc000000001')
        (self.scratch / 'legacy-container').touch()
        result = self.run_demo('b', '--stop', LEGACY_PROJECT=project, LEGACY_BIND=str(work / 'keep-home-config'))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('rm --force --volumes legacy-container', self.log.read_text())
        self.assertNotIn(sibling_project, self.log.read_text())
        self.assertFalse(marker.exists())
        self.assertFalse(work.exists())
        self.assertTrue(sibling.is_file())
        self.assertTrue(sibling_work.is_dir())

    def test_legacy_stop_across_locales_requires_matching_ownership(self):
        foreign = self.scratch / 'foreign-home'
        foreign.mkdir()
        for writer, reader in (('C.utf8', 'C'), ('C', 'C.utf8')):
            with self.subTest(writer=writer, reader=reader):
                scratch = self.scratch / f'café demo {writer}'
                marker, project, work = self.make_legacy_record(scratch, locale=writer)
                container = scratch / 'legacy-container'
                container.touch()
                contents = marker.read_bytes()
                self.assertEqual(b'caf\xc3\xa9' in contents, writer == 'C.utf8')
                env = {'LC_ALL': reader, 'TMPDIR': str(scratch), 'LEGACY_PROJECT': project}

                self.log.write_text('')
                result = self.run_demo('b', '--stop', **env, LEGACY_BIND=str(foreign))
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn('Could not verify the legacy kept demo', result.stderr)
                self.assertIn('container inspect', self.log.read_text())
                self.assertNotIn('rm ', self.log.read_text())
                self.assertEqual(marker.read_bytes(), contents)
                self.assertTrue(work.is_dir())
                self.assertTrue(container.is_file())
                self.assertEqual(list((self.scratch / 'b/odp-demo').iterdir()), [])

                result = self.run_demo('b', '--stop', **env, LEGACY_BIND=str(work / 'keep-home-config'))
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertFalse(marker.exists())
                self.assertFalse(work.exists())
                self.assertFalse(container.exists())
                self.assertEqual(list((self.scratch / 'b/odp-demo').iterdir()), [])

    def test_stop_recovers_legacy_demo_with_symlinked_tmpdir(self):
        alias = self.scratch / 'tmp-alias'
        alias.symlink_to(self.scratch, target_is_directory=True)
        foreign = self.scratch / 'foreign-home'
        foreign.mkdir()
        for spelling, accepted in (
            (lambda path: path, True),
            (Path.resolve, True),
            (lambda path: foreign, False),
            (lambda path: foreign / 'missing', False),
        ):
            marker, project, work = self.make_legacy_record(alias)
            container = self.scratch / 'legacy-container'
            container.touch()
            contents = marker.read_bytes()
            source = spelling(work / 'keep-home-config')
            with self.subTest(source=source):
                self.log.write_text('')
                result = self.run_demo('b', '--stop', TMPDIR=str(alias),
                                       LEGACY_PROJECT=project, LEGACY_BIND=str(source))
                self.assertEqual(result.returncode, 0 if accepted else 1, result.stderr)
                if accepted:
                    self.assertFalse(marker.exists())
                    self.assertFalse(work.exists())
                    self.assertFalse(container.exists())
                else:
                    self.assertIn('Could not verify the legacy kept demo', result.stderr)
                    self.assertNotIn('rm ', self.log.read_text())
                    self.assertEqual(marker.read_bytes(), contents)
                    self.assertTrue(work.is_dir())
                    self.assertTrue(container.is_file())
                    marker.unlink()
                    shutil.rmtree(work)
                    container.unlink()

    def test_legacy_stop_preserves_record_if_scratch_is_replaced_during_verification(self):
        marker, project, work = self.make_legacy_record()
        container = self.scratch / 'legacy-container'
        container.touch()
        contents = marker.read_bytes()
        result = self.run_demo('b', '--stop', LEGACY_PROJECT=project,
                               LEGACY_BIND=str(work / 'keep-home-config'), REPLACE_LEGACY_WORK=str(work))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('Could not verify the legacy kept demo', result.stderr)
        self.assertNotIn('rm ', self.log.read_text())
        self.assertEqual(marker.read_bytes(), contents)
        self.assertTrue(work.is_dir())
        self.assertTrue(container.is_file())

    def test_legacy_stop_resumes_after_container_removal(self):
        marker, project, work = self.make_legacy_record()
        container = self.scratch / 'legacy-container'
        volume = self.scratch / 'legacy-volume'
        block = self.scratch / 'block-volume-removal'
        container.touch()
        volume.write_text('original volume')
        block.touch()
        env = {'LEGACY_PROJECT': project, 'LEGACY_BIND': str(work / 'keep-home-config')}

        result = self.run_demo('a', '--stop', **env)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('run --stop again', result.stderr)
        self.assertFalse(container.exists())
        self.assertTrue(volume.exists())
        self.assertTrue(marker.exists())
        self.assertTrue(work.exists())

        journal = self.scratch / 'a/odp-demo/legacy-abc000000099'
        saved_proof = journal.read_bytes()
        block.unlink()
        for engine, metadata in (
            ('other-engine', 'original volume'), ('original-engine', 'replacement volume'),
        ):
            with self.subTest(engine=engine, metadata=metadata):
                self.log.write_text('')
                volume.write_text(metadata)
                result = self.run_demo('a', '--stop', **env, ENGINE_ID=engine)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertNotIn('volume rm', self.log.read_text())
                self.assertTrue(volume.exists())
                self.assertTrue(marker.exists())
                self.assertTrue(work.exists())
                self.assertEqual(journal.read_bytes(), saved_proof)

        volume.write_text('original volume')
        result = self.run_demo('a', '--stop', **env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(volume.exists())
        self.assertFalse(marker.exists())
        self.assertFalse(work.exists())
        self.assertEqual(list((self.scratch / 'a/odp-demo').iterdir()), [])

    def test_legacy_stop_retries_after_read_only_state_root_becomes_writable(self):
        marker, project, work = self.make_legacy_record()
        state = self.scratch / 'readonly-state'
        state.mkdir(mode=0o500)
        self.addCleanup(state.chmod, 0o700)
        if os.access(state, os.W_OK):
            self.skipTest('requires a user that cannot write to a read-only directory')

        container = self.scratch / 'legacy-container'
        volume = self.scratch / 'legacy-volume'
        block = self.scratch / 'block-volume-removal'
        container.touch()
        volume.write_text('original volume')
        block.touch()
        env = {'LEGACY_PROJECT': project, 'LEGACY_BIND': str(work / 'keep-home-config')}
        proof = marker.with_name(f'{marker.name}.{project.rsplit("-", 1)[1]}.proof')

        self.scratch.chmod(0o777)
        result = self.run_demo(state.name, '--stop', **env)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('Could not verify the legacy kept demo', result.stderr)
        self.assertTrue(container.exists())
        self.assertFalse(proof.exists())
        self.scratch.chmod(0o700)

        result = self.run_demo(state.name, '--stop', **env)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('run --stop again', result.stderr)
        self.assertFalse(container.exists())
        self.assertTrue(proof.is_file())
        self.assertTrue(marker.is_file())
        self.assertTrue(work.is_dir())
        self.assertEqual(list(state.iterdir()), [])

        state.chmod(0o700)
        block.unlink()
        result = self.run_demo(state.name, '--stop', **env)
        self.assertEqual(result.returncode, 0, result.stderr)
        for path in (volume, proof, marker, work):
            self.assertFalse(path.exists(), path)

    def test_legacy_stop_resumes_after_scratch_removal(self):
        marker, project, work = self.make_legacy_record()
        (self.scratch / 'legacy-container').touch()
        rm = self.scratch / 'rm'
        rm.write_text(
            '#!/usr/bin/env bash\n'
            'if [[ "${@: -1}" -ef "$BLOCK_UNLINK" ]]; then exit 9; fi\n'
            f'exec {shutil.which("rm")} "$@"\n'
        )
        rm.chmod(0o755)
        env = {'LEGACY_PROJECT': project, 'LEGACY_BIND': str(work / 'keep-home-config')}

        result = self.run_demo('a', '--stop', **env, BLOCK_UNLINK=str(marker))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertTrue(marker.exists())
        self.assertFalse(work.exists())

        result = self.run_demo('a', '--stop', **env, ENGINE_ID='other-engine')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertTrue(marker.exists())
        result = self.run_demo('a', '--stop', **env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(marker.exists())
        self.assertEqual(list((self.scratch / 'a/odp-demo').iterdir()), [])

    def test_stop_preserves_legacy_record_without_engine_or_project_proof(self):
        marker, project, work = self.make_legacy_record()
        (self.scratch / 'legacy-container').touch()
        contents = marker.read_bytes()
        for overrides in (
            {'ENGINE_ID': ''},
            {'LEGACY_PROJECT': ''},
            {'LEGACY_BIND': str(self.scratch / 'foreign-home')},
            {'SWITCH_ENGINE': 'after-list'},
            {'EXISTING_VOLUME': project + '-city-walks'},
        ):
            with self.subTest(overrides=overrides):
                self.log.write_text('')
                env = {'LEGACY_PROJECT': project, 'LEGACY_BIND': str(work / 'keep-home-config'), **overrides}
                result = self.run_demo('b', '--stop', **env)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn('Could not verify the legacy kept demo', result.stderr)
                self.assertNotIn('rm ', self.log.read_text())
                self.assertEqual(marker.read_bytes(), contents)
                self.assertTrue(work.is_dir())

    def test_stop_without_record_cannot_claim_sibling_or_execute_legacy_marker(self):
        sibling, _, _ = self.make_record('a', 'abc000000001')
        legacy = self.scratch / f'odp-demo-keep-{os.getuid()}.env'
        legacy.write_text('work=$(touch "$TMPDIR/executed")\nproject=odp-two-homes-abc000000001\n')
        result = self.run_demo('b', '--stop')
        self.assertEqual(result.returncode, 1)
        self.assertIn('Could not verify the legacy kept demo', result.stderr)
        self.assertNotIn('ps ', self.log.read_text())
        self.assertFalse((self.scratch / 'executed').exists())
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

    def test_stop_retains_recovery_if_daemon_changes_during_cleanup(self):
        for index, (context, switch) in enumerate(
                (('default', 'different'), ('named', 'different'), ('named', 'unavailable'))):
            with self.subTest(context=context, switch=switch):
                (self.scratch / 'engine-checked').unlink(missing_ok=True)
                record, project, work = self.make_record(str(index), f'abc00000000{index}')
                result = self.run_demo(str(index), '--stop', SELECTED_CONTEXT=context, SWITCH_ENGINE=switch,
                                       DOCKER_HOST='unix:///fixture.sock' if context == 'default' else '')
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn('same Docker daemon', result.stderr)
                self.assertIn(f'volume ls --quiet --filter label=com.docker.compose.project={project}-world-hangouts',
                              self.log.read_text())
                self.assertTrue(record.is_file())
                self.assertTrue(work.is_dir())
                self.assertEqual(self.run_demo(str(index), '--stop', SELECTED_CONTEXT=context).returncode, 0)

    def test_keep_provisions_through_pinned_context_after_source_rebinds(self):
        for explicit in ('', 'named'):
            with self.subTest(explicit=explicit):
                (self.scratch / 'rebound').unlink(missing_ok=True)
                (self.scratch / 'inspected-original').unlink(missing_ok=True)
                self.log.write_text('')
                result = self.run_demo('a', '--keep', CONTEXT_RACE='yes', SELECTED_CONTEXT='named',
                                       DOCKER_CONTEXT=explicit)
                self.assertEqual(result.returncode, 42, result.stderr)
                self.assertTrue((self.scratch / 'inspected-original').is_file())
                self.assertFalse((self.scratch / 'queried-wrong').exists())
                self.assertEqual(self.log.read_text().count('ps --all --quiet'), 10)
                self.assertFalse((self.scratch / 'a/odp-demo/run').exists())

    def test_failed_keep_retains_recovery_when_the_daemon_identity_changes(self):
        for index, (selected, explicit) in enumerate([('default', ''), ('named', ''), ('named', 'named')]):
            with self.subTest(selected=selected, explicit=explicit):
                for marker in ('engine-checked', 'listed', 'rebound', 'queried-wrong'):
                    (self.scratch / marker).unlink(missing_ok=True)
                state = f'failed-keep-{index}'
                result = self.run_demo(state, '--keep', CONTEXT_RACE='yes', SWITCH_ENGINE='after-list',
                                       SELECTED_CONTEXT=selected, DOCKER_CONTEXT=explicit)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn('same Docker daemon', result.stderr)
                self.assertTrue((self.scratch / 'listed').exists())
                self.assertFalse((self.scratch / 'queried-wrong').exists())
                self.assertTrue((self.scratch / state / 'odp-demo/run').is_file())
                self.assertEqual(len(list(self.scratch.glob('odp-two-homes.*'))), 1)
                retry = self.run_demo(state, '--stop', SELECTED_CONTEXT=selected, DOCKER_CONTEXT=explicit)
                self.assertEqual(retry.returncode, 0, retry.stderr)
                self.assertFalse(list(self.scratch.glob('odp-two-homes.*')))

    def test_keep_and_stop_preserve_unowned_snapshot_path(self):
        token = 0
        for context in ('default', 'named'):
            for kind in ('file', 'symlink', 'directory', 'marker-collision', 'read-only'):
                for option in ('--keep', '--stop'):
                    with self.subTest(context=context, kind=kind, option=option):
                        name = f'{context}-{kind}-{option}'
                        if option == '--stop':
                            token += 1
                            self.make_record(name, f'{token:012x}')
                        path = self.scratch / name / 'odp-demo/docker-connection'
                        path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                        target = path
                        if kind in ('directory', 'marker-collision', 'read-only'):
                            path.mkdir(mode=0o700)
                            target = path / 'config.json'
                            if kind != 'directory':
                                (path / 'owned').touch()
                                (path / 'config').mkdir()
                                target = path / 'config/config.json'
                            if kind == 'read-only':
                                path.chmod(0o500)
                                self.addCleanup(path.chmod, 0o700)
                        elif kind == 'symlink':
                            target = path.parent / 'original'
                            path.symlink_to(target)
                        target.write_text('caller data')
                        engine = '' if option == '--keep' else 'original-engine'
                        result = self.run_demo(name, option, SELECTED_CONTEXT=context,
                                               DOCKER_CONFIG=str(path), ENGINE_ID=engine)
                        self.assertEqual(result.returncode, int(option == '--keep'),
                                         result.stderr)
                        self.assertEqual(target.read_text(), 'caller data')
                        self.assertEqual(path.is_symlink(), kind == 'symlink')

    def test_interruption_after_pin_leaves_no_docker_configuration_copy(self):
        caller_config = Path(self.env['DOCKER_CONFIG'])
        caller_config.mkdir()
        (caller_config / 'config.json').write_text('{"fixture":true}')
        for explicit in ('', 'named'):
            with self.subTest(explicit=explicit):
                state = self.scratch / 'a/odp-demo'
                result = self.run_demo('a', '--keep', SELECTED_CONTEXT='named', DOCKER_CONTEXT=explicit,
                                       KILL_AFTER_PIN='yes')
                self.assertEqual(result.returncode, -9, result.stderr)
                self.assertEqual(list(state.iterdir()), [])
                unrelated = state / 'unrelated'
                unrelated.touch()
                result = self.run_demo('a', '--stop')
                self.assertIn('No kept demo', result.stderr)
                self.assertEqual(list(state.iterdir()), [unrelated])
                self.assertTrue(unrelated.is_file())
                self.assertEqual((caller_config / 'config.json').read_text(), '{"fixture":true}')
                unrelated.unlink()

    def test_allocator_excludes_compose_dotenv_claims(self):
        if not shutil.which('docker') or subprocess.run(
                ['docker', 'compose', 'version'], capture_output=True, timeout=15).returncode:
            self.skipTest('Docker Compose CLI required for dotenv rendering')
        settings = self.scratch / 'caller/cherry-seed/standalone/instance.env'
        settings.parent.mkdir(parents=True)
        tls = self.scratch / 'tls'
        tls.mkdir()
        for filename in ('ca.pem', 'cert.pem', 'key.pem'):
            (tls / filename).touch()
        functions = RUN[RUN.index('free_port()'):RUN.index('kept_home_logs()')]
        command = '''
root="$1/demo" seed="$1/deploy/cherry-seed" user_state="$2/caller"
tls="$2/tls" home_config="$2/partners"
export XDG_STATE_HOME="$2/generated"
declare -A app_ports api_ports
rejected_ports=()
instances=("Cherry Seed:cherry-seed:cherry-seed")
slug_of() { echo cherry-seed; }
instance_field() { echo cherry-seed; }
''' + functions + '''
free_port() {
  local port="$1" claim
  shift
  for claim in "$@"; do
    [[ "$port" != "$claim" ]] || (( port += 1 ))
  done
  echo "$port"
}
configure_kept || exit
printf '%s\\n' "$home_port" "${app_ports[cherry-seed]}" "${api_ports[cherry-seed]}"
'''
        env = {**os.environ, 'CS_APP_PORT': '3900', 'CS_API_PORT': '55900', 'CS_HOME_PORT': '9900'}
        for look in ('CS_LOOK=meadow # comment', 'CS_LOOK="meadow"', 'CS_LOOK=meadow',
                     'export CS_LOOK=meadow', 'CS_LOOK: meadow', '  CS_LOOK = meadow  '):
            with self.subTest(look=look):
                settings.write_bytes(f"POSTGRES_PASSWORD=local-test\r\nJWT_SECRET=local-test\r\nCS_WITH_HOME=true\r\n{look}\r\nCS_APP_PORT='3000'\r\nCS_API_PORT=54321\r\nCS_HOME_PORT=9443\r\n".encode())
                result = subprocess.run(['bash', '-c', command, 'bash', ROOT, self.scratch],
                                        capture_output=True, text=True, env=env, timeout=15)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout.splitlines(), ['9444', '3001', '54322'])
                shutil.rmtree(self.scratch / 'generated')
                shutil.rmtree(self.scratch / 'partners')
        base = 'POSTGRES_PASSWORD=local-test\nJWT_SECRET=local-test\nCS_APP_PORT=3000\nCS_API_PORT=54321\n'
        for home, port, expected in (
                ('false', '', '9443'), ('false', 'CS_HOME_PORT=\n', '9443'),
                ('false', 'CS_HOME_PORT=9443\n', '9443'),
                ('true', '', '9444'), ('true', 'CS_HOME_PORT=\n', '9444')):
            with self.subTest(home=home, port=port):
                settings.write_text(f'{base}CS_WITH_HOME={home}\n{port}')
                result = subprocess.run(['bash', '-c', command, 'bash', ROOT, self.scratch],
                                        capture_output=True, text=True, env=env, timeout=15)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout.splitlines(), [expected, '3001', '54322'])
                shutil.rmtree(self.scratch / 'generated')
                shutil.rmtree(self.scratch / 'partners')
        for invalid in ('CS_APP_PORT=\n', 'CS_API_PORT=\n',
                        'CS_WITH_HOME=true\nCS_HOME_PORT=bogus\n', "SYNTHETIC='unclosed-secret"):
            with self.subTest(invalid=invalid):
                settings.write_text(base + invalid)
                result = subprocess.run(['bash', '-c', command, 'bash', ROOT, self.scratch],
                                        capture_output=True, text=True, env=env, timeout=15)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('standalone Cherry Seed', result.stderr)
                self.assertNotIn('unclosed-secret', result.stderr)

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

    def test_pinned_socket_survives_transient_path_replacement(self):
        alias = self.scratch / 'current.sock'
        original = self.scratch / 'engine.sock'
        wrong = self.scratch / 'wrong.sock'
        alias.symlink_to(original)
        with socket.socket(socket.AF_UNIX) as other:
            other.bind(str(wrong))
            other.listen()
            # Probe the actual pinned path while the original name points away.
            # An endpoint resolved for each request would reach the other socket.
            result = subprocess.run(
                ['python3', ROOT / 'demo/pin-docker.py', '-c', 'python3 - "$@"', 'probe',
                 alias, wrong, original],
                input="""import os, socket, sys
from pathlib import Path
alias, wrong, original = map(Path, sys.argv[1:])
for target in (wrong, original):
    alias.unlink()
    alias.symlink_to(target)
    with socket.socket(socket.AF_UNIX) as client:
        client.connect(os.environ['DOCKER_HOST'].removeprefix('unix://'))
""",
                env={**self.env, 'FIXTURE_ENDPOINT_OVERRIDE': f'unix://{alias}'},
                text=True, capture_output=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            other.setblocking(False)
            with self.assertRaises(BlockingIOError):
                other.accept()

    def test_stop_retains_record_when_socket_cannot_be_pinned(self):
        record, _, work = self.make_record('a', 'abc000000001')
        result = self.run_demo('a', '--stop', SELECTED_CONTEXT='named', FIXTURE_ENDPOINT_OVERRIDE='tcp://localhost:2375')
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
