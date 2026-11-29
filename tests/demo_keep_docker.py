#!/usr/bin/env python3
"""Opt-in Docker check for overlapping kept demos (#79 / H-09)."""

import argparse
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
SLUGS = ('cherry-seed', 'city-walks', 'world-hangouts')
RUN = ['bash', str(ROOT / 'demo/run.sh')]


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True, timeout=60).strip()


def resources(project, *kind):
    return docker(*kind, '--quiet', '--filter', f'label=com.docker.compose.project={project}').splitlines()


def record(state):
    result = subprocess.check_output([
        'bash', '-c', 'source "$1"; canonical_path state -m -- "$2" && '
        'read_keep_record "$state/odp-demo/run" "$state" && printf "%s\\0" "$project" "$work"',
        'bash', str(ROOT / 'demo/keep-record.sh'), state,
    ], timeout=15)
    project, work, _ = result.split(b'\0')
    return os.fsdecode(project), os.fsdecode(work)


def endpoints(state):
    return json.loads(subprocess.check_output(
        ['node', ROOT / 'deploy/cherry-seed/lib.mjs', 'endpoints', state], timeout=15))


def check_urls(log, expected):
    pairs = re.findall(r'^"([^"]+)": (http://localhost:\d+)$', log, re.M)
    assert len(pairs) == len(expected) and dict(pairs) == expected, pairs
    loopback = build_opener(ProxyHandler({}))
    for _, url in pairs:
        with loopback.open(url, timeout=15) as response:
            assert response.status == 200, url


def check_ports(project, work, log):
    instances = {slug: endpoints(Path(work) / 'state/cherry-seed' / slug) for slug in SLUGS}
    check_urls(log, {values['name']: values['appUrl'] for values in instances.values()})
    home_port = re.search(r'https://pds.kept.localhost:(\d+)', log)[1]
    assert {str(values['homePort']) for values in instances.values()} == {home_port}
    expected = {(f'{project}-home', 'home-edge', '127.0.0.1', home_port, f'{home_port}/tcp')}
    for slug, values in instances.items():
        name = f'{project}-{slug}'
        expected.add((name, 'kong', '127.0.0.1', str(values['apiPort']), f'{values["apiPort"]}/tcp'))
        expected.add((name, 'app', '127.0.0.1', str(values['appPort']), '3000/tcp'))

    published = []
    networks = [f'{project}-home_default', *(f'{project}-{slug}_internal' for slug in SLUGS)]
    assert docker('network', 'inspect', '--format', '{{.Internal}}', *networks).splitlines() == ['true'] * 4
    for name in [f'{project}-home', *(f'{project}-{slug}' for slug in SLUGS)]:
        ids = resources(name, 'ps', '--all')
        for container in json.loads(docker('inspect', *ids)):
            service = container['Config']['Labels']['com.docker.compose.service']
            if name != f'{project}-home':
                values = instances[name.removeprefix(f'{project}-')]
                configured = {
                    'app': {'APP_SUPABASE_URL': values['apiUrl']},
                    'auth': {'API_EXTERNAL_URL': values['apiUrl'], 'GOTRUE_SITE_URL': values['appUrl']},
                    'functions': {'ODP_APP_ORIGIN': values['appUrl']},
                }.get(service, {})
                assert all(f'{key}={value}' in container['Config']['Env']
                           for key, value in configured.items()), (name, service, configured)
            for target, mappings in (container['NetworkSettings']['Ports'] or {}).items():
                for mapping in mappings or []:
                    published.append((name, service, mapping['HostIp'], mapping['HostPort'], target))
    assert len(published) == 7 and set(published) == expected, published
    return {entry[3] for entry in published}, home_port


def stop(env, project, work):
    containers = [container for slug in SLUGS for container in resources(f'{project}-{slug}', 'ps', '--all')]
    mounted = {mount['Name'] for container in json.loads(docker('inspect', *containers))
               for mount in container['Mounts'] if mount['Type'] == 'volume'}
    named = {name for slug in SLUGS for name in resources(f'{project}-{slug}', 'volume', 'ls')}
    anonymous = mounted - named
    assert anonymous, 'The stop fixture must exercise anonymous volume removal'
    subprocess.run([*RUN, '--stop'], env=env, check=True, timeout=120)
    assert not (Path(env['XDG_STATE_HOME']) / 'odp-demo/run').exists()
    assert not Path(work).exists()
    check_removed(project)
    leaked = anonymous.intersection(docker('volume', 'ls', '--quiet').splitlines())
    try:
        assert not leaked, f'Stop left anonymous volumes: {sorted(leaked)}'
    finally:
        if leaked:
            docker('volume', 'rm', *sorted(leaked))


def check_removed(project):
    for suffix in ('', '-home', *(f'-{slug}' for slug in SLUGS)):
        for kind in [('ps', '--all'), ('network', 'ls'), ('volume', 'ls')]:
            assert not resources(project + suffix, *kind), (project, suffix, kind)


def intercept_flock():
    args = sys.argv[1:]
    if os.readlink(f'/proc/self/fd/{args[-1]}').startswith('/tmp/odp-demo-ports-'):
        gate = Path(os.environ['DEMO_TEST_GATE'])
        (gate / f'ready-{os.environ["DEMO_TEST_RUN"]}').touch()
        deadline = time.monotonic() + 600
        while os.environ.get('DEMO_TEST_OVERLAP', '1') == '1' and not all(
            (gate / f'ready-{name}').exists() for name in ('a', 'b')
        ):
            if time.monotonic() >= deadline:
                raise RuntimeError('Both demos must reach publication before either selects ports')
            time.sleep(0.1)
    os.execv(os.environ['DEMO_REAL_FLOCK'], ['flock', *args])


def intercept_docker():
    args = sys.argv[1:]
    waves = os.environ['DEMO_TEST_WAVES'].split(',')
    if args[:1] == ['compose'] and '--project-name' in args and os.environ.get('DEMO_TEST_DEFAULT'):
        project = args[args.index('--project-name') + 1]
        project_file = Path(os.environ['DEMO_TEST_GATE']) / 'project'
        if not project_file.exists():
            project_file.write_text(project)
    if args[:1] == ['compose'] and 'up' in args:
        wave = args[-1]
        project = args[args.index('--project-name') + 1]
        kept_instance = project.endswith('-cherry-seed') and any(arg.endswith('/kept-instance.yaml') for arg in args)
        if wave in waves and (kept_instance or wave == 'home-edge'):
            if wave == 'home-edge':
                port = os.environ['KEPT_HOME_PORT']
            else:
                state = Path(args[args.index('--env-file') + 1]).parent
                key = 'apiPort' if wave == 'kong' else 'appPort'
                port = str(endpoints(state)[key])
            marker = Path(os.environ['DEMO_TEST_GATE']) / f'{project}-{wave}'
            failure = os.environ.get('DEMO_TEST_FAILURE')
            if failure == 'unrelated':
                marker.touch()
                print('Error response from daemon: test service failed to start', file=sys.stderr)
                raise SystemExit(1)
            if not marker.exists() or failure == 'exhausted':
                name = f'{os.environ["DEMO_TEST_PREFIX"]}-{marker.name}'
                with marker.open('a') as recorded:
                    recorded.write(port + '\n')
                if wave == 'home-edge':
                    with socket.socket() as listener:
                        listener.bind(('127.0.0.1', int(port)))
                        listener.listen()
                        raise SystemExit(subprocess.run([os.environ['DEMO_REAL_DOCKER'], *args],
                                                        timeout=600).returncode)
                subprocess.run([os.environ['DEMO_REAL_DOCKER'], 'run', '--detach', '--name', name,
                                '--label', f'odp.demo.test.injector={os.environ["DEMO_TEST_PREFIX"]}',
                                '--publish', f'127.0.0.1:{port}:80', 'node:22-bookworm',
                                'node', '-e', 'setInterval(() => {}, 1000)'],
                               stdout=subprocess.DEVNULL, check=True, timeout=60)
                try:
                    result = subprocess.run([os.environ['DEMO_REAL_DOCKER'], *args], timeout=600)
                finally:
                    subprocess.run([os.environ['DEMO_REAL_DOCKER'], 'rm', '--force', name],
                                   stdout=subprocess.DEVNULL, check=True, timeout=60)
                raise SystemExit(result.returncode)
    os.execv(os.environ['DEMO_REAL_DOCKER'], ['docker', *args])


def start_runs(scratch, plans, overlap, runs, *, default=False):
    tmp = scratch / 'tmp'
    tmp.mkdir()
    bin_dir = scratch / 'bin'
    bin_dir.mkdir()
    for name in ('flock', 'docker'):
        (bin_dir / name).symlink_to(Path(__file__).resolve())
    for name, waves, failure in plans:
        env = {**os.environ, 'XDG_STATE_HOME': str(scratch / name), 'TMPDIR': str(tmp),
               'DEMO_TEST_GATE': str(scratch), 'DEMO_TEST_PREFIX': scratch.name, 'DEMO_TEST_RUN': name,
               'DEMO_TEST_WAVES': waves, 'DEMO_TEST_FAILURE': failure,
               'DEMO_TEST_OVERLAP': str(int(overlap)),
               'DEMO_REAL_DOCKER': shutil.which('docker'), 'DEMO_REAL_FLOCK': shutil.which('flock'),
               'PATH': f'{bin_dir}:{os.environ["PATH"]}',
               'CS_APP_PORT': '31001', 'CS_API_PORT': '55001', 'CS_HOME_PORT': '9551',
               'CS_APP_URL': 'http://localhost:31001', 'CS_API_URL': 'http://localhost:55001',
               'CS_HOMES': '{}', 'CS_PROFILE_HOMES': '{}', 'CS_SLUG': 'wrong-instance',
               **dict.fromkeys(('ANON_KEY', 'CS_APP_ID', 'CS_APP_JWK', 'CS_FEED_TOKEN', 'CS_LAB_MODE',
                                'CS_LOOK', 'CS_MANAGED_KEY', 'CS_NAME', 'CS_WEBHOOK_TOKEN', 'JWT_SECRET',
                                'POSTGRES_PASSWORD', 'SERVICE_ROLE_KEY'), 'wrong-setting')}
        if default:
            env['DEMO_TEST_DEFAULT'] = '1'
        log = scratch / f'{name}.log'
        with log.open('w') as output:
            proc = subprocess.Popen(RUN if default else [*RUN, '--keep'], env=env, stdout=output,
                                    stderr=subprocess.STDOUT, start_new_session=True)
        runs.append((proc, env, log))


def cleanup_launcher(proc, env):
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=60)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=15)
    if (Path(env['XDG_STATE_HOME']) / 'odp-demo/run').exists():
        subprocess.run([*RUN, '--stop'], env=env, timeout=120, check=True)


@contextmanager
def cleanup_actions():
    errors = []

    def attempt(action, *args):
        try:
            return action(*args)
        except Exception as error:
            errors.append(error)
            return None

    try:
        yield attempt
    finally:
        if errors:
            raise ExceptionGroup('Docker regression cleanup failed', errors)


def remove_labelled(attempt, label, listing, removal):
    ids = attempt(docker, *listing, '--quiet', '--filter', f'label={label}')
    for resource in (ids or '').splitlines():
        attempt(docker, *removal, resource)


def cleanup_runs(attempt, scratch, runs):
    for proc, env, _ in runs:
        attempt(cleanup_launcher, proc, env)
    remove_labelled(attempt, f'odp.demo.test.injector={scratch.name}',
                    ('ps', '--all'), ('rm', '--force'))


def run_overlap(scratch, late_binds):
    prefix = scratch.name
    label = f'odp.demo.test.sentinel={prefix}'
    runs = []
    try:
        docker('network', 'create', '--label', label, prefix)
        docker('volume', 'create', '--label', label, prefix)
        docker('run', '--detach', '--label', label, '--name', prefix, '--network', prefix,
               '--volume', f'{prefix}:/test', 'node:22-bookworm', 'node', '-e', 'setInterval(() => {}, 1000)')
        plans = [('a', 'kong,home-edge' if late_binds else '', ''), ('b', 'app' if late_binds else '', '')]
        start_runs(scratch, plans, True, runs)
        checked = []
        deadline = time.monotonic() + 2400
        for proc, env, log in runs:
            assert proc.wait(timeout=max(1, deadline - time.monotonic())) == 0, log.read_text()
            output = log.read_text()
            assert 'River revoked World Hangouts.' in output and 'The kept demo passed.' in output, output
            project, work = record(Path(env['XDG_STATE_HOME']))
            ports, home_port = check_ports(project, work, output)
            if late_binds:
                waves = env['DEMO_TEST_WAVES'].split(',')
                assert output.count('Retrying the kept demo.') == len(waves), output
                for wave in waves:
                    target = 'home' if wave == 'home-edge' else 'cherry-seed'
                    rejected = (scratch / f'{project}-{target}-{wave}').read_text().strip()
                    assert rejected and rejected not in ports, (wave, rejected, ports)
            checked.append((env, project, work, ports, home_port, output))
        assert all((scratch / f'ready-{name}').is_file() for name in ('a', 'b')), 'Both launches must reach the publication barrier'
        first, second = checked
        assert first[3].isdisjoint(second[3]), (first[3], second[3])
        stop(*first[:3])
        env, project, work, ports, home_port, output = second
        assert check_ports(project, work, output) == (ports, home_port)
        subprocess.run(['node', str(ROOT / 'demo/kept-check.mjs'), str(Path(work) / 'state'), 'kept', home_port],
                       env={**os.environ, 'NODE_EXTRA_CA_CERTS': f'{work}/tls/ca.pem'}, check=True, timeout=300)
        stop(env, project, work)
        docker('network', 'inspect', prefix)
        docker('volume', 'inspect', prefix)
    finally:
        with cleanup_actions() as attempt:
            cleanup_runs(attempt, scratch, runs)
            remove_labelled(attempt, label, ('ps', '--all'), ('rm', '--force'))
            remove_labelled(attempt, label, ('network', 'ls'), ('network', 'rm'))
            remove_labelled(attempt, label, ('volume', 'ls'), ('volume', 'rm'))


def check_final_bind_conflict(port, output):
    diagnostics = [line for line in output.splitlines() if line.startswith('Error response from daemon: ')]
    assert diagnostics, output
    result = subprocess.run([
        'bash', '-c', 'source "$1"; is_bind_conflict "$2" "$3"', 'bash',
        ROOT / 'demo/bind-conflict.sh', port, diagnostics[-1],
    ], timeout=10)
    assert result.returncode == 0, output


def run_negative(scratch):
    runs = []
    try:
        start_runs(scratch, [('a', 'kong', 'unrelated'), ('b', 'kong', 'exhausted')], False, runs)
        for (proc, env, log), retry_count in zip(runs, (0, 2)):
            assert proc.wait(timeout=1800) == 1, log.read_text()
            output = log.read_text()
            assert 'River revoked World Hangouts.' in output, output
            assert output.count('Retrying the kept demo.') == retry_count, output
            assert 'The demo is left running' not in output, output
            assert 'error while interpolating' not in output, output
            if retry_count:
                marker, = (path for path in scratch.glob('odp-two-homes-*-cherry-seed-kong')
                           if path.stat().st_size)
                ports = marker.read_text().splitlines()
                assert len(ports) == len(set(ports)) == 3, ports
                check_final_bind_conflict(ports[-1], output)
            else:
                assert 'test service failed to start' in output, output
            assert not (Path(env['XDG_STATE_HOME']) / 'odp-demo/run').exists()
        assert not list((scratch / 'tmp').iterdir()), list((scratch / 'tmp').iterdir())
        markers = list(scratch.glob('odp-two-homes-*-cherry-seed-kong'))
        assert len(markers) == 2
        for marker in markers:
            check_removed(marker.name.removesuffix('-cherry-seed-kong'))
    finally:
        with cleanup_actions() as attempt:
            cleanup_runs(attempt, scratch, runs)


def run_default(scratch):
    runs = []
    try:
        start_runs(scratch, [('default', '', '')], False, runs, default=True)
        proc, _, log = runs[0]
        assert proc.wait(timeout=1200) == 0, log.read_text()
        output = log.read_text()
        assert 'River revoked World Hangouts.' in output and 'Nothing is left running.' in output, output
        check_removed((scratch / 'project').read_text())
        assert not list((scratch / 'tmp').iterdir()), 'The default journey left scratch files'
    finally:
        with cleanup_actions() as attempt:
            cleanup_runs(attempt, scratch, runs)
            project_file = scratch / 'project'
            if project_file.exists():
                project = project_file.read_text()
                labels = [f'com.docker.compose.project={project}{suffix}'
                          for suffix in ('', '-home', *(f'-{slug}' for slug in SLUGS))]
                for label in labels:
                    remove_labelled(attempt, label, ('ps', '--all'), ('rm', '--force', '--volumes'))
                for label in labels:
                    remove_labelled(attempt, label, ('network', 'ls'), ('network', 'rm'))
                    remove_labelled(attempt, label, ('volume', 'ls'), ('volume', 'rm'))


def check_tcp_readiness(scratch):
    env = {**os.environ, **dict.fromkeys(
        ['ODP_DEMO_ADMIN_A', 'ODP_DEMO_ADMIN_B', 'ODP_DEMO_JWT_A', 'ODP_DEMO_PG_PASSWORD', 'ODP_DEMO_PLC_A'],
        'local-demo-check'),
        'ODP_DEMO_TLS_DIR': str(scratch), 'KEPT_HOME_CONFIG_DIR': str(scratch),
        'KEPT_HOME_SLUG': 'kept', 'KEPT_HOME_PORT': '9443',
        'KEPT_HOME_APP_ID': 'cherry-seed', 'KEPT_HOME_APP_NAME': 'Cherry Seed'}
    env.update({f'KEPT_INSTANCE_NETWORK_{i}': f'demo-test-{i}' for i in range(1, 4)})
    config = json.loads(subprocess.check_output([
        'docker', 'compose', '--file', ROOT / 'demo/kept-home.yaml', 'config', '--format', 'json'
    ], env=env, timeout=60))
    pg = config['services']['pg']
    mode, *healthcheck = pg['healthcheck']['test']
    assert (mode, healthcheck) == ('CMD', ['pg_isready', '-U', 'plc', '-d', 'plc'])
    gate = config['services']['pg-tcp-ready']
    assert 'default' in pg.get('networks', {}) and 'default' in gate.get('networks', {}), (
        'PostgreSQL and the PLC TCP gate must share the kept home network'
    )
    assert config['networks']['default']['internal'] is True
    assert gate['depends_on']['pg']['condition'] == 'service_healthy'
    assert config['services']['plc']['depends_on']['pg-tcp-ready']['condition'] == 'service_completed_successfully'
    probe_command = gate['command']
    assert probe_command[0] == 'pg_isready'
    probe = dict(zip(probe_command[1::2], probe_command[2::2], strict=True))
    plc = config['services']['plc']['environment']
    for key in ('DB_CREDS_JSON', 'DB_MIGRATE_CREDS_JSON'):
        credentials = json.loads(plc[key])
        assert (probe['-h'], probe['-p']) == (credentials['host'], str(credentials['port']))
        assert probe['-h'] == 'pg'
        assert probe['-U'] == credentials['username'] == pg['environment']['POSTGRES_USER']
        assert probe['-d'] == credentials['database'] == pg['environment']['POSTGRES_DB']
    script = scratch / 'wait.sh'
    script.write_text('touch /tmp/socket-ready\nuntil [ -e /tmp/enable-tcp ]; do sleep 0.1; done\n')
    label = f'odp.demo.test.readiness={scratch.name}'
    name = f'{scratch.name}-pg'
    try:
        network = docker('network', 'create', '--internal', '--label', label, f'{name}-network')
        docker('run', '--detach', '--name', name, '--label', label, '--network', network, '--network-alias', 'pg',
               '--mount', f'type=bind,src={script},dst=/docker-entrypoint-initdb.d/wait.sh,readonly',
               *(arg for key, value in pg['environment'].items() for arg in ('--env', f'{key}={value}')),
               pg['image'])
        deadline = time.monotonic() + 60
        while subprocess.run(['docker', 'exec', name, 'test', '-e', '/tmp/socket-ready'],
                             timeout=10).returncode != 0:
            assert time.monotonic() < deadline, docker('logs', name)
            time.sleep(0.25)
        docker('exec', name, *healthcheck)
        gate_run = ['docker', 'run', '--rm', '--label', label, '--network', network]
        probe = subprocess.run([*gate_run, '--entrypoint', probe_command[0], gate['image'], *probe_command[1:]],
                               timeout=30, capture_output=True, text=True)
        assert probe.returncode == 2, (
            f'Expected pg_isready status 2 (no response), got {probe.returncode}: '
            f'{probe.stdout}{probe.stderr}'
        )
        # Compose config re-escapes dollars for Compose input, whereas exec
        # passes these arguments directly to the shell.
        entrypoint = [arg.replace('$$', '$') for arg in gate['entrypoint']]
        gate_command = [*gate_run, '--entrypoint', entrypoint[0], gate['image'], *entrypoint[1:], *probe_command]
        exhausted = subprocess.run(gate_command,
                                   timeout=75, capture_output=True, text=True)
        assert exhausted.returncode == 1, exhausted
        assert 'PostgreSQL did not accept TCP connections for PLC.' in exhausted.stderr, exhausted
        docker('exec', name, 'touch', '/tmp/enable-tcp')
        subprocess.run(gate_command, timeout=75, check=True)
        print('The socket health check passed during initialization; the separate PLC gate passed after TCP opened.')
    finally:
        with cleanup_actions() as attempt:
            remove_labelled(attempt, label, ('ps', '--all'), ('rm', '--force', '--volumes'))
            remove_labelled(attempt, label, ('network', 'ls'), ('network', 'rm'))


if __name__ == '__main__':
    if Path(sys.argv[0]).name == 'flock':
        intercept_flock()
    elif Path(sys.argv[0]).name == 'docker':
        intercept_docker()
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        cases = parser.add_mutually_exclusive_group()
        cases.add_argument('--negative', action='store_true', help='check unrelated failures and retry exhaustion')
        cases.add_argument('--late-binds', action='store_true', help='inject Docker bind conflicts at all three publisher waves')
        cases.add_argument('--default', action='store_true', help='check the default scripted journey and exit cleanup')
        cases.add_argument('--tcp-readiness', action='store_true', help='check socket health and the separate PLC TCP readiness gate')
        parser.add_argument('--logs', type=Path, help='directory in which to retain launcher logs')
        options = parser.parse_args()
        scratch = Path(tempfile.mkdtemp(prefix='odp-keep-test-'))
        try:
            try:
                if options.negative:
                    run_negative(scratch)
                elif options.default:
                    run_default(scratch)
                elif options.tcp_readiness:
                    check_tcp_readiness(scratch)
                else:
                    run_overlap(scratch, options.late_binds)
            finally:
                if options.logs:
                    options.logs.mkdir(parents=True, exist_ok=True)
                    for log in scratch.glob('*.log'):
                        shutil.copyfile(log, options.logs / log.name)
        except BaseException:
            print(f'Retained test state and launcher logs at {scratch}', file=sys.stderr)
            raise
        shutil.rmtree(scratch)
        print('Kept demo Docker checks passed.')
