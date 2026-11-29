import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from threading import Barrier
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
        r"""docker() { printf '%s\0' "$@" > "$work/compose-$BASHPID.argv"; }""",
        'touch "$work/homes-ready"',
        roster, *functions, wave,
    ])
    subprocess.run(['bash', '-c', script, 'bash', work, project],
                   check=True, capture_output=True, timeout=15)
    return [os.fsdecode(capture.read_bytes()).split('\0')[:-1]
            for capture in sorted(work.glob('compose-*.argv'))]


class DemoKeepDockerTests(unittest.TestCase):
    def test_external_collision_leaves_wave_armed_for_own_publisher(self):
        external_port, fixture_port = '54321', '54322'
        external = f'Error response from daemon: Bind for 127.0.0.1:{external_port} failed: port is already allocated'
        own = f'Error response from daemon: Bind for 127.0.0.1:{fixture_port} failed: port is already allocated'
        compose = ['compose', 'up', 'kong']
        results = [
            subprocess.CompletedProcess([], 125, stderr=f'docker: {external}'),
            subprocess.CompletedProcess([], 1, stderr=external),
            subprocess.CompletedProcess([], 0),
            subprocess.CompletedProcess([], 1, stderr=own),
            subprocess.CompletedProcess([], 0),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / 'project-cherry-seed-kong'
            with (patch.dict(driver.os.environ, DEMO_REAL_DOCKER='docker', DEMO_TEST_PREFIX='test'),
                  patch.object(driver.subprocess, 'run', side_effect=results) as run,
                  patch.object(driver, 'publication_holder', return_value='neighbor-kong') as holder,
                  patch.object(driver.sys, 'stderr')):
                self.assertEqual(driver.inject_publication(compose, marker, external_port), 1)
                self.assertFalse(marker.exists())
                self.assertIn('holder: neighbor-kong', (Path(tmp) / 'project-cherry-seed-kong-54321-external.log').read_text())
                self.assertEqual(driver.inject_publication(compose, marker, fixture_port), 1)
                self.assertTrue(marker.is_file())
                driver.check_bind_attempts(Path(tmp), 'project',
                                           f'{external}\n{driver.RETRY}\n{own}\n{driver.RETRY}',
                                           ['kong'], {'54323'})
                holder.assert_called_once_with('docker', external_port)
                self.assertEqual(run.call_args_list[1].args[0], ['docker', *compose])
                self.assertEqual(run.call_args_list[-1].args[0],
                                 ['docker', 'rm', '--force', 'test-project-cherry-seed-kong-54322'])

    def test_publication_conflict_requires_exact_port(self):
        diagnostic = 'Error response from daemon: Bind for 127.0.0.1:54321 failed: port is already allocated'
        self.assertTrue(driver.publication_conflict(diagnostic, '54321'))
        self.assertFalse(driver.publication_conflict(diagnostic, '5432'))

    def test_bind_retry_requires_one_matching_failed_compose_attempt(self):
        own = 'Error response from daemon: Bind for 127.0.0.1:54321 failed: port is already allocated'
        other = own.replace('54321', '54322')
        with tempfile.TemporaryDirectory() as tmp:
            scratch = Path(tmp)
            evidence = scratch / 'project-cherry-seed-kong-54321.bind.json'
            result = {'wave': 'project-cherry-seed-kong', 'port': '54321', 'owned': True,
                      'holder': 'fixture', 'status': 1, 'diagnostic': own}
            evidence.write_text(json.dumps(result))
            check = driver.check_bind_attempts
            check(scratch, 'project', f'{own}\n{driver.RETRY}', ['kong'], {'54322'})
            bad_logs = (f'{other}\n{driver.RETRY}',
                        f'{own}\n{other}\n{driver.RETRY}',
                        f'{own}\n{driver.RETRY}\n{own}\n{driver.RETRY}',
                        f'{driver.RETRY}\n{own}',
                        own)
            for output in bad_logs:
                with self.subTest(output=output), self.assertRaises(AssertionError):
                    check(scratch, 'project', output, ['kong'], set())
            for invalid in ({'status': 0}, {'owned': False}):
                with self.subTest(invalid=invalid), self.assertRaises(AssertionError):
                    evidence.write_text(json.dumps({**result, **invalid}))
                    check(scratch, 'project', f'{own}\n{driver.RETRY}', ['kong'], set())
            evidence.write_text(json.dumps(result))
            with self.assertRaises(AssertionError):
                check(scratch, 'project', f'{own}\n{driver.RETRY}', ['kong'], {'54321'})

    def test_kept_publication_without_injection_accounts_only_for_its_selected_port(self):
        own = 'Error response from daemon: Bind for 127.0.0.1:54321 failed: port is already allocated'
        for target, wave in (('cherry-seed', 'kong'), ('city-walks', 'app'), ('world-hangouts', 'kong')):
            for selected_port in ('54322', '54323'):
                with self.subTest(target=target, selected_port=selected_port), tempfile.TemporaryDirectory() as tmp:
                    scratch = Path(tmp)
                    instance = f'project-{target}'
                    owned = 'project-cherry-seed-kong'
                    (scratch / owned).touch()
                    (scratch / f'{owned}-54321.bind.json').write_text(json.dumps({
                        'wave': owned, 'port': '54321', 'owned': True, 'holder': 'fixture',
                        'status': 1, 'diagnostic': own,
                    }))
                    external = own.replace('54321', '54322')
                    args = ['docker', 'compose', '--project-name', instance, '--env-file', '/test/state/.env',
                            '--file', '/test/demo/kept-instance.yaml', 'up', wave]
                    env = {'DEMO_TEST_WAVES': 'kong', 'DEMO_TEST_GATE': tmp, 'DEMO_REAL_DOCKER': '/test/docker'}
                    with (patch.object(sys, 'argv', args), patch.dict(os.environ, env, clear=True),
                          patch.object(driver, 'endpoints', return_value={'apiPort': selected_port,
                                                                       'appPort': selected_port}),
                          patch.object(driver.subprocess, 'run',
                                       return_value=subprocess.CompletedProcess([], 1, stderr=external)) as run,
                          patch.object(driver.sys, 'stderr') as stderr,
                          self.assertRaises(SystemExit) as status):
                        driver.intercept_docker()
                    self.assertEqual(status.exception.code, 1)
                    run.assert_called_once_with(['/test/docker', *args[1:]], stderr=subprocess.PIPE,
                                                text=True, timeout=600)
                    stderr.write.assert_called_once_with(external)
                    output = f'{own}\n{driver.RETRY}\n{external}\n{driver.RETRY}'
                    if selected_port == '54322':
                        driver.check_bind_attempts(scratch, 'project', output, ['kong'], set())
                    else:
                        with self.assertRaises(AssertionError):
                            driver.check_bind_attempts(scratch, 'project', output, ['kong'], set())

    def test_cancellation_services_concurrent_gates_before_teardown(self):
        for withheld_slug in driver.SLUGS:
            with self.subTest(withheld_slug=withheld_slug), tempfile.TemporaryDirectory() as tmp:
                self.check_cancellation_gates(Path(tmp), withheld_slug)

    def check_cancellation_gates(self, tmp, withheld_slug):
        names = ('cancel', 'write-fails', 'before-ready')
        projects = {name: f'odp-two-homes-abc{index:09d}' for index, name in enumerate(names)}
        scratch = tmp / 'scratch'
        scratch.mkdir()
        destination = tmp / 'logs'
        commands = {}
        for name in names[:2]:
            wave = tmp / name
            wave.mkdir()
            commands[name] = startup_instance_commands(wave, projects[name])
            self.assertCountEqual([args[args.index('--project-name') + 1] for args in commands[name]],
                                  [f'{projects[name]}-{slug}' for slug in driver.SLUGS])

        class WrapperWaiting(Exception):
            pass

        def park_wrapper(env, args):
            gate_env = {key: value for key, value in env.items() if value is not None}
            with (patch.object(sys, 'argv', ['docker', *args]),
                  patch.dict(os.environ, gate_env, clear=True),
                  patch.object(driver.time, 'sleep', side_effect=WrapperWaiting),
                  patch.object(driver.os, 'execv', side_effect=AssertionError('unexpected Docker handoff'))):
                with self.assertRaises(WrapperWaiting):
                    driver.intercept_docker()

        launched = []
        released = Barrier(len(names), timeout=3)

        def launch(_command, *, env, stdout, **_kwargs):
            name = env['DEMO_TEST_RUN']
            launched.append(name)
            self.assertEqual(Path(env['DEMO_TEST_GATE']), scratch)
            self.assertEqual(Path(env['TMPDIR']), scratch / 'tmp')
            project = projects[name]
            state = Path(env['XDG_STATE_HOME'])
            ownership = state / 'odp-demo/run'
            ownership.parent.mkdir(parents=True)
            ownership.touch()
            work = scratch / 'tmp' / project
            handshake = work / 'handshake'
            handshake.mkdir(parents=True)
            if name == 'before-ready':
                park_wrapper(env, ['compose', 'run', 'scenario'])
                waiting = scratch / 'before-ready.waiting'
            else:
                (handshake / 'homes-ready').touch()
                for args in commands[name]:
                    park_wrapper(env, args)
                waiting = scratch / f'{project}-{withheld_slug}.waiting'
            held = waiting.with_suffix('.held')
            waiting.rename(held)
            release = scratch / f'{name}.release'
            log = Path(stdout.name)
            diagnostic = ('The launcher stopped before the instances were ready' if name == 'cancel'
                          else 'Could not write the scenario cancellation marker.')

            def poll():
                if held.exists():
                    held.rename(waiting)
                elif name == 'before-ready':
                    self.assertFalse(release.exists(), 'scenario released before the fallback diagnostic')
                    log.write_text(diagnostic)

            def send_signal(sig):
                self.assertEqual(launched, list(names))
                self.assertEqual(sig, signal.SIGTERM)
                self.assertTrue(waiting.is_file(), f'{name}: SIGTERM before {waiting.name}')
                self.assertFalse(release.exists())
                self.assertEqual((handshake / 'instances-aborted').is_dir(), name != 'cancel')
                if name != 'before-ready':
                    log.write_text(diagnostic)

            def wait(*, timeout):
                self.assertTrue(release.is_file())
                self.assertIn(diagnostic, log.read_text())
                # A launcher cannot finish teardown until its siblings have
                # also been signaled and released.
                released.wait()
                ownership.unlink()
                driver.shutil.rmtree(work)
                return 143

            return unittest.mock.Mock(poll=unittest.mock.Mock(side_effect=poll),
                                      send_signal=unittest.mock.Mock(side_effect=send_signal),
                                      wait=unittest.mock.Mock(side_effect=wait))

        def record(state):
            project = projects[state.name]
            return project, scratch / 'tmp' / project

        with (patch.object(sys, 'argv', ['driver', '--cancellation', '--logs', str(destination)]),
              patch.object(driver.tempfile, 'mkdtemp', return_value=scratch),
              patch.object(driver.subprocess, 'Popen', side_effect=launch),
              patch.object(driver, 'record', side_effect=record),
              patch.object(driver, 'cleanup_launcher') as cleanup,
              patch.object(driver, 'check_removed') as removed,
              patch.object(driver, 'docker', return_value=''),
              patch.object(Path, 'glob', side_effect=AssertionError('unexpected log scan')),
              patch('builtins.print')):
            driver.main()
        self.assertFalse(scratch.exists())
        self.assertEqual(cleanup.call_count, len(names))
        self.assertCountEqual([call.args[0] for call in removed.call_args_list], projects.values())
        self.assertEqual({log.name for log in destination.iterdir()}, {f'{name}.log' for name in names})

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
