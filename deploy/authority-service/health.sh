#!/usr/bin/env bash
set -Eeuo pipefail
# The nightly backup (and the PDS health check) hold this lock while the account service is
# stopped on purpose. Skip quietly then; restarting it mid-backup would let the database be
# archived while written, and would mail a false alarm.
# Only a healthy answer ends the alert incident (a skipped run while the backup holds the lock does not), and
# ending it can never make this check fail.
clear_alert() {
  local alert=/opt/open-dating-protocol-pds/odp-alert.py
  if [[ -x "$alert" ]]; then "$alert" clear odp-authority-health.service >/dev/null 2>&1 || true; fi
}
exec 9>"${ODP_PDS_LOCK:-/run/odp-pds.lock}"
flock -w "${ODP_HEALTH_LOCK_WAIT:-20}" 9 || exit 0
if curl --silent --fail --max-time 3 http://127.0.0.1:31342/health >/dev/null; then
  clear_alert
  exit 0
fi
logger -t odp-authority-health 'Authority service failed its loopback health check; restarting.'
systemctl restart odp-authority-service.service
sleep 3
if curl --silent --fail --max-time 3 http://127.0.0.1:31342/health >/dev/null; then
  clear_alert
  exit 0
fi
logger -p user.err -t odp-authority-health 'Authority service remains unavailable after restart.'
exit 1
