import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import demo_keep_docker as driver


def startup_instance_commands(work, project):
    # Exercise the launcher wave without running the gateway setup or scenario.
    launcher = (driver.ROOT / 'demo/run.sh').read_text()
    roster = re.search(r'^instances=.+$', launcher, re.MULTILINE).group()
    functions = [
        re.search(rf'^{name}\(\) .*?(?:\n[}})]|; }})$', launcher, re.MULTILINE | re.DOTALL).group()
        for name in ('instance_field', 'slug_of', 'instance_project', 'instance_compose', 'on_instances')
    ]
    startup = launcher.split('if ! wait "$scenario"; then', 1)[0]
    ready_check = 'if [[ -e "$ODP_DEMO_HANDSHAKE_DIR/homes-ready" ]]; then'
    wave = ready_check + startup.rsplit(ready_check, 1)[1]
    script = '\n'.join([
        'set -Eeuo pipefail',
        'work=$1 project=$2 ODP_DEMO_HANDSHAKE_DIR=$1 ODP_DEMO_STATE_DIR=$1 seed=$1',
        'instance_files=() instance_pids=()',
        'node() { :; }',
        # on_instances captures stderr per instance, so concurrent calls cannot mix argv.
        r"""docker() { printf '%s\0' "$@" >&2; }""",
        'touch "$work/homes-ready"',
        roster, *functions, wave,
    ])
    subprocess.run(['bash', '-c', script, 'bash', work, project],
                   check=True, capture_output=True, timeout=15)
    return [log.read_bytes().decode().split('\0')[:-1] for log in sorted(work.glob('*.stderr'))]


class DemoKeepDockerTests(unittest.TestCase):
    def test_cancellation_finishes_cleanup_before_launching_next_case(self):
        completed = []
        active = []
        expected = ['cancel', 'write-fails', 'before-ready']
        project = 'odp-two-homes-abc000000001'
        pending_poll = None

        class WrapperWaiting(Exception):
            pass

        with tempfile.TemporaryDirectory() as tmp:
            scratch = Path(tmp) / 'scratch'
            scratch.mkdir()
            destination = Path(tmp) / 'logs'
            wave = Path(tmp) / 'wave'
            wave.mkdir()
            commands = startup_instance_commands(wave, project)
            self.assertCountEqual([args[args.index('--project-name') + 1] for args in commands],
                                  [f'{project}-{slug}' for slug in driver.SLUGS])

            def publish_instance_waiting(env, args):
                gate_env = {key: env[key] for key in ('DEMO_TEST_WAVES', 'DEMO_TEST_FAILURE',
                                                     'DEMO_TEST_GATE', 'DEMO_TEST_RUN')}
                with (patch.object(sys, 'argv', ['docker', *args]),
                      patch.dict(os.environ, gate_env, clear=True),
                      patch.object(driver.time, 'sleep', side_effect=WrapperWaiting),
                      patch.object(driver.os, 'execv', side_effect=AssertionError('unexpected Docker handoff'))):
                    with self.assertRaises(WrapperWaiting):
                        driver.intercept_docker()

            def poll(_delay):
                nonlocal pending_poll
                self.assertIsNotNone(pending_poll, f'unexpected gate wait in {active}')
                emit = pending_poll
                pending_poll = None
                emit()

            def launch(_command, *, env, stdout, **_kwargs):
                nonlocal pending_poll
                name = env['DEMO_TEST_RUN']
                self.assertFalse(active, f'launched {name} before teardown of {active}')
                active.append(name)
                gate = Path(env['DEMO_TEST_GATE'])
                state = Path(env['XDG_STATE_HOME'])
                (state / 'odp-demo').mkdir(parents=True)
                (state / 'odp-demo/run').touch()
                handshake = state / 'work/handshake'
                handshake.mkdir(parents=True)
                parked = 0

                def park_next_instance():
                    nonlocal parked, pending_poll
                    publish_instance_waiting(env, commands[parked])
                    parked += 1
                    if parked < len(commands):
                        pending_poll = park_next_instance

                if name == 'before-ready':
                    (gate / 'before-ready.waiting').touch()
                else:
                    (handshake / 'homes-ready').touch()
                    park_next_instance()
                release = gate / f'{name}.release'
                log = Path(stdout.name)
                diagnostic = ('The launcher stopped before the instances were ready' if name == 'cancel'
                              else 'Could not write the scenario cancellation marker.')

                def emit_fallback():
                    self.assertFalse(release.exists(), 'scenario released before the fallback diagnostic')
                    log.write_text(diagnostic)

                def send_signal(sig):
                    nonlocal pending_poll
                    self.assertEqual(sig, signal.SIGTERM)
                    self.assertFalse(release.exists())
                    self.assertEqual((handshake / 'instances-aborted').is_dir(), name != 'cancel')
                    if name == 'before-ready':
                        pending_poll = emit_fallback
                    else:
                        self.assertEqual(parked, len(commands), 'SIGTERM before the last wrapper parked')
                        log.write_text(diagnostic)

                def wait(*, timeout):
                    self.assertTrue(release.is_file())
                    (state / 'odp-demo/run').unlink()
                    driver.shutil.rmtree(state / 'work')
                    return 143

                return unittest.mock.Mock(poll=unittest.mock.Mock(return_value=None),
                                          send_signal=unittest.mock.Mock(side_effect=send_signal),
                                          wait=unittest.mock.Mock(side_effect=wait))

            def docker(*args):
                if args[-1].startswith('label=odp.demo.test.injector='):
                    name, = active
                    self.assertEqual(args[-1], f'label=odp.demo.test.injector={scratch.name}-{name}')
                    return f'{name}-injector'
                if args[:2] == ('rm', '--force'):
                    name, = active
                    self.assertEqual(args[-1], f'{name}-injector')
                    completed.append(active.pop())
                return ''

            with (patch.object(sys, 'argv', ['driver', '--cancellation', '--logs', str(destination)]),
                  patch.object(driver.tempfile, 'mkdtemp', return_value=scratch),
                  patch.object(driver.subprocess, 'Popen', side_effect=launch),
                  patch.object(driver, 'record', side_effect=lambda state: (project, state / 'work')),
                  patch.object(driver, 'cleanup_launcher'),
                  patch.object(driver, 'docker', side_effect=docker),
                  patch.object(Path, 'glob', side_effect=AssertionError('unexpected log scan')),
                  patch.object(driver.time, 'sleep', side_effect=poll),
                  patch('builtins.print')):
                driver.main()
            self.assertFalse(scratch.exists())
            self.assertFalse(active)
            self.assertEqual(completed, expected)
            self.assertEqual({log.name for log in destination.iterdir()}, {f'{name}.log' for name in expected})

    def test_cancellation_exports_opened_log_on_partial_launch(self):
        for copy_fails in (False, True):
            with self.subTest(copy_fails=copy_fails), tempfile.TemporaryDirectory() as tmp:
                scratch = Path(tmp) / 'scratch'
                scratch.mkdir()
                destination = Path(tmp) / 'logs'
                export = destination / 'cancel.log'
                opened_logs = []
                if copy_fails:
                    export.mkdir(parents=True)

                def fail_launch(_command, *, stdout, **_kwargs):
                    opened_logs.append(Path(stdout.name))
                    raise RuntimeError('launch failed')

                with (patch.object(sys, 'argv', ['driver', '--cancellation', '--logs', str(destination)]),
                      patch.object(driver.tempfile, 'mkdtemp', return_value=scratch),
                      patch.object(driver.subprocess, 'Popen', side_effect=fail_launch),
                      patch.object(driver, 'docker', return_value=''),
                      patch.object(Path, 'glob', side_effect=AssertionError('unexpected log scan')),
                      patch('builtins.print') as output):
                    error = IsADirectoryError if copy_fails else RuntimeError
                    with self.assertRaises(error):
                        driver.main()
                log, = opened_logs
                self.assertTrue(log.is_file())
                if not copy_fails:
                    self.assertEqual(export.read_bytes(), log.read_bytes())
                self.assertTrue(any(str(scratch) in call.args[0] for call in output.call_args_list))

    def test_pre_create_wrapper_reads_release_for_run_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            gate = Path(tmp)
            args = ['docker', 'compose', 'run', 'scenario']
            env = {'DEMO_TEST_WAVES': '', 'DEMO_TEST_FAILURE': 'cancel-before-ready',
                   'DEMO_TEST_GATE': str(gate), 'DEMO_TEST_RUN': 'renamed-case',
                   'DEMO_REAL_DOCKER': '/test/real-docker'}

            def release(_delay):
                self.assertTrue((gate / 'before-ready.waiting').is_file())
                (gate / 'renamed-case.release').touch(exist_ok=False)

            with (patch.object(sys, 'argv', args),
                  patch.dict(os.environ, env),
                  patch.object(driver.time, 'sleep', side_effect=release),
                  patch.object(driver.os, 'execv') as execute):
                driver.intercept_docker()
            execute.assert_called_once_with('/test/real-docker', args)

    def test_failed_sentinel_setup_cleans_every_acquired_resource(self):
        for failed in ('volume', 'run'):
            with self.subTest(failed=failed):
                removed = []

                def docker(*args):
                    if args[0] == failed and (failed == 'run' or args[1] == 'create'):
                        raise RuntimeError('sentinel setup failed')
                    if args[:2] == ('network', 'ls'):
                        return 'sentinel-net'
                    if args[:2] == ('volume', 'ls') and failed == 'run':
                        return 'sentinel-volume'
                    if 'rm' in args:
                        removed.append(args[-1])
                    return ''

                with patch.object(driver, 'docker', side_effect=docker):
                    with self.assertRaisesRegex(RuntimeError, 'sentinel setup failed'):
                        driver.run_overlap(Path('/tmp/odp-test'), False)
                self.assertEqual(removed, ['sentinel-net'] if failed == 'volume'
                                 else ['sentinel-net', 'sentinel-volume'])

    def test_cleanup_failures_do_not_skip_sibling_or_later_injector(self):
        scratch = Path('/tmp/odp-test')
        runs = [('first', {}, None), ('second', {}, None)]

        def docker(*args):
            if args[0] == 'ps':
                return 'first-injector\nsecond-injector'
            if args[-1] == 'first-injector':
                raise RuntimeError('injector removal failed')
            return ''

        with patch.object(driver, 'cleanup_launcher', side_effect=[RuntimeError('stop failed'), None]) as stop:
            with patch.object(driver, 'docker', side_effect=docker) as command:
                with self.assertRaises(ExceptionGroup) as failure:
                    with driver.cleanup_actions() as attempt:
                        driver.cleanup_runs(attempt, scratch, runs)
        self.assertEqual([str(error) for error in failure.exception.exceptions],
                         ['stop failed', 'injector removal failed'])
        stop.assert_called_with('second', {})
        command.assert_called_with('rm', '--force', 'second-injector')

    def test_swapped_labels_fail_before_http(self):
        expected = {'Cherry Seed': 'http://localhost:3000', 'City Walks': 'http://localhost:3001'}
        log = '"Cherry Seed": http://localhost:3001\n"City Walks": http://localhost:3000'
        with patch.object(driver, 'build_opener') as opener:
            with self.assertRaises(AssertionError):
                driver.check_urls(log, expected)
        opener.assert_not_called()

    def test_default_fallback_removes_all_apps_before_the_lab_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            scratch = Path(tmp)
            project = 'odp-two-homes-abc000000001'
            (scratch / 'project').write_text(project)
            log = scratch / 'default.log'
            log.write_text('launcher was killed')
            attached = {f'{project}-{slug}' for slug in driver.SLUGS}
            remaining_networks = {'lab-network'}

            def start(_scratch, _plans, _overlap, runs, *, default):
                proc = unittest.mock.Mock()
                proc.wait.return_value = -signal.SIGKILL
                runs.append((proc, {}, log))

            def docker(*args):
                if '--filter' in args:
                    name = args[-1].split('=')[-1]
                    if args[0] == 'ps' and name in attached:
                        return name
                    if args[:2] == ('network', 'ls') and name == project:
                        return '\n'.join(remaining_networks)
                elif args[0] == 'rm':
                    attached.remove(args[-1])
                elif args[:2] == ('network', 'rm'):
                    if attached:
                        raise RuntimeError('apps still attached')
                    remaining_networks.remove(args[-1])
                return ''

            with (patch.object(driver, 'start_runs', side_effect=start),
                  patch.object(driver, 'cleanup_launcher'),
                  patch.object(driver, 'docker', side_effect=docker)):
                with self.assertRaisesRegex(AssertionError, 'launcher was killed'):
                    driver.run_default(scratch)
            self.assertFalse(attached or remaining_networks)

    def test_readiness_requires_postgres_no_response_before_tcp(self):
        for status in (0, 2, 125):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as tmp:
                config = {'services': {
                    'pg': {'healthcheck': {'test': ['CMD', 'pg_isready', '-U', 'plc', '-d', 'plc']},
                           'environment': {}, 'image': 'postgres'},
                    'pg-tcp-ready': {'depends_on': {'pg': {'condition': 'service_healthy'}},
                                     'entrypoint': ['sh', '-ec', 'exec "$@"', 'gate'],
                                     'command': ['pg_isready', '-h', 'pg', '-p', '5432']},
                    'plc': {'depends_on': {'pg-tcp-ready': {'condition': 'service_completed_successfully'}}},
                }}
                checks = [subprocess.CompletedProcess([], code, 'probe output', 'exec diagnostic')
                          for code in (0, status, 0)]
                with (patch.object(driver.subprocess, 'check_output', return_value=json.dumps(config)),
                      patch.object(driver.subprocess, 'run', side_effect=checks),
                      patch.object(driver, 'docker', return_value='') as docker,
                      patch('builtins.print')):
                    if status == 2:
                        driver.check_tcp_readiness(Path(tmp))
                        self.assertTrue(any('touch' in call.args for call in docker.call_args_list))
                    else:
                        with self.assertRaisesRegex(AssertionError, f'got {status}:.*exec diagnostic'):
                            driver.check_tcp_readiness(Path(tmp))
                        self.assertFalse(any('touch' in call.args for call in docker.call_args_list))

    def test_record_query_accepts_symlink_to_state_written_by_launcher(self):
        with tempfile.TemporaryDirectory() as tmp:
            scratch = Path(tmp).resolve()
            state = scratch / 'state'
            record = state / 'odp-demo/run'
            record.parent.mkdir(parents=True)
            alias = scratch / 'state-link'
            alias.symlink_to(state, target_is_directory=True)
            project = 'odp-two-homes-abc000000001'
            work = scratch / 'odp-two-homes.abc000000001'
            work.mkdir()
            subprocess.run(['bash', '-c', 'source "$1"; shift; write_keep_record "$@"',
                            'bash', driver.ROOT / 'demo/keep-record.sh', record, state, project, work, 'engine'],
                           check=True, timeout=15)
            for spelling in (state, alias):
                self.assertEqual(driver.record(spelling), (project, str(work)))


if __name__ == '__main__':
    unittest.main()
