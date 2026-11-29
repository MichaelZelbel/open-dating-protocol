import os
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class SpacesAlphaStartupTests(unittest.TestCase):
    def test_fresh_start_waits_for_postgres_tcp_before_launching_plc(self):
        with tempfile.TemporaryDirectory() as temp:
            bin_dir = Path(temp)
            docker = bin_dir / "docker"
            docker.write_text(
                """#!/usr/bin/env bash
case "$1 $2" in
  'volume inspect'|'network inspect'|"inspect "*) exit 1 ;;
  'exec odp-spaces-alpha-safe-pg')
    # The temporary server is already accepting connections on its socket.
    [[ "$*" == *' -h '* ]] || exit 0
    [[ "$*" == *' -h odp-spaces-alpha-safe-pg -p 5432 '* ]] || exit 2
    if [[ ! -f "$PG_PROBE_STATE" ]]; then
      touch "$PG_PROBE_STATE"
      exit 2
    fi
    touch "$PG_PROBE_STATE.ready"
    ;;
  'run --detach')
    if [[ "$*" == *' --name odp-spaces-alpha-safe-plc '* ]]; then
      [[ -f "$PG_PROBE_STATE.ready" ]] && echo 'PLC launched after TCP readiness' >&2
      exit 42
    fi
    ;;
esac
""",
                encoding="utf-8",
            )
            docker.chmod(0o755)
            sleep = bin_dir / "sleep"
            sleep.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            sleep.chmod(0o755)
            result = subprocess.run(
                ["bash", "install/spaces-alpha-lab.sh", "start"],
                cwd=ROOT,
                env={
                    **os.environ,
                    "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
                    "ODP_ALPHA_PORT": "31337",
                    "PG_PROBE_STATE": str(bin_dir / "probe"),
                },
                capture_output=True,
                text=True,
                timeout=10,
            )

        # The stub stops the launcher at the PLC call, before any PDS setup.
        self.assertEqual(result.returncode, 42, result.stderr)
        self.assertIn("PLC launched after TCP readiness", result.stderr)
