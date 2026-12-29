#!/usr/bin/env python3
"""Check everything an ODP home needs from outside the server, before installing.

Reports every missing item at once, in words an operator can act on:
  * DNS records for the PDS name, its wildcard and the accounts name
  * the SMTP sender (connects and signs in; never sends a message)
  * each trusted partner's HTTPS origin and adult-verification endpoint

The SMTP address is read from the ODP_SMTP_URL environment variable, never from the command line.

Exit 0 when nothing blocks the install, 1 when something does. Warnings never
block. Nothing is installed or changed on this machine.
"""

import argparse
import ipaddress
import json
import os
import re
import secrets
import smtplib
import socket
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request


def local_addresses(family):
    found = set()
    try:
        flag = '-4' if family == socket.AF_INET else '-6'
        out = subprocess.run(['ip', flag, '-o', 'addr', 'show', 'scope', 'global'],
                             capture_output=True, text=True, timeout=5).stdout
        for line in out.splitlines():
            match = re.search(r'inet6? ([0-9a-f.:]+)/', line)
            if match:
                found.add(match.group(1))
    except (OSError, subprocess.SubprocessError):
        pass
    return found


def public_ipv4():
    for url in ('https://api.ipify.org', 'https://ifconfig.me/ip'):
        try:
            with urllib.request.urlopen(url, timeout=6) as reply:
                text = reply.read().decode().strip()
            if re.fullmatch(r'\d{1,3}(\.\d{1,3}){3}', text):
                return text
        except (OSError, ValueError):
            continue
    return None


def resolve(host, family):
    try:
        return sorted({item[4][0] for item in socket.getaddrinfo(host, None, family)})
    except socket.gaierror:
        return []


def check_dns(pds, accounts, server_ips, problems, notes):
    v4 = set(server_ips) | local_addresses(socket.AF_INET)
    shown = None
    if not server_ips:
        shown = public_ipv4()
        if shown:
            v4.add(shown)
    target = (server_ips[0] if server_ips else shown) or '<this server\'s public IP>'
    probe = f'odp-dns-check-{secrets.token_hex(4)}.{pds}'
    wanted = [(pds, pds, f'A {pds}'),
              (probe, f'*.{pds}', f'A *.{pds} (wildcard; account handles live under it)'),
              (accounts, accounts, f'A {accounts}')]
    for name, shown_name, record in wanted:
        found = resolve(name, socket.AF_INET)
        if not found:
            problems.append(f'DNS: no record for {shown_name}. Add: {record} -> {target}')
        elif not (set(found) & v4):
            problems.append(f'DNS: {shown_name} points to {", ".join(found)}, not to this server '
                            f'({target}). Change: {record} -> {target}')
        else:
            notes.append(f'DNS ok: {shown_name} -> {", ".join(found)}')
        v6 = resolve(name, socket.AF_INET6)
        if v6 and not (set(v6) & (local_addresses(socket.AF_INET6) | set(server_ips))):
            problems.append(f'DNS: {shown_name} has an AAAA (IPv6) record {", ".join(v6)} that is not this '
                            'server. Remove it or point it here, or HTTPS certificates will fail.')


def spf_note(domain, warnings):
    try:
        out = subprocess.run(['dig', '+short', '+time=3', '+tries=1', 'TXT', domain],
                             capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return
    if 'v=spf1' not in out:
        warnings.append(f'Mail: {domain} has no SPF record, so reset and invitation mail may land in '
                        'spam. Add the SPF record your mail provider documents.')


def is_loopback(host):
    if host.lower() == 'localhost':
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def check_smtp(url, email_from, problems, notes, warnings):
    # A character such as / # ? or [ in the password ends the address early. What Python says about it repeats a part of
    # the password, so it is never shown.
    try:
        parsed = urllib.parse.urlparse(url)
        host, port = parsed.hostname, parsed.port
        readable = '@' not in parsed.path + parsed.query + parsed.fragment
    except ValueError:
        readable = False
    if not readable:
        problems.append('Mail: the SMTP address cannot be read. Write special characters in the user name and the password '
                        'URL-encoded, for example %2F for /, %23 for #, %3F for ?, %40 for @ and %25 for %. '
                        'The form is smtps://user:password@host:465/.')
        return
    if not host:
        problems.append('Mail: the SMTP address has no host name.')
        return
    secure = parsed.scheme == 'smtps'
    port = port or (465 if secure else 587)
    user = urllib.parse.unquote(parsed.username or '')
    password = urllib.parse.unquote(parsed.password or '')
    try:
        if secure:
            client = smtplib.SMTP_SSL(host, port, timeout=15, context=ssl.create_default_context())
        else:
            client = smtplib.SMTP(host, port, timeout=15)
        with client:
            client.ehlo()
            if not secure and client.has_extn('starttls'):
                client.starttls(context=ssl.create_default_context())
                client.ehlo()
            elif not secure and user and not is_loopback(host):
                # Never sign in over a plain connection: the password would travel unencrypted. Only a mail
                # relay on this same machine may skip TLS.
                problems.append(f'Mail: {host}:{port} does not offer STARTTLS, so signing in would send the SMTP '
                                'password unencrypted. It was not tried. Use an smtps:// address or a server '
                                'with STARTTLS.')
                return
            if user:
                client.login(user, password)
        notes.append(f'Mail ok: connected to {host}:{port}' + (' and signed in' if user else ''))
    except smtplib.SMTPAuthenticationError as error:
        problems.append(f'Mail: {host}:{port} refused the user name or password ({error.smtp_code}). '
                        'Check the SMTP credentials with your mail provider.')
    except (OSError, smtplib.SMTPException, ssl.SSLError) as error:
        problems.append(f'Mail: cannot use {host}:{port} ({error}). Check the host, port, and that this '
                        'server is allowed to send mail (many hosts block outgoing port 25/465 until asked).')
    sender = email_from.rsplit('@', 1)[-1]
    spf_note(sender, warnings)


def check_partner(name, partner, problems, notes):
    origin = partner.get('origin', '')
    host = urllib.parse.urlparse(origin).hostname
    if not host or not resolve(host, socket.AF_INET) + resolve(host, socket.AF_INET6):
        problems.append(f'Partner {name}: the app address {origin} does not resolve in DNS.')
        return
    if partner.get('type') != 'http-adult':
        notes.append(f'Partner {name}: origin resolves ({partner.get("type")} adapter is checked by the service)')
        return
    verify = partner['verifyUrl']
    vhost = urllib.parse.urlparse(verify).hostname
    if not vhost or not resolve(vhost, socket.AF_INET) + resolve(vhost, socket.AF_INET6):
        problems.append(f'Partner {name}: the age-check address {verify} does not resolve in DNS.')
        return
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    opener = urllib.request.build_opener(NoRedirect)
    request = urllib.request.Request(verify, data=b'', method='POST', headers={
        'Authorization': 'Bearer odp-installer-probe-not-a-real-token',
        'X-ODP-Partner-Key': partner.get('secret', ''),
    })
    try:
        with opener.open(request, timeout=15) as reply:
            status = reply.status
    except urllib.error.HTTPError as error:
        status = error.code
    except (OSError, ssl.SSLError) as error:
        problems.append(f'Partner {name}: cannot reach the age-check endpoint {verify} over HTTPS ({error}). '
                        'It needs a valid public certificate and a running server.')
        return
    if 200 <= status < 300:
        problems.append(f'Partner {name}: the age-check endpoint {verify} accepted a made-up login token. '
                        'It must answer 401 or 403 for tokens it does not know.')
    elif status in (400, 401, 403, 422):
        notes.append(f'Partner {name}: age-check endpoint reachable and rejects unknown tokens (HTTP {status})')
    elif 300 <= status < 400:
        problems.append(f'Partner {name}: {verify} redirects (HTTP {status}). Give the final HTTPS address '
                        'of the endpoint; the partner key is never sent to a redirect target.')
    elif status in (404, 405):
        problems.append(f'Partner {name}: {verify} answered HTTP {status}. The app must serve an HTTPS POST '
                        'endpoint there that returns subject, age, emailConfirmed, adultConfirmed and consent.')
    else:
        problems.append(f'Partner {name}: the age-check endpoint {verify} answered HTTP {status}. '
                        'It must be up and answer 401 or 403 to unknown tokens.')


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--pds-host', required=True)
    parser.add_argument('--accounts-host', required=True)
    parser.add_argument('--email-from', required=True)
    parser.add_argument('--partners-file', required=True)
    parser.add_argument('--server-ip', action='append', default=[])
    parser.add_argument('--skip-dns', action='store_true')
    parser.add_argument('--skip-smtp', action='store_true')
    parser.add_argument('--skip-partners', action='store_true')
    args = parser.parse_args()
    smtp_url = os.environ.get('ODP_SMTP_URL', '')  # not in argv: it carries the password
    problems, notes, warnings = [], [], []
    if not args.skip_dns:
        check_dns(args.pds_host, args.accounts_host, args.server_ip, problems, notes)
    if not args.skip_smtp:
        check_smtp(smtp_url, args.email_from, problems, notes, warnings)
    if not args.skip_partners:
        with open(args.partners_file, encoding='utf-8') as handle:
            for name, partner in json.load(handle).items():
                check_partner(name, partner, problems, notes)
    for line in notes:
        print('  ok       ' + line)
    for line in warnings:
        print('  warning  ' + line)
    for line in problems:
        print('  MISSING  ' + line)
    if problems:
        print(f'{len(problems)} thing(s) outside this server still need to be set up.')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
