#!/usr/bin/env bash
set -Eeuo pipefail
# The nightly backup (and the PDS health check) hold this lock while the account service is
# stopped on purpose. Skip quietly then; restarting it mid-backup would let the database be
# archived while written, and would mail a false alarm.
exec 9>"${ODP_PDS_LOCK:-/run/odp-pds.lock}"
flock -n 9 || exit 0
if curl --silent --fail --max-time 3 http://127.0.0.1:31342/health >/dev/null; then
  rm -f /run/odp-authority-health-alerted
  exit 0
fi
logger -t odp-authority-health 'Authority service failed its loopback health check; restarting.'
systemctl restart odp-authority-service.service
sleep 3
if curl --silent --fail --max-time 3 http://127.0.0.1:31342/health >/dev/null; then
  exit 0
fi
logger -p user.err -t odp-authority-health 'Authority service remains unavailable after restart.'
if [[ ! -e /run/odp-authority-health-alerted ]]; then
  touch /run/odp-authority-health-alerted
  python3 - <<'PY' || true
import smtplib
from email.message import EmailMessage
from pathlib import Path
key = Path('/etc/open-dating-protocol/resend-send-key').read_text().strip()
msg = EmailMessage()
msg['From'] = 'no-reply@mail.opendatingprotocol.com'
msg['To'] = 'support@opendatingprotocol.com'
msg['Subject'] = 'ODP account service needs attention'
msg.set_content('The Open Dating Protocol account service did not recover after a health-check restart on AX41.')
with smtplib.SMTP_SSL('smtp.resend.com', 465, timeout=15) as smtp:
    smtp.login('resend', key)
    smtp.send_message(msg)
PY
fi
exit 1
