#!/usr/bin/env python3
"""Tell the home's own contact by mail that one of its checks failed.

  odp-alert.py notify UNIT   run by odp-alert@UNIT.service when UNIT fails (OnFailure=)
  odp-alert.py clear UNIT    run by UNIT after a successful run (ExecStartPost=); ends the incident

The mail carries the home's host name, the unit, the time and the journalctl command to run. It never
carries log lines (they can hold member identifiers), a secret or the SMTP address. Settings come from
pds.env: PDS_EMAIL_SMTP_URL, PDS_EMAIL_FROM_ADDRESS, PDS_CONTACT_EMAIL_ADDRESS, PDS_HOSTNAME.

One mail per incident: while the incident marker exists, further failures are silent. A successful run
removes the marker. A check that flaps between good and bad mails at most once an hour. If sending
fails, no marker is written, so the next failure tries again.
"""
import ipaddress
import os
import re
import smtplib
import ssl
import sys
import time
from email.message import EmailMessage
from pathlib import Path
from urllib.parse import unquote, urlsplit

ENV_FILE = Path(os.environ.get('ODP_ALERT_ENV', '/etc/open-dating-protocol/pds.env'))
STATE_DIR = Path(os.environ.get('ODP_ALERT_STATE', '/run/odp-alert'))
MIN_INTERVAL = int(os.environ.get('ODP_ALERT_MIN_INTERVAL', '3600'))
UNIT_PATTERN = re.compile(r'^[A-Za-z0-9:_.@-]{1,100}\.service$')
HOST_PATTERN = re.compile(r'^[A-Za-z0-9.-]{1,253}$')
ADDRESS_PATTERN = re.compile(r'^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$')


class AlertError(Exception):
    """A problem whose message is safe to print (it never holds the SMTP address)."""


def read_env(path):
    # The same plain reading every other program uses for pds.env: KEY=value, split on the first '='.
    values = {}
    for line in path.read_text(encoding='utf-8').splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            values[key.strip()] = value
    return values


def is_loopback(host):
    if host.lower() == 'localhost':
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def deliver(url, message, smtp_cls=smtplib.SMTP, ssl_cls=smtplib.SMTP_SSL):
    parts = urlsplit(url)
    host = parts.hostname or ''
    if parts.scheme not in ('smtp', 'smtps') or not host:
        raise AlertError('PDS_EMAIL_SMTP_URL is not an smtp:// or smtps:// address')
    user = unquote(parts.username) if parts.username else None
    password = unquote(parts.password) if parts.password else None
    context = ssl.create_default_context()
    if parts.scheme == 'smtps':
        client = ssl_cls(host, parts.port or 465, timeout=20, context=context)
    else:
        client = smtp_cls(host, parts.port or 587, timeout=20)
    with client as smtp:
        smtp.ehlo()
        if parts.scheme == 'smtp':
            if smtp.has_extn('starttls'):
                smtp.starttls(context=context)
                smtp.ehlo()
            elif not is_loopback(host):
                # No password and no mail travel unencrypted to a server that is not on this machine.
                raise AlertError('the mail server offers no STARTTLS; nothing was sent')
        if user is not None and password is not None:
            smtp.login(user, password)
        smtp.send_message(message)


def build_message(env, unit, now):
    host = env.get('PDS_HOSTNAME', '').strip()
    contact = env.get('PDS_CONTACT_EMAIL_ADDRESS', '').strip()
    sender = env.get('PDS_EMAIL_FROM_ADDRESS', '').strip() or contact
    if not HOST_PATTERN.match(host):
        raise AlertError('PDS_HOSTNAME is missing or invalid in pds.env')
    if not ADDRESS_PATTERN.match(contact) or not ADDRESS_PATTERN.match(sender):
        raise AlertError('PDS_CONTACT_EMAIL_ADDRESS or PDS_EMAIL_FROM_ADDRESS is missing or invalid in pds.env')
    stamp = time.strftime('%Y-%m-%d %H:%M:%S UTC', time.gmtime(now))
    message = EmailMessage()
    message['From'] = sender
    message['To'] = contact
    message['Subject'] = f'ODP home {host}: {unit} failed'
    message.set_content(
        f'On {host}, {unit} failed at {stamp}.\n\n'
        'To see why, run this on that machine:\n\n'
        f'  sudo journalctl -u {unit} -n 100 --no-pager\n\n'
        'You get one mail for this problem. The next one comes only after the check has succeeded again\n'
        'and then failed again (at most once an hour). This mail holds no log lines on purpose.\n'
    )
    return message


def notify(unit):
    now = int(time.time())
    incident = STATE_DIR / f'{unit}.incident'
    last_mail = STATE_DIR / f'{unit}.last-mail'
    if incident.exists():
        return 0
    try:
        if now - int(last_mail.read_text().strip()) < MIN_INTERVAL:
            return 0
    except (OSError, ValueError):
        pass
    try:
        env = read_env(ENV_FILE)
    except OSError:
        raise AlertError('pds.env could not be read')
    message = build_message(env, unit, now)
    url = env.get('PDS_EMAIL_SMTP_URL', '').strip()
    if not url:
        raise AlertError('PDS_EMAIL_SMTP_URL is empty in pds.env, so no mail can be sent')
    try:
        deliver(url, message)
    except AlertError:
        raise
    except Exception as exc:  # the text of a library error can hold the server address; keep only its kind
        raise AlertError(f'the mail could not be sent ({type(exc).__name__})')
    STATE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    last_mail.write_text(f'{now}\n')
    incident.write_text(f'{now}\n')
    return 0


def clear(unit):
    # Ending an incident must never be the reason a healthy check fails.
    try:
        (STATE_DIR / f'{unit}.incident').unlink()
    except OSError:
        pass
    return 0


def main(argv):
    if len(argv) != 3 or argv[1] not in ('notify', 'clear') or not UNIT_PATTERN.match(argv[2]):
        print('Usage: odp-alert.py notify|clear UNIT.service', file=sys.stderr)
        return 2
    try:
        return notify(argv[2]) if argv[1] == 'notify' else clear(argv[2])
    except AlertError as exc:
        print(f'odp-alert: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv))
