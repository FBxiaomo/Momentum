#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
host=${1:?IPv4 required}
node -e 'if (!require("net").isIPv4(process.argv[1])) process.exit(1); require("ws")' "$host"
node --check server.cjs
id -u momentum-relay >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin momentum-relay
install -d -o root -g momentum-relay -m 0750 /etc/momentum-relay
install -D -o root -g root -m 0644 server.cjs /opt/momentum-relay/server.cjs
(
  umask 027
  cd /etc/momentum-relay
  if [ ! -e tls.key ] && [ ! -e tls.crt ]; then
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 -sha256 \
      -subj "/CN=$host" -addext "subjectAltName=IP:$host" -keyout tls.key -out tls.crt
  fi
  openssl x509 -in tls.crt -noout -checkip "$host" |grep 'does match'
  if [ ! -e config.json ]; then
    node <<'NODE'
const token = () => require('node:crypto').randomBytes(32).toString('base64url')
require('node:fs').writeFileSync('config.json', JSON.stringify({
  port:443, desktop:token(), phone:token(), key:'/etc/momentum-relay/tls.key',cert:'/etc/momentum-relay/tls.crt'
}),{flag:'wx'})
NODE
  fi
  chown root:momentum-relay tls.key tls.crt config.json
  chmod 0640 tls.key tls.crt config.json
)
install -m 0644 momentum-relay.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable momentum-relay
systemctl restart momentum-relay
sleep 1
systemctl is-active momentum-relay
