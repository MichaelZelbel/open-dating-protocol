import importlib.util
import json
import os
import shutil
import stat
import tempfile
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).resolve().parents[1] / "deploy/self-host/make-recovery-key.py"
SPEC = importlib.util.spec_from_file_location("make_recovery_key", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

# Generated with @atproto/crypto Secp256k1Keypair (the code create-recovery-key.mjs uses).
VECTORS = [
    ("ae75e1a514fd961fbb3fef4b222dae4e592129c750359e3b6b75d7fd37d984f4", "did:key:zQ3shiFFBF24J8HhpwU7fz8jSYpEZiB3xg4QopskziEHKWv46"),
    ("219849613a99a6e9a035eec6f5eea6846e7a1a45f94d7864c6457ab417df7e6a", "did:key:zQ3shcw4CCMchH6mtv2NxTWAVmXGTbH2Y8ccHCMsXDr75NVAc"),
    ("c3472e6370ad0852b4fceb97a874d6f850797f2b5215f7833cb8a28f75d142c7", "did:key:zQ3shkaFXGVMHyAQM3Vt4wUmyd5GUBvh4ar1nAW5bLGe8SKQn"),
    ("b8f73c743a736d6a9d74b39335433ade826a0d1b07dca08da7348b6085e67e67", "did:key:zQ3shoHfvM13pYDVCWiVX4iBUBipHFJwsFxc1W22YYMBMBb1S"),
    ("83585bde734bd78095740e66eda23420b7d7fa1f9e994178c6a085762eaa86b3", "did:key:zQ3shug7btXYSSoXDejiEDPvdL5vz5akgHRgDNhiw9yLdtLBY"),
]


@unittest.skipUnless(shutil.which("openssl"), "openssl is required")
class RecoveryKeyTests(unittest.TestCase):
    def test_did_matches_the_atproto_implementation(self):
        for private_hex, expected in VECTORS:
            self.assertEqual(MODULE.did_key(private_hex), expected)

    def test_invalid_private_key_is_refused(self):
        with self.assertRaises(SystemExit):
            MODULE.did_key("00" * 32)
        with self.assertRaises(SystemExit):
            MODULE.did_key("ab" * 31)

    def test_command_writes_a_private_file_and_prints_only_the_public_did(self):
        import subprocess, sys
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "key.json"
            out = subprocess.run([sys.executable, str(MODULE_PATH), str(target)],
                                 capture_output=True, text=True, check=True).stdout.strip()
            saved = json.loads(target.read_text())
            self.assertEqual(out, saved["did"])
            self.assertNotIn(saved["privateKeyHex"], out)
            self.assertEqual(MODULE.did_key(saved["privateKeyHex"]), saved["did"])
            if os.name == "posix":
                self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
            again = subprocess.run([sys.executable, str(MODULE_PATH), str(target)], capture_output=True)
            self.assertNotEqual(again.returncode, 0)


if __name__ == "__main__":
    unittest.main()
