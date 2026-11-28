import unittest
from pathlib import Path
from unittest.mock import patch

import demo_keep_docker as driver


class DemoKeepDockerTests(unittest.TestCase):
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


if __name__ == '__main__':
    unittest.main()
