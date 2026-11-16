#!/usr/bin/env python3
"""Keep the PDS TLS permission rule in Godspeed's generated Caddyfile."""

import argparse
import os
from pathlib import Path
import re
import sys
import tempfile


DEFAULT_FILE = Path("/root/godspeed/.godspeed/integrated-runtime/https/Caddyfile")
DEFAULT_SITE = Path("/etc/caddy/godspeed-addons/open-dating-protocol.caddy")
DEFAULT_SOURCE = Path(__file__).with_name("pds.opendatingprotocol.com.caddy")
ASK = "\ton_demand_tls {\n\t\task http://127.0.0.1:31340/\n\t}\n"
GLOBAL = re.compile(r"\A\{\r?\n(?P<body>.*?)\r?\n\}\r?\n", re.DOTALL)


def updated(content: str) -> str:
    match = GLOBAL.match(content)
    if match is None:
        raise ValueError("Caddyfile does not start with a global options block")
    body = match.group("body")
    if body.strip() == "admin off":
        return "{\n\tadmin off\n" + ASK + "}\n" + content[match.end() :]
    expected = "\tadmin off\n" + ASK.rstrip("\n")
    if body == expected:
        return content
    raise ValueError("Caddy global options block differs from the expected Godspeed layout")


def write_atomic(path: Path, content: str, mode: int) -> None:
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=path.parent, prefix=".odp.", delete=False
        ) as output:
            temporary = Path(output.name)
            output.write(content)
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def apply(caddyfile: Path, site: Path, snippet_source: Path) -> None:
    original = caddyfile.read_text(encoding="utf-8")
    try:
        revised = updated(original)
    except ValueError as error:
        if site.exists():
            os.replace(site, site.with_suffix(".disabled"))
        print(f"Open Dating Protocol Caddy route disabled: {error}", file=sys.stderr)
        return
    if revised != original:
        write_atomic(caddyfile, revised, caddyfile.stat().st_mode & 0o777)
    expected_site = snippet_source.read_text(encoding="utf-8")
    if not site.exists() or site.read_text(encoding="utf-8") != expected_site:
        write_atomic(site, expected_site, 0o644)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, default=DEFAULT_FILE)
    parser.add_argument("--site", type=Path, default=DEFAULT_SITE)
    parser.add_argument("--snippet-source", type=Path, default=DEFAULT_SOURCE)
    args = parser.parse_args()
    apply(args.file, args.site, args.snippet_source)


if __name__ == "__main__":
    main()
