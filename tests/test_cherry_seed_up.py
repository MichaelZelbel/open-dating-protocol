"""up.sh and down.sh against a fake docker: what they refuse, say and call, without starting any container."""
import os
import shutil
import socket
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHERRY = ROOT / 'deploy' / 'cherry-seed'
UP = CHERRY / 'up.sh'
DOWN = CHERRY / 'down.sh'

FAKE_DOCKER = r'''#!/usr/bin/env bash
# The calls are logged; what the instance looks like comes from files in $FAKE.
echo "$*" >> "$FAKE/calls"
state_env() { sed -n "s/^$1='\(.*\)'$/\1/p" "$XDG_STATE_HOME"/cherry-seed/*/instance.env | head -1; }
case "$1" in
  compose)
    [[ "$2" == version ]] && exit 0
    shift
    sub='' env_file=''
    for arg in "$@"; do
      if [[ "$prev" == --env-file ]]; then env_file="$arg"; fi
      if [[ -z "$sub" ]]; then case "$arg" in ps|build|up|down) sub="$arg" ;; esac; fi
      prev="$arg"
    done
    case "$sub" in
      ps) if [[ " $* " == *" functions "* ]]; then echo fn123; elif [[ -e "$FAKE/running" ]]; then echo abc; fi ;;
      up)
        if [[ " $* " == *" --wait "* && " $* " != *" home "* ]]; then
          [[ ! -e "$FAKE/up-fails" ]] || exit 1
          port="$(sed -n "s/^CS_API_PORT='\(.*\)'$/\1/p" "$env_file")"
          python3 -m http.server "$port" --bind 127.0.0.1 >/dev/null 2>&1 &
          echo $! >> "$FAKE/server.pid"
        fi ;;
    esac
    exit 0 ;;
  network)
    case "$2" in
      inspect) echo true ;;
      disconnect)
        if grep -qx "$3" "$FAKE/networks-$4" 2>/dev/null; then exit 0; fi
        echo "Error response from daemon: container $4 is not connected to network $3" >&2; exit 1 ;;
      ls) cat "$FAKE/network-ids" 2>/dev/null || true ;;
      rm) exit 0 ;;
    esac ;;
  ps) cat "$FAKE/containers" 2>/dev/null || true ;;
  inspect)
    id="${@: -1}"
    if [[ " $* " == *Config.Labels* ]]; then cat "$FAKE/state-$id"; else cat "$FAKE/networks-$id"; fi ;;
  logs) cat "$FAKE/logs-${@: -1}" | sed "s#PASSWORD_HERE#$(state_env POSTGRES_PASSWORD)#" ;;
  rm) : > "$FAKE/containers" ;;
  image|build|volume) exit 0 ;;
esac
exit 0
'''


def node_ok():
    try:
        out = subprocess.run(['node', '-p', 'process.versions.node.split(".")[0]'], capture_output=True, text=True).stdout
        return int(out) >= 22
    except (OSError, ValueError):
        return False


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


@unittest.skipUnless(shutil.which('bash') and shutil.which('openssl') and node_ok() and os.name == 'posix',
                     'needs bash, openssl, Node 22 and a Linux shell')
class CherrySeedScriptTests(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix='cs-up-'))
        self.fake = self.temp / 'fake'
        self.bin = self.temp / 'bin'
        self.state = self.temp / 'state'
        self.systemd = self.temp / 'systemd'
        for folder in (self.fake, self.bin, self.state, self.systemd):
            folder.mkdir()
        docker = self.bin / 'docker'
        docker.write_text(FAKE_DOCKER, encoding='utf-8', newline='\n')
        docker.chmod(0o755)
        (self.fake / 'up-fails').touch()

    def tearDown(self):
        pids = self.fake / 'server.pid'
        if pids.exists():
            for pid in pids.read_text().split():
                subprocess.run(['kill', pid], capture_output=True)
        shutil.rmtree(self.temp, ignore_errors=True)

    def run_script(self, script, *args, env=None, timeout=60):
        environment = {**os.environ, 'PATH': f'{self.bin}:{os.environ["PATH"]}', 'XDG_STATE_HOME': str(self.state),
                       'HOME': str(self.temp), 'CS_SYSTEMD_DIR': str(self.systemd), 'FAKE': str(self.fake), **(env or {})}
        return subprocess.run(['bash', str(script), *args], env=environment, capture_output=True, text=True, timeout=timeout)

    def calls(self):
        path = self.fake / 'calls'
        return path.read_text() if path.exists() else ''

    def instance_env(self, slug='cherry-seed'):
        return (self.state / 'cherry-seed' / slug / 'instance.env').read_text()

    def ports(self):
        return str(free_port()), str(free_port())

    def test_a_server_installation_is_not_started_or_removed_without_the_flag(self):
        (self.systemd / 'cherry-seed-cherry-seed.service').write_text('[Unit]\n')
        app, api = self.ports()
        up = self.run_script(UP, '--port', app, '--api-port', api)
        self.assertEqual(up.returncode, 1, up.stderr)
        self.assertIn('installed on this server', up.stderr)
        self.assertFalse((self.state / 'cherry-seed').exists())
        self.assertEqual(self.calls().strip(), 'compose version')
        # Even where docker would find containers, down.sh leaves them alone.
        (self.fake / 'containers').write_text('abc\n')
        down = self.run_script(DOWN)
        self.assertEqual(down.returncode, 1, down.stderr)
        self.assertIn('installed on this server', down.stderr)
        self.assertIn('Remove steps', down.stderr)
        self.assertNotIn('rm --force', self.calls())
        # The flag, and the documented Remove steps (which delete the service file first), work.
        forced = self.run_script(UP, '--force-installed', '--port', app, '--api-port', api)
        self.assertNotIn('installed on this server', forced.stderr)
        self.assertTrue((self.state / 'cherry-seed' / 'cherry-seed' / 'instance.env').exists())
        (self.systemd / 'cherry-seed-cherry-seed.service').unlink()
        removed = self.run_script(DOWN)
        self.assertEqual(removed.returncode, 0, removed.stderr)
        self.assertIn('rm --force --volumes abc', self.calls())

    def test_a_running_instance_is_stopped_the_way_that_keeps_its_data(self):
        app, api = self.ports()
        (self.fake / 'running').touch()
        up = self.run_script(UP, '--port', app, '--api-port', api)
        self.assertEqual(up.returncode, 1, up.stderr)
        first, second = up.stderr.strip().splitlines()[:2]
        self.assertIn('down.sh --name "Cherry Seed" --keep-data', first)
        self.assertIn('Without --keep-data, down.sh deletes', second)
        self.assertNotIn('--name "Cherry Seed"\n', up.stderr.replace('--keep-data', ''))

    def test_an_unwritable_state_directory_is_named_and_xdg_state_home_is_offered(self):
        blocker = self.temp / 'a-file'
        blocker.write_text('x')
        app, api = self.ports()
        up = self.run_script(UP, '--port', app, '--api-port', api, env={'XDG_STATE_HOME': str(blocker)})
        self.assertEqual(up.returncode, 1)
        self.assertIn(f'{blocker}/cherry-seed', up.stderr)
        self.assertIn('XDG_STATE_HOME', up.stderr)
        for raw in ('EACCES', 'ENOTDIR', 'at Object', 'node:internal'):
            self.assertNotIn(raw, up.stderr)
        down = self.run_script(DOWN, env={'XDG_STATE_HOME': str(blocker)})
        self.assertEqual(down.returncode, 1)
        self.assertIn(f'{blocker}/cherry-seed/cherry-seed', down.stderr)
        self.assertIn('XDG_STATE_HOME', down.stderr)
        self.assertNotIn('is gone', down.stdout + down.stderr)

    def test_down_does_not_claim_success_when_it_finds_nothing(self):
        down = self.run_script(DOWN, '--name', 'Never Existed')
        self.assertEqual(down.returncode, 1)
        self.assertIn('Nothing of "Never Existed" was found', down.stderr)
        self.assertNotIn('is gone', down.stdout + down.stderr)

    def test_git_bash_and_an_old_bash_stop_at_the_first_line(self):
        uname = self.bin / 'uname'
        uname.write_text('#!/bin/sh\necho MINGW64_NT-10.0-26100\n', newline='\n')
        uname.chmod(0o755)
        for script in (UP, DOWN):
            result = self.run_script(script, '--help')
            self.assertEqual(result.returncode, 1, script)
            self.assertIn('Linux or in WSL', result.stderr)
            self.assertEqual(len(result.stderr.strip().splitlines()), 1)
        uname.unlink()
        # BASH_VERSION is what a bash 3.2 would report; the check reads nothing else.
        old = subprocess.run(['bash', '-c', f'BASH_VERSION="3.2.57(1)-release"; . "{CHERRY}/platform-check.sh"; echo reached'],
                             capture_output=True, text=True)
        self.assertEqual(old.returncode, 1)
        self.assertIn('bash 4.4 or newer', old.stderr)
        self.assertNotIn('reached', old.stdout)
        for version in ('4.3.48(1)-release', '4.4.20(1)-release', '5.2.21(1)-release'):
            ok = subprocess.run(['bash', '-c', f'BASH_VERSION="{version}"; . "{CHERRY}/platform-check.sh"; echo reached'],
                                capture_output=True, text=True)
            self.assertEqual('reached' in ok.stdout, version != '4.3.48(1)-release', version)

    def test_a_port_flag_changes_the_saved_port_and_a_taken_port_names_its_flag(self):
        app, api = self.ports()
        first = self.run_script(UP, '--port', app, '--api-port', api)
        self.assertEqual(first.returncode, 1)  # the fake instance never becomes ready
        self.assertIn(f"CS_APP_PORT='{app}'", self.instance_env())
        new_app, new_api = self.ports()
        again = self.run_script(UP, '--port', new_app, '--api-port', new_api)
        env = self.instance_env()
        self.assertIn(f"CS_APP_PORT='{new_app}'", env, again.stderr)
        self.assertIn(f"CS_API_URL='http://api.cherry-seed.localhost:{new_api}'", env)
        self.assertIn(f"CS_APP_URL='http://localhost:{new_app}'", env)
        # The same flag against a port something listens on: the message names that flag.
        for flag, other in (('--port', ['--api-port', str(free_port())]), ('--api-port', ['--port', str(free_port())])):
            with socket.socket() as busy:
                busy.bind(('127.0.0.1', 0))
                busy.listen()
                taken = busy.getsockname()[1]
                result = self.run_script(UP, flag, str(taken), *other)
            self.assertEqual(result.returncode, 1)
            self.assertIn(f'Port {taken}', result.stderr)
            self.assertIn(f'Choose another with {flag}', result.stderr)
        # The port another instance has chosen is refused too.
        other_app, other_api = self.ports()
        self.run_script(UP, '--name', 'Other Seed', '--port', other_app, '--api-port', other_api)
        clash = self.run_script(UP, '--port', other_app, '--api-port', str(free_port()))
        self.assertEqual(clash.returncode, 1)
        self.assertIn('another Cherry Seed instance', clash.stderr)

    def test_a_failed_start_shows_the_logs_of_the_failed_service_without_secrets_and_removes_its_volumes(self):
        app, api = self.ports()
        (self.fake / 'containers').write_text('good1\nbad1\n')
        (self.fake / 'state-good1').write_text('db|running|healthy|0\n')
        (self.fake / 'state-bad1').write_text('auth|exited||1\n')
        (self.fake / 'logs-good1').write_text('db is fine and quiet\n')
        (self.fake / 'logs-bad1').write_text('fatal: cannot connect postgres://supabase_auth_admin:PASSWORD_HERE@db:5432/postgres\nexit now\n')
        result = self.run_script(UP, '--port', app, '--api-port', api)
        self.assertEqual(result.returncode, 1)
        self.assertIn('--- auth (exited): its last log lines', result.stderr)
        self.assertIn('exit now', result.stderr)
        self.assertNotIn('db is fine', result.stderr)
        password = self.instance_env().split("POSTGRES_PASSWORD='")[1].split("'")[0]
        self.assertGreater(len(password), 20)
        self.assertNotIn(password, result.stderr)
        self.assertIn('supabase_auth_admin:<hidden>@db', result.stderr)
        calls = self.calls().splitlines()
        removal = next(index for index, call in enumerate(calls) if call.startswith('rm --force --volumes'))
        taken_down = next(index for index, call in enumerate(calls) if ' down ' in call)
        shown = next(index for index, call in enumerate(calls) if call.startswith('logs'))
        self.assertLess(shown, removal)
        self.assertLess(removal, taken_down)

    def test_the_functions_are_cut_off_only_when_they_are_still_attached(self):
        app, api = self.ports()
        (self.fake / 'up-fails').unlink()
        # First start: attached to both networks.
        (self.fake / 'networks-fn123').write_text('cherry-seed-cherry-seed_internal\ncherry-seed-cherry-seed_warm\n')
        first = self.run_script(UP, '--port', app, '--api-port', api)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertIn('network disconnect cherry-seed-cherry-seed_warm fn123', self.calls())
        # After a reboot: Compose reuses the stopped container, which was disconnected before.
        (self.fake / 'calls').unlink()
        for pid in (self.fake / 'server.pid').read_text().split():
            subprocess.run(['kill', pid], capture_output=True)
        (self.fake / 'networks-fn123').write_text('cherry-seed-cherry-seed_internal\n')
        second = self.run_script(UP)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertNotIn('network disconnect', self.calls())
        self.assertIn('is ready', second.stdout)


class LabCertificateTests(unittest.TestCase):
    def check(self, days_cert, days_ca):
        with tempfile.TemporaryDirectory() as temp:
            tls = Path(temp)
            for name, days in (('ca.pem', days_ca), ('cert.pem', days_cert)):
                subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', str(days), '-subj', '/CN=t',
                                '-keyout', str(tls / 'key.pem'), '-out', str(tls / name)], capture_output=True, check=True)
            result = subprocess.run(['bash', '-c', f'. "{CHERRY}/lab-certificate.sh"; lab_certificate_valid "{tls}"'], capture_output=True)
            return result.returncode == 0

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('bash'), 'needs openssl and bash')
    def test_a_certificate_with_less_than_a_week_left_is_made_again(self):
        self.assertTrue(self.check(30, 30))
        self.assertFalse(self.check(3, 30))
        self.assertFalse(self.check(30, 3))
        with tempfile.TemporaryDirectory() as temp:
            missing = subprocess.run(['bash', '-c', f'. "{CHERRY}/lab-certificate.sh"; lab_certificate_valid "{temp}"'])
            self.assertNotEqual(missing.returncode, 0)

    @unittest.skipUnless(shutil.which('openssl') and shutil.which('bash'), 'needs openssl and bash')
    def test_a_new_certificate_is_valid_and_names_the_lab_hosts(self):
        with tempfile.TemporaryDirectory() as temp:
            tls = Path(temp) / 'tls'
            script = f'. "{CHERRY}/lab-certificate.sh"; make_lab_certificate "{tls}" "DNS:supabase.test"; lab_certificate_valid "{tls}"'
            made = subprocess.run(['bash', '-c', script], capture_output=True, text=True)
            self.assertEqual(made.returncode, 0, made.stderr)
            self.assertEqual(sorted(path.name for path in tls.iterdir()), ['ca.pem', 'cert.pem', 'key.pem'])


if __name__ == '__main__':
    unittest.main()
