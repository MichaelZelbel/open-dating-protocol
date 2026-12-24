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
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parents[1]
SLUGS = ('cherry-seed', 'city-walks', 'world-hangouts')
RUN = ['bash', str(ROOT / 'demo/run.sh')]
CANCEL_BEFORE_READY = 'cancel-before-ready'
BEFORE_READY_WAITING = 'before-ready.waiting'
WARM_RETRY = 'Retrying the function-cache warm-up on another loopback port.'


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
            print(f'HTTP 200 {url}', flush=True)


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
    subprocess.run([*RUN, '--stop'], env=env, check=True, timeout=120)
    assert not (Path(env['XDG_STATE_HOME']) / 'odp-demo/run').exists()
    assert not Path(work).exists()
    check_removed(project)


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


def cancellation_release(env):
    return Path(env['DEMO_TEST_GATE']) / f'{env["DEMO_TEST_RUN"]}.release'


def instance_waiting_path(gate, project):
    return gate / f'{project}.waiting'


def intercept_docker():
    args = sys.argv[1:]
    waves = os.environ['DEMO_TEST_WAVES'].split(',')
    failure = os.environ.get('DEMO_TEST_FAILURE', '')
    if (os.environ.get('DEMO_TEST_WARM_BIND') == '1' and failure == CANCEL_BEFORE_READY
            and args[:1] == ['run'] and '127.0.0.1::9000' in args):
        marker = Path(os.environ['DEMO_TEST_GATE']) / 'warm-bind-injected'
        if not marker.exists():
            with socket.socket() as listener:
                listener.bind(('127.0.0.1', 0))
                listener.listen()
                port = listener.getsockname()[1]
                marker.write_text(str(port))
                args[args.index('127.0.0.1::9000')] = f'127.0.0.1:{port}:9000'
                raise SystemExit(subprocess.run([os.environ['DEMO_REAL_DOCKER'], *args], timeout=60).returncode)
    if failure == CANCEL_BEFORE_READY and args[:1] == ['compose'] and args[-1:] == ['scenario']:
        gate = Path(os.environ['DEMO_TEST_GATE'])
        (gate / BEFORE_READY_WAITING).touch()
        deadline = time.monotonic() + 60
        release = cancellation_release(os.environ)
        while not release.exists():
            if time.monotonic() >= deadline:
                sys.exit('Timed out waiting to create the scenario')
            time.sleep(0.1)
    if failure.startswith('cancel') and args[:1] == ['compose'] and args[-2:] == ['functions', 'app']:
        project = args[args.index('--project-name') + 1]
        gate = Path(os.environ['DEMO_TEST_GATE'])
        instance_waiting_path(gate, project).touch()
        deadline = time.monotonic() + 60
        release = cancellation_release(os.environ)
        while not release.exists():
            if time.monotonic() >= deadline:
                sys.exit('Timed out waiting for cancellation test release')
            time.sleep(0.1)
        raise SystemExit(0)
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


def start_runs(scratch, plans, overlap, runs, *, default=False, second_checkout=None, launcher_logs=None,
               warm_bind=False):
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
               'DEMO_TEST_WARM_BIND': str(int(warm_bind)),
               'DEMO_TEST_OVERLAP': str(int(overlap)),
               'DEMO_REAL_DOCKER': shutil.which('docker'), 'DEMO_REAL_FLOCK': shutil.which('flock'),
               'PATH': f'{bin_dir}:{os.environ["PATH"]}',
               'CS_APP_PORT': '31001', 'CS_API_PORT': '55001', 'CS_HOME_PORT': '9551',
               'CS_APP_URL': 'http://localhost:31001', 'CS_API_URL': 'http://localhost:55001',
               'CS_HOMES': '{}', 'CS_PROFILE_HOMES': '{}', 'CS_SLUG': 'wrong-instance',
               **dict.fromkeys(('ANON_KEY', 'CS_APP_ID', 'CS_APP_JWK', 'CS_CHAT_COPIES_KEY', 'CS_FEED_TOKEN', 'CS_LAB_MODE',
                                'CS_LOOK', 'CS_MANAGED_KEY', 'CS_NAME', 'CS_WEBHOOK_TOKEN', 'JWT_SECRET',
                                'POSTGRES_PASSWORD', 'SERVICE_ROLE_KEY'), 'wrong-setting')}
        if default:
            env['DEMO_TEST_DEFAULT'] = '1'
        checkout = second_checkout if name == 'b' and second_checkout else ROOT
        command = ['bash', 'demo/run.sh'] + ([] if default else ['--keep'])
        print(f'{checkout}: {" ".join(command)}', flush=True)
        log = scratch / f'{name}.log'
        with log.open('w') as output:
            if launcher_logs is not None:
                launcher_logs.append(log)
            proc = subprocess.Popen(command, cwd=checkout, env=env, stdout=output,
                                    stderr=subprocess.STDOUT, start_new_session=True)
        runs.append((proc, env, log))


def cleanup_launcher(proc, env):
    if proc.poll() is None:
        try:
            proc.send_signal(signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=60)
        except subprocess.TimeoutExpired:
            try:
                proc.kill()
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


def run_overlap(scratch, late_binds, second_checkout=None):
    if second_checkout is not None:
        assert ROOT != second_checkout.resolve()
        commits = []
        for checkout in (ROOT, second_checkout):
            assert not subprocess.check_output(['git', 'status', '--porcelain'], cwd=checkout, timeout=15)
            commits.append(subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=checkout,
                                                   text=True, timeout=15).strip())
        assert commits[0] == commits[1], commits
        print(f'Both clean checkouts are at {commits[0]}', flush=True)
    prefix = scratch.name
    label = f'odp.demo.test.sentinel={prefix}'
    runs = []
    try:
        docker('network', 'create', '--label', label, prefix)
        docker('volume', 'create', '--label', label, prefix)
        docker('run', '--detach', '--label', label, '--name', prefix, '--network', prefix,
               '--volume', f'{prefix}:/test', 'node:22-bookworm', 'node', '-e', 'setInterval(() => {}, 1000)')
        plans = [('a', 'kong,home-edge' if late_binds else '', ''), ('b', 'app' if late_binds else '', '')]
        start_runs(scratch, plans, True, runs, second_checkout=second_checkout)
        checked = []
        deadline = time.monotonic() + 2400
        for proc, env, log in runs:
            assert proc.wait(timeout=max(1, deadline - time.monotonic())) == 0, log.read_text()
            output = log.read_text()
            assert 'River revoked World Hangouts.' in output and 'The kept demo passed.' in output, output
            assert output.index('River revoked World Hangouts.') < output.index('The kept demo passed.') < output.index('"Cherry Seed":'), output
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
        print(f'Disjoint loopback publications: {sorted(first[3])} and {sorted(second[3])}', flush=True)
        stop(*first[:3])
        print(f'Removed {first[1]}, its work directory and ownership record. Checking its sibling.', flush=True)
        env, project, work, ports, home_port, output = second
        assert check_ports(project, work, output) == (ports, home_port)
        subprocess.run(['node', str(ROOT / 'demo/kept-check.mjs'), str(Path(work) / 'state'), 'kept', home_port],
                       env={**os.environ, 'NODE_EXTRA_CA_CERTS': f'{work}/tls/ca.pem'}, check=True, timeout=300)
        stop(env, project, work)
        assert not list((scratch / 'tmp').iterdir())
        print(f'Removed {project}, its work directory and ownership record. Shared TMPDIR is empty.', flush=True)
        docker('network', 'inspect', prefix)
        docker('volume', 'inspect', prefix)
    finally:
        with cleanup_actions() as attempt:
            cleanup_runs(attempt, scratch, runs)
            remove_labelled(attempt, label, ('ps', '--all'), ('rm', '--force'))
            remove_labelled(attempt, label, ('network', 'ls'), ('network', 'rm'))
            remove_labelled(attempt, label, ('volume', 'ls'), ('volume', 'rm'))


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
                address = re.escape(f'127.0.0.1:{ports[-1]}')
                assert re.search(
                    rf'^Error response from daemon: .*('
                    rf'Bind for {address} failed: port is already allocated|'
                    rf'listen tcp4 {address}: bind: address already in use|'
                    rf'failed to bind host port {address}/tcp: (?:.*bind: )?address already in use'
                    r')[ \t]*$', output, re.MULTILINE
                ), output
                assert 'A selected loopback port was taken on the final startup attempt.' in output, output
            else:
                assert 'test service failed to start' in output, output
                assert 'A selected loopback port was taken on the final startup attempt.' not in output, output
            assert not (Path(env['XDG_STATE_HOME']) / 'odp-demo/run').exists()
        assert not list((scratch / 'tmp').iterdir()), list((scratch / 'tmp').iterdir())
        markers = list(scratch.glob('odp-two-homes-*-cherry-seed-kong'))
        assert len(markers) == 2
        for marker in markers:
            check_removed(marker.name.removesuffix('-cherry-seed-kong'))
    finally:
        with cleanup_actions() as attempt:
            cleanup_runs(attempt, scratch, runs)


def run_cancellation(scratch, launcher_logs, *, warm_bind=False):
    runs = []
    plans = [('cancel', '', 'cancel'), ('write-fails', '', 'cancel-write-fails'),
             ('before-ready', '', CANCEL_BEFORE_READY)]
    try:
        start_runs(scratch, plans, False, runs, launcher_logs=launcher_logs, warm_bind=warm_bind)
        # Each wrapper has its own release deadline. A sibling's teardown must
        # never delay signaling or releasing a launcher whose wrappers are parked.
        with ThreadPoolExecutor(max_workers=len(plans)) as workers:
            cases = [workers.submit(run_cancellation_case, *run) for run in runs]
            for case in as_completed(cases, timeout=1800):
                case.result()
        assert not list((scratch / 'tmp').iterdir()), 'Cancellation left shared temporary files'
        print('Shared cancellation temporary directory is empty.', flush=True)
    finally:
        with cleanup_actions() as attempt:
            for _, env, _ in runs:
                attempt(cancellation_release(env).touch)
            cleanup_runs(attempt, scratch, runs)


def run_cancellation_case(proc, env, log):
    name = env['DEMO_TEST_RUN']
    failure = env['DEMO_TEST_FAILURE']
    scratch = Path(env['DEMO_TEST_GATE'])
    release = cancellation_release(env)
    state = Path(env['XDG_STATE_HOME'])
    deadline = time.monotonic() + 600
    while not (state / 'odp-demo/run').is_file():
        assert proc.poll() is None and time.monotonic() < deadline, log.read_text()
        time.sleep(0.1)
    project, work = record(state)
    handshake = Path(work) / 'handshake'
    before_ready = failure == CANCEL_BEFORE_READY
    waiting = ([scratch / BEFORE_READY_WAITING] if before_ready
               else [instance_waiting_path(scratch, f'{project}-{slug}') for slug in SLUGS])
    while not all(path.exists() for path in waiting):
        assert proc.poll() is None and time.monotonic() < deadline, log.read_text()
        time.sleep(0.1)
    if before_ready and env.get('DEMO_TEST_WARM_BIND') == '1':
        port = (scratch / 'warm-bind-injected').read_text()
        output = log.read_text()
        assert f'127.0.0.1:{port}: bind: address already in use' in output, output
        assert WARM_RETRY in output, output
        print(f'{name}: recovered from the injected warm-up bind conflict on 127.0.0.1:{port}.', flush=True)
    assert (handshake / 'homes-ready').is_file() != before_ready
    assert not (handshake / 'instances-ready').exists()
    if failure != 'cancel':
        (handshake / 'instances-aborted').mkdir()
        diagnostic = 'Could not write the scenario cancellation marker.'
    else:
        diagnostic = 'The launcher stopped before the instances were ready'
    print(f'{name}: observed {", ".join(path.name for path in waiting)} before SIGTERM.', flush=True)
    proc.send_signal(signal.SIGTERM)
    if before_ready:
        while diagnostic not in log.read_text():
            assert proc.poll() is None and time.monotonic() < deadline, log.read_text()
            time.sleep(0.1)
        print(f'{name}: observed the failed-marker diagnostic before releasing scenario creation.', flush=True)
    release.touch()
    assert proc.wait(timeout=90) == 143, log.read_text()
    output = log.read_text()
    assert diagnostic in output and 'The demo is left running' not in output, output
    if failure != 'cancel':
        assert 'The launcher stopped before the instances were ready' not in output, output
    check_removed(project)
    assert not (state / 'odp-demo/run').exists() and not Path(work).exists()
    print(f'{name}: exit 143, {diagnostic} Owned Docker resources, work and record removed.', flush=True)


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
    assert gate['depends_on']['pg']['condition'] == 'service_healthy'
    assert config['services']['plc']['depends_on']['pg-tcp-ready']['condition'] == 'service_completed_successfully'
    probe_command = gate['command']
    assert probe_command[:5] == ['pg_isready', '-h', 'pg', '-p', '5432']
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
        probe = subprocess.run(['docker', 'exec', name, *probe_command], timeout=10, capture_output=True, text=True)
        assert probe.returncode == 2, (
            f'Expected pg_isready status 2 (no response), got {probe.returncode}: '
            f'{probe.stdout}{probe.stderr}'
        )
        docker('exec', name, 'touch', '/tmp/enable-tcp')
        # Compose config re-escapes dollars for Compose input, whereas exec
        # passes these arguments directly to the shell.
        entrypoint = [arg.replace('$$', '$') for arg in gate['entrypoint']]
        subprocess.run(['docker', 'exec', name, *entrypoint, *probe_command],
                       timeout=75, check=True)
        print('The socket health check passed during initialization; the separate PLC gate passed after TCP opened.')
    finally:
        with cleanup_actions() as attempt:
            remove_labelled(attempt, label, ('ps', '--all'), ('rm', '--force', '--volumes'))
            remove_labelled(attempt, label, ('network', 'ls'), ('network', 'rm'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    cases = parser.add_mutually_exclusive_group()
    cases.add_argument('--negative', action='store_true', help='check unrelated failures and retry exhaustion')
    cases.add_argument('--late-binds', action='store_true', help='inject Docker bind conflicts at all three publisher waves')
    cases.add_argument('--default', action='store_true', help='check the default scripted journey and exit cleanup')
    cases.add_argument('--cancellation', action='store_true', help='check scenario cancellation and failed marker writes')
    cases.add_argument('--tcp-readiness', action='store_true', help='check socket health and the separate PLC TCP readiness gate')
    parser.add_argument('--warm-bind', action='store_true',
                        help='inject a warm-up publication collision during --cancellation on rootless Docker')
    parser.add_argument('--logs', type=Path, help='directory in which to retain launcher logs')
    parser.add_argument('--second-checkout', type=Path, help='checkout to use for the second overlapping launch')
    options = parser.parse_args()
    if options.warm_bind and not options.cancellation:
        parser.error('--warm-bind requires --cancellation')
    scratch = Path(tempfile.mkdtemp(prefix='odp-keep-test-'))
    launcher_logs = []
    try:
        try:
            if options.negative:
                run_negative(scratch)
            elif options.default:
                run_default(scratch)
            elif options.cancellation:
                run_cancellation(scratch, launcher_logs, warm_bind=options.warm_bind)
            elif options.tcp_readiness:
                check_tcp_readiness(scratch)
            else:
                run_overlap(scratch, options.late_binds, options.second_checkout)
        finally:
            if options.logs:
                options.logs.mkdir(parents=True, exist_ok=True)
                logs = launcher_logs if options.cancellation else scratch.glob('*.log')
                for log in logs:
                    shutil.copyfile(log, options.logs / log.name)
    except BaseException:
        print(f'Retained test state and launcher logs at {scratch}', file=sys.stderr)
        raise
    shutil.rmtree(scratch)
    print('Kept demo Docker checks passed.')


if __name__ == '__main__':
    if Path(sys.argv[0]).name == 'flock':
        intercept_flock()
    elif Path(sys.argv[0]).name == 'docker':
        intercept_docker()
    else:
        main()
