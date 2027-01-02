#!/bin/bash
# Installs or updates Seinhuis TMS as a service on a Raspberry Pi (64-bit).
# Run it as your own user, from any folder: sudo bash server/deploy/install-pi.sh
set -euo pipefail

if [ "$(id -u)" != 0 ] || [ -z "${SUDO_USER:-}" ] || [ "$SUDO_USER" = root ]; then
  echo "Run this with sudo, as the user the server should run as." >&2
  exit 1
fi
APP=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
as_user() { sudo -u "$SUDO_USER" -H "$@"; }
cd "$APP"

echo "== 1/5 Node 24"
if ! /usr/bin/node --version 2>/dev/null | grep -q '^v24\.'; then
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
    gpg --dearmor --yes -o /usr/share/keyrings/nodesource.gpg
  chmod 644 /usr/share/keyrings/nodesource.gpg
  cat > /etc/apt/sources.list.d/nodesource.sources <<SRC
Types: deb
URIs: https://deb.nodesource.com/node_24.x
Suites: nodistro
Components: main
Architectures: $(dpkg --print-architecture)
Signed-By: /usr/share/keyrings/nodesource.gpg
SRC
  printf 'Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 600\n' \
    > /etc/apt/preferences.d/nodejs
  apt-get update
  apt-get install -y nodejs
fi
/usr/bin/node --version

echo "== 2/5 Packages"
# No install scripts: the native parts of bleno and noble are not for Linux, and usocket
# must stay uncompiled: it breaks on Node 24, and dbus-next works without it.
as_user npm ci --ignore-scripts --no-audit --loglevel=error

echo "== 3/5 Web page"
as_user npm run build:web

echo "== 4/5 Bluetooth on"
# A new Pi can have Bluetooth blocked.
/usr/sbin/rfkill unblock bluetooth || true
sleep 2
timeout 10 bluetoothctl power on || echo "Could not switch Bluetooth on; see Seinhuis-TMS/CLAUDE.md."

echo "== 5/5 Service"
sed -e "s|^User=.*|User=$SUDO_USER|" -e "s|^WorkingDirectory=.*|WorkingDirectory=$APP|" \
  server/deploy/seinhuis-tms.service > /etc/systemd/system/seinhuis-tms.service
systemctl daemon-reload
systemctl enable seinhuis-tms
systemctl restart seinhuis-tms
sleep 5
systemctl --no-pager --lines=10 status seinhuis-tms
