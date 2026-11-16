#!/usr/bin/env bash
set -Eeuo pipefail
if curl --silent --fail --max-time 3 http://127.0.0.1:31342/health >/dev/null; then
  exit 0
fi
logger -t odp-authority-health 'Account service failed health check; restarting.'
systemctl restart odp-authority-service.service
sleep 3
if curl --silent --fail --max-time 3 http://127.0.0.1:31342/health >/dev/null; then
  exit 0
fi
logger -p user.err -t odp-authority-health 'Account service is still unavailable after restart.'
exit 1
