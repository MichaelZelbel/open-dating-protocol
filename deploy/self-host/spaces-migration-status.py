#!/usr/bin/env python3
"""Report the beta PDS's Spaces migration from its /xrpc/_health answer (read on stdin).

The beta PDS prepares every account for Spaces in the background: it creates an encryption key and publishes it to the
account's DID document. Its health answer carries the progress as "spacesMigration". This prints one line and exits 1
when any step is failing (the PDS retries on its own, but a home that cannot publish keys needs its operator).
It prints nothing and exits 0 when the answer has no migration report (setting "complete", or an older PDS).
"""
import json
import sys


def summarize(health):
    migration = health.get("spacesMigration")
    if not isinstance(migration, dict):
        return None, True
    counts = {name: migration.get(name, 0) for name in
              ("total", "storesMigrated", "keysPublished", "unpublishable", "deactivated", "failing", "sweepFailing")}
    line = ("Spaces migration: {storesMigrated} of {total} accounts prepared, {keysPublished} keys published, "
            "{unpublishable} unpublishable, {deactivated} deactivated, {failing} failing").format(**counts)
    if migration.get("publisher"):
        line += f" (publisher {migration['publisher']})"
    return line, not (isinstance(counts["failing"], int) and counts["failing"] > 0)


def main():
    try:
        health = json.load(sys.stdin)
    except ValueError:
        print("The PDS health answer is not JSON.", file=sys.stderr)
        return 1
    line, healthy = summarize(health if isinstance(health, dict) else {})
    if line is None:
        return 0
    print(line, file=sys.stdout if healthy else sys.stderr)
    return 0 if healthy else 1


if __name__ == "__main__":
    sys.exit(main())
