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


if __name__ == '__main__':
    unittest.main()
