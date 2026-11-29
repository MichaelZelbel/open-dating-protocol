import os
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import unittest
from pathlib import Path


DEV = Path(__file__).resolve().parents[1] / 'deploy/cherry-seed/dev.sh'


class CherrySeedDevTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.launcher = self.root / 'dev.sh'
        shutil.copyfile(DEV, self.launcher)
        state = self.root / 'state'
        state.mkdir()
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            self.port = str(listener.getsockname()[1])
        self.env = {
            **os.environ,
            'PATH': f'{self.root}:{os.environ["PATH"]}',
            'TMPDIR': str(state),
            'PORT': self.port,
            'INSTANCE': str(self.root / 'instance'),
        }
        self.write_script('up.sh', '''
[[ "$1" == --with-home && "$2" == --name && "$4" == --port && "$5" == "$PORT" ]]
[[ "$6" == --api-port && "$8" == --home-port && "$7" != "$9" && "$7" != "$5" && "$9" != "$5" ]]
printf '%s' "$3" > "$INSTANCE"
touch "$XDG_STATE_HOME/instance.env"
exit "${BOOT_STATUS:-0}"
''')
        self.write_script('down.sh', '''
[[ "$1" == --name && "$2" == "$(cat "$INSTANCE")" ]]
if [[ "${DOWN_STATUS:-0}" != 0 ]]; then exit "$DOWN_STATUS"; fi
rm -- "$INSTANCE" "$XDG_STATE_HOME/instance.env"
echo 'Owned instance removed'
''')
        self.write_script('curl', '''
[[ "${@: -1}" == http://127.0.0.1:"$PORT"/ ]]
if [[ "${WRONG_PAGE:-0}" == 1 ]]; then
  printf '<title>Cherry Seed</title>\n200'
else
  printf '<title>%s: find your kind of together</title>\n200' "$(cat "$INSTANCE")"
fi
''')
        sleep = shutil.which('sleep')
        self.write_script('sleep', f'if [[ "$1" == infinity ]]; then exec "{sleep}" "$@"; fi\n')

    def write_script(self, name, script):
        path = self.root / name
        path.write_text('#!/usr/bin/env bash\nset -eu\n' + script, encoding='utf-8')
        path.chmod(0o755)

    def run_launcher(self, *args, **env):
        return subprocess.run(
            ['bash', str(self.launcher), *args], env={**self.env, **env},
            capture_output=True, text=True, timeout=10,
        )

    def test_invalid_ports_never_start_an_instance(self):
        for args in ((), ('1023',), ('65536',), ('12x4',), (self.port, '1234')):
            with self.subTest(args=args):
                result = self.run_launcher(*args)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertFalse((self.root / 'instance').exists())

    def test_failed_boot_still_removes_instance(self):
        result = self.run_launcher(self.port, BOOT_STATUS='9')
        self.assertEqual(result.returncode, 9, result.stderr)
        self.assertIn('Owned instance removed', result.stdout)
        self.assertFalse((self.root / 'instance').exists())

    def test_cleanup_failure_does_not_mask_failed_boot(self):
        result = self.run_launcher(self.port, BOOT_STATUS='9', DOWN_STATUS='5')
        self.assertEqual(result.returncode, 9, result.stderr)
        self.assertIn('Could not remove Cherry Seed Dev', result.stderr)

    def test_wrong_landing_page_is_rejected(self):
        result = self.run_launcher(self.port, WRONG_PAGE='1')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('landing page (HTTP 200)', result.stderr)
        self.assertNotIn('landing page ready', result.stdout)
        self.assertFalse((self.root / 'instance').exists())

    def test_term_removes_owned_instance_and_reports_cleanup_failure(self):
        (self.root / 'other-instance').touch()
        for expected in (0, 1):
            with self.subTest(expected=expected), (self.root / 'output').open('w+') as log:
                proc = subprocess.Popen(
                    ['bash', str(self.launcher), self.port],
                    env={**self.env, 'DOWN_STATUS': str(expected)},
                    stdout=log, stderr=log,
                )
                try:
                    deadline = time.monotonic() + 5
                    while proc.poll() is None and time.monotonic() < deadline:
                        log.seek(0)
                        if 'landing page ready' in log.read():
                            break
                        time.sleep(0.02)
                    else:
                        self.fail('Launcher did not report readiness')
                finally:
                    if proc.poll() is None:
                        proc.send_signal(signal.SIGTERM)
                    proc.wait(timeout=10)
                log.seek(0)
                self.assertEqual(proc.returncode, expected, log.read())
                self.assertEqual((self.root / 'instance').exists(), bool(expected))
                self.assertTrue((self.root / 'other-instance').exists())
                self.assertEqual(bool(list((self.root / 'state').iterdir())), bool(expected))
