#!/usr/bin/env bash
# Dedicated Linux host. Run after building the release as an unprivileged user.
set -euo pipefail
cd /opt/badminton-ai
if [[ $EUID != 0 || $# != 1 || ! $1 =~ ^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$ || $1 == *..* ]]; then
    echo "Usage: sudo bash deployment/install.sh club.example.com" >&2
    exit 2
fi
for tool in systemctl systemd-analyze runuser ffmpeg ffprobe sqlite3 curl; do
    command -v "$tool" >/dev/null
done
test -s web/out/index.html
test -x .venv/bin/python
BADMINTON_ALLOWED_HOSTS="$1" /usr/bin/caddy validate --config deployment/Caddyfile --adapter caddyfile

if ! id badminton-ai >/dev/null 2>&1; then
    useradd --system --user-group --home-dir /var/lib/badminton-ai --shell /usr/sbin/nologin badminton-ai
fi
install -d -o badminton-ai -g badminton-ai -m 0700 /var/lib/badminton-ai
for module in server.player_model.pose server.shuttle_model server.coach; do
    runuser -u badminton-ai -- env HOME=/var/lib/badminton-ai .venv/bin/python -B -m "$module"
done

install -d -m 0755 /etc/badminton-ai /etc/systemd/system/caddy.service.d
printf 'BADMINTON_ALLOWED_HOSTS=%s\n' "$1" > /etc/badminton-ai/domain.env
chmod 0644 /etc/badminton-ai/domain.env
install -m 0644 deployment/Caddyfile /etc/badminton-ai/Caddyfile
install -m 0644 deployment/badminton-ai.service /etc/systemd/system/
cat > /etc/systemd/system/caddy.service.d/badminton-ai.conf <<'UNIT'
[Service]
EnvironmentFile=/etc/badminton-ai/domain.env
ExecStart=
ExecStart=/usr/bin/caddy run --config /etc/badminton-ai/Caddyfile --adapter caddyfile
ExecReload=
UNIT
systemctl daemon-reload
systemd-analyze verify badminton-ai.service caddy.service
systemctl enable badminton-ai caddy
systemctl restart badminton-ai
curl -fsS --retry 8 --retry-connrefused --retry-delay 1 --max-time 5 \
    -H "Host: $1" http://127.0.0.1:8037/api/health
systemctl restart caddy
systemctl is-active --quiet badminton-ai
systemctl is-active --quiet caddy
