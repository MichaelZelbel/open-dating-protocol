"""Run the kept launcher against a single local Docker socket inode."""

import os
import stat
import subprocess
import sys


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True, timeout=30).rstrip('\n')


def main():
    try:
        context = docker('context', 'show')
        endpoint = docker('context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}')
        if not endpoint.startswith('unix:///'):
            raise ValueError('select a local Unix-socket Docker context')
        fd = os.open(endpoint.removeprefix('unix://'), os.O_PATH)
        if not stat.S_ISSOCK(os.fstat(fd).st_mode):
            raise ValueError('the selected Docker endpoint is not a socket')
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f'Could not pin the selected Docker connection: {error}')

    # Compose and other CLI plugins can close inherited descriptors. Refer to the
    # launcher's descriptor instead, which survives exec and outlives its commands.
    os.set_inheritable(fd, True)
    os.environ.pop('DOCKER_CONTEXT', None)
    os.environ.pop('DOCKER_TLS_VERIFY', None)
    os.environ['DOCKER_HOST'] = f'unix:///proc/{os.getpid()}/fd/{fd}'
    os.environ['ODP_DEMO_PINNED_PID'] = str(os.getpid())
    os.execvp('bash', ['bash', *sys.argv[1:]])


if __name__ == '__main__':
    main()
