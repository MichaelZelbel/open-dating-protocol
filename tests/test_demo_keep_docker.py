import json
import signal
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import demo_keep_docker as driver


class DemoKeepDockerTests(unittest.TestCase):
    def test_external_collision_leaves_wave_armed_for_own_publisher(self):
        external_port, fixture_port = '54321', '54322'
        external = f'Error response from daemon: Bind for 127.0.0.1:{external_port} failed: port is already allocated'
        own = f'Error response from daemon: Bind for 127.0.0.1:{fixture_port} failed: port is already allocated'
        compose = ['compose', 'up', 'kong']
        results = [
            subprocess.CompletedProcess([], 125, stderr=f'docker: {external}'),
            subprocess.CompletedProcess([], 1),
            subprocess.CompletedProcess([], 0),
            subprocess.CompletedProcess([], 1, stderr=own),
            subprocess.CompletedProcess([], 0),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / 'project-kong'
            with (patch.dict(driver.os.environ, DEMO_REAL_DOCKER='docker', DEMO_TEST_PREFIX='test'),
                  patch.object(driver.subprocess, 'run', side_effect=results) as run,
                  patch.object(driver, 'publication_holder', return_value='neighbor-kong') as holder,
                  patch.object(driver.sys, 'stderr')):
                self.assertEqual(driver.inject_publication(compose, marker, external_port), 1)
                self.assertFalse(marker.exists())
                self.assertIn('holder: neighbor-kong', (Path(tmp) / 'project-kong-54321-external.log').read_text())
                self.assertEqual(driver.inject_publication(compose, marker, fixture_port), 1)
                self.assertEqual(marker.read_text().splitlines(), [fixture_port])
                holder.assert_called_once_with('docker', external_port)
                self.assertEqual(run.call_args_list[1].args[0], ['docker', *compose])
                self.assertEqual(run.call_args_list[-1].args[0],
                                 ['docker', 'rm', '--force', 'test-project-kong-54322'])

    def test_publication_conflict_requires_exact_port(self):
        diagnostic = 'Error response from daemon: Bind for 127.0.0.1:54321 failed: port is already allocated'
        self.assertTrue(driver.publication_conflict(diagnostic, '54321'))
        self.assertFalse(driver.publication_conflict(diagnostic, '5432'))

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
