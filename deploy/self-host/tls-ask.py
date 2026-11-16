#!/usr/bin/env python3
"""Local Caddy on-demand TLS permission check for a self-hosted PDS."""

import argparse
import re
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


HOST_RE = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
# The exact ten optional fictional example identities, if an operator loaded them.
# Their certificates are needed before their accounts exist, because the PDS can
# only create a did:web account after resolving its published document.
EXAMPLE_LABEL_RE = re.compile(r"demo-(?:0[1-9]|10)")
EXAMPLE_DOCS = Path("/var/lib/open-dating-protocol/examples/did")


def read_hostname(env_path: Path) -> str:
    matches = [
        line.removeprefix("PDS_HOSTNAME=").strip()
        for line in env_path.read_text(encoding="utf-8").splitlines()
        if line.startswith("PDS_HOSTNAME=")
    ]
    if len(matches) != 1 or not HOST_RE.fullmatch(matches[0]):
        raise ValueError("PDS_HOSTNAME is missing or invalid")
    return matches[0]


def is_example_document(label: str, domain: str, documents: Path) -> bool:
    """True only for one of the ten example names whose document this home serves."""
    if not EXAMPLE_LABEL_RE.fullmatch(label):
        return False
    return (documents / domain / "did.json").is_file()


def make_handler(hostname: str, database: Path, documents: Path = EXAMPLE_DOCS):
    class Handler(BaseHTTPRequestHandler):
        def respond(self, allowed: bool):
            self.send_response(200 if allowed else 403)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

        def do_GET(self):
            allowed = False
            try:
                request = urlsplit(self.path)
                query = parse_qs(request.query, keep_blank_values=True, strict_parsing=True)
                if (
                    request.path == "/"
                    and not request.scheme
                    and not request.netloc
                    and not request.fragment
                    and set(query) == {"domain"}
                    and len(query["domain"]) == 1
                ):
                    domain = query["domain"][0]
                    if HOST_RE.fullmatch(domain):
                        if domain == hostname:
                            allowed = True
                        elif domain.endswith("." + hostname):
                            label = domain[: -(len(hostname) + 1)]
                            if label and "." not in label and is_example_document(label, domain, documents):
                                allowed = True
                            elif label and "." not in label:
                                with sqlite3.connect(f"file:{database}?mode=ro", uri=True, timeout=2) as db:
                                    found = db.execute(
                                        'SELECT 1 FROM actor AS a JOIN account AS c ON c.did = a.did '
                                        'WHERE a.handle = ? AND a."takedownRef" IS NULL '
                                        'AND a."deactivatedAt" IS NULL AND a."deleteAfter" IS NULL LIMIT 1',
                                        (domain,),
                                    ).fetchone()
                                allowed = found is not None
            except (OSError, ValueError, sqlite3.Error):
                allowed = False

            self.respond(allowed)

        def do_HEAD(self):
            self.respond(False)

        def do_POST(self):
            self.respond(False)

        def log_message(self, *_args):
            pass

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=Path("/etc/open-dating-protocol/pds.env"))
    parser.add_argument("--hostname-file", type=Path)
    parser.add_argument("--database", type=Path, default=Path("/var/lib/open-dating-protocol/pds/account.sqlite"))
    parser.add_argument("--example-documents", type=Path, default=EXAMPLE_DOCS)
    parser.add_argument("--port", type=int, default=31340)
    args = parser.parse_args()
    hostname = args.hostname_file.read_text(encoding="utf-8").strip() if args.hostname_file else read_hostname(args.env_file)
    if not HOST_RE.fullmatch(hostname):
        raise ValueError("PDS_HOSTNAME is missing or invalid")
    server = ThreadingHTTPServer(("127.0.0.1", args.port),
                                 make_handler(hostname, args.database, args.example_documents))
    server.serve_forever(poll_interval=0.5)


if __name__ == "__main__":
    main()
