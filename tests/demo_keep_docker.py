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
    return (state / 'odp-demo/run').read_bytes().decode().split('\0')[1:3]


def check_urls(log):
    urls = re.findall(r'^"[^"]+": (http://localhost:\d+)$', log, re.M)
    assert len(urls) == 3, log
    loopback = build_opener(ProxyHandler({}))
    for url in urls:
        with loopback.open(url, timeout=15) as response:
            assert response.status == 200, url
    return {str(url.rsplit(':', 1)[1]) for url in urls}


def check_ports(project, work, log):
    app_ports = check_urls(log)
    envs = [(Path(work) / 'state/cherry-seed' / slug / 'instance.env').read_text() for slug in SLUGS]

    def ports_in(key):
        return {re.search(rf"^{key}='(\d+)'$", env, re.M)[1] for env in envs}

    home_port = re.search(r'https://pds.kept.localhost:(\d+)', log)[1]
    assert ports_in('CS_APP_PORT') == app_ports
    assert ports_in('CS_HOME_PORT') == {home_port}
    expected = app_ports | ports_in('CS_API_PORT') | {home_port}
    published = []
    networks = [f'{project}-home_default', *(f'{project}-{slug}_internal' for slug in SLUGS)]
    assert docker('network', 'inspect', '--format', '{{.Internal}}', *networks).splitlines() == ['true'] * 4
    for name in [f'{project}-home', *(f'{project}-{slug}' for slug in SLUGS)]:
        ids = resources(name, 'ps', '--all')
        for container in json.loads(docker('inspect', *ids)):
            for mappings in (container['NetworkSettings']['Ports'] or {}).values():
                for mapping in mappings or []:
                    assert mapping['HostIp'] == '127.0.0.1', mapping
                    published.append(mapping['HostPort'])
    assert len(published) == 7 and set(published) == expected, published
    return expected, home_port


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


def intercept_docker():
    args = sys.argv[1:]
    waves = os.environ['DEMO_TEST_WAVES'].split(',')
    if args[:1] == ['compose'] and 'up' in args:
        wave = args[-1]
        project = args[args.index('--project-name') + 1]
        kept_instance = project.endswith('-cherry-seed') and any(arg.endswith('/kept-instance.yaml') for arg in args)
        if wave in waves and (kept_instance or wave == 'home-edge'):
            if wave == 'home-edge':
                port = os.environ['KEPT_HOME_PORT']
            else:
                env = Path(args[args.index('--env-file') + 1]).read_text()
                key = 'API' if wave == 'kong' else 'APP'
                port = re.search(rf"^CS_{key}_PORT='(\d+)'$", env, re.M)[1]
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


def start_runs(scratch, plans, overlap, runs):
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
               'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
        log = scratch / f'{name}.log'
        with log.open('w') as output:
            proc = subprocess.Popen([*RUN, '--keep'], env=env, stdout=output,
                                    stderr=subprocess.STDOUT, start_new_session=True)
        runs.append((proc, env, log))


def cleanup_runs(scratch, runs):
    for proc, env, _ in runs:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(timeout=60)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=15)
        if (Path(env['XDG_STATE_HOME']) / 'odp-demo/run').exists():
            subprocess.run([*RUN, '--stop'], env=env, timeout=120, check=True)
    for name in docker('ps', '--all', '--format', '{{.Names}}').splitlines():
        if name.startswith(f'{scratch.name}-odp-two-homes-'):
            docker('rm', '--force', name)


def run_overlap(scratch, late_binds):
    prefix = scratch.name
    docker('network', 'create', prefix)
    docker('volume', 'create', prefix)
    runs = []
    try:
        docker('run', '--detach', '--name', prefix, '--network', prefix, '--volume', f'{prefix}:/test',
               'node:22-bookworm', 'node', '-e', 'setInterval(() => {}, 1000)')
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
        try:
            cleanup_runs(scratch, runs)
        finally:
            docker('rm', '--force', prefix)
            docker('network', 'rm', prefix)
            docker('volume', 'rm', prefix)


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
                assert f'Bind for 127.0.0.1:{ports[-1]} failed: port is already allocated' in output, output
            else:
                assert 'test service failed to start' in output, output
            assert not (Path(env['XDG_STATE_HOME']) / 'odp-demo/run').exists()
        assert not list((scratch / 'tmp').iterdir()), list((scratch / 'tmp').iterdir())
        markers = list(scratch.glob('odp-two-homes-*-cherry-seed-kong'))
        assert len(markers) == 2
        for marker in markers:
            check_removed(marker.name.removesuffix('-cherry-seed-kong'))
    finally:
        cleanup_runs(scratch, runs)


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
        parser.add_argument('--logs', type=Path, help='directory in which to retain launcher logs')
        options = parser.parse_args()
        with tempfile.TemporaryDirectory(prefix='odp-keep-test-') as temp:
            scratch = Path(temp)
            try:
                if options.negative:
                    run_negative(scratch)
                else:
                    run_overlap(scratch, options.late_binds)
            finally:
                if options.logs:
                    options.logs.mkdir(parents=True, exist_ok=True)
                    for log in scratch.glob('*.log'):
                        shutil.copyfile(log, options.logs / log.name)
        print('Kept demo Docker checks passed.')
