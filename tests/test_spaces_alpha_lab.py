import os
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class SpacesLabStartupTests(unittest.TestCase):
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
                ["bash", "install/spaces-lab.sh", "start"],
                cwd=ROOT,
                env={
                    **os.environ,
                    "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
                    "ODP_LAB_PORT": "31337",
                    "PG_PROBE_STATE": str(bin_dir / "probe"),
                },
                capture_output=True,
                text=True,
                timeout=10,
            )

        # The stub stops the launcher at the PLC call, before any PDS setup.
        self.assertEqual(result.returncode, 42, result.stderr)
        self.assertIn("PLC launched after TCP readiness", result.stderr)


class SpacesLabNamesTests(unittest.TestCase):
    def test_the_old_script_name_is_a_wrapper_that_gives_the_same_help(self):
        helps = [subprocess.run(["bash", f"install/{name}", "--help"], cwd=ROOT, capture_output=True, text=True, timeout=10)
                 for name in ("spaces-lab.sh", "spaces-alpha-lab.sh")]
        self.assertEqual([done.returncode for done in helps], [0, 0])
        self.assertEqual(helps[0].stdout, helps[1].stdout)
        self.assertIn("synthetic-data development only", helps[0].stdout)
        self.assertIn("Spaces lab", helps[0].stdout)
        self.assertNotIn("alpha", helps[0].stdout.lower())
        self.assertLessEqual(len((ROOT / "install" / "spaces-alpha-lab.sh").read_text().strip().splitlines()), 4)

    def test_the_lab_runs_the_pinned_beta_image_with_the_spaces_migration_explicit(self):
        text = (ROOT / "install" / "spaces-lab.sh").read_text()
        self.assertIn("ghcr.io/bluesky-social/pds@sha256:", text)
        self.assertIn("PDS_SPACES_MIGRATION=enabled", text)

