"""Stand-in commands for running the installers' real script text in a temporary directory (Linux only).

Each stand-in appends its name and arguments to $STUB_LOG, so a test can check what was called and in what order.
"""
import os
import stat
import subprocess
from pathlib import Path

# The account the stand-in getent reports once the stand-in useradd has "created" it. As root the test really changes
# the owner of files to 998; otherwise it uses the user running the test, so nothing needs a privilege.
if os.getuid() == 0:
    ACCOUNT_UID, ACCOUNT_GID = 998, 998
else:
    ACCOUNT_UID, ACCOUNT_GID = os.getuid(), os.getgid()


def write_stub(directory, name, body):
    path = Path(directory) / name
    path.write_text('#!/bin/bash\nprintf "%s\\n" "' + name + ' $*" >>"$STUB_LOG"\n' + body, encoding='utf-8')
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return path


def standard_stubs(directory):
    """getent, useradd, chown and the commands an installer calls on docker and systemd."""
    write_stub(directory, 'getent', '''
[[ "$1 $2" == 'passwd odp-pds' && -f "$STUB_STATE/account" ]] || exit 2
cat "$STUB_STATE/account"
''')
    write_stub(directory, 'useradd', f'''
[[ ! -f "$STUB_STATE/useradd-fails" ]] || exit 9
printf 'odp-pds:x:{ACCOUNT_UID}:{ACCOUNT_GID}::/nonexistent:/usr/sbin/nologin\\n' >"$STUB_STATE/account"
''')
    # Real ownership changes only where the test may make them (as root); the numbers are the same either way.
    write_stub(directory, 'chown', '''
[[ "$(id -u)" -ne 0 ]] || exec /usr/bin/chown "$@"
for argument in "$@"; do
  [[ "$argument" != --reference=* ]] || exec /usr/bin/chown "$@"
done
exit 0
''')
    write_stub(directory, 'systemctl', 'exit 0\n')
    write_stub(directory, 'setfacl', 'exit 0\n')
    write_stub(directory, 'id', '[[ "$1" == odp-tls-ask ]] && exit 0\nexec /usr/bin/id "$@"\n')


def run_bash(script, directory, state, extra_env=None, args=()):
    """Runs `script` with bash; `args` are its $1, $2 and so on."""
    env = dict(os.environ)
    env.update({'PATH': f'{directory}:{os.environ["PATH"]}', 'STUB_LOG': str(Path(state) / 'calls.log'),
                'STUB_STATE': str(state)})
    env.update(extra_env or {})
    return subprocess.run(['bash', '-c', script, 'bash', *map(str, args)], env=env, capture_output=True, text=True, check=False)


def log_lines(state):
    path = Path(state) / 'calls.log'
    return path.read_text(encoding='utf-8').splitlines() if path.exists() else []
