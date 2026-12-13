#!/usr/bin/env bash
set -euo pipefail
umask 077
data=/var/lib/badminton-ai/data
db=$data/badminton.sqlite3
test -s "$db"
free_bytes() { df -B1 --output=avail "$1" | tail -1; }

if [[ $# == 1 && $1 == check ]]; then
    df -h "$data"
    du -sh "$data"
    runuser -u badminton-ai -- sqlite3 -readonly "$db" 'SELECT status, count(*) FROM matches GROUP BY status;'
    systemctl is-active --quiet badminton-ai
    systemctl is-active --quiet caddy
    if (( $(free_bytes "$data") < 10 * 1024**3 )); then
        echo "Less than 10 GiB available" >&2
        exit 1
    fi
    exit 0
fi
if [[ $# != 2 || $1 != backup || ! -d $2 ]]; then
    echo "Usage: sudo bash deployment/ops.sh check | backup /mnt/private/backups" >&2
    exit 2
fi

exec 9>/run/lock/badminton-ai-backup.lock
flock -n 9
dest=$(realpath -e -- "$2")
if [[ $(stat -c %d "$data") == "$(stat -c %d "$dest")" ]]; then
    echo "Use a separate mounted backup volume" >&2
    exit 1
fi
if (( $(free_bytes "$dest") < $(du -sb "$data" | cut -f1) + 1024**3 )); then
    echo "Not enough space on backup volume" >&2
    exit 1
fi
systemctl is-active --quiet badminton-ai
cd "$dest"
archive="badminton-$(date -u +%Y%m%dT%H%M%SZ).tar"
test ! -e "$archive"
tmp=$(mktemp .badminton-XXXXXXXX)
restore_service() {
    local rc=$?
    systemctl start badminton-ai || rc=1
    rm -f -- "$tmp" || rc=1
    exit "$rc"
}
trap restore_service EXIT
trap 'exit 1' INT TERM
systemctl stop badminton-ai
test "$(runuser -u badminton-ai -- sqlite3 -readonly "$db" 'PRAGMA quick_check;')" = ok
# tar stores symlinks as links and SQLite integrity does not cover the media.
for path in "$data" "$db" "$data/media" "$data/uploads"; do
    if [[ -L "$path" ]]; then
        echo "Storage symlink would be omitted from this backup. Mount the volume directly." >&2
        exit 1
    fi
done
runuser -u badminton-ai -- sqlite3 -readonly "$db" \
    "SELECT id, CASE WHEN status='preparing' THEN 'original' ELSE 'video.mp4' END FROM matches WHERE status!='error';" |
while IFS='|' read -r mid file; do
    folder="$data/media/$mid"
    if [[ ! -s "$folder/$file" || -L "$folder" || -L "$folder/$file" ]]; then
        echo "Missing, empty or linked match video. Check the media volume before backing up." >&2
        exit 1
    fi
done
tar -C /var/lib/badminton-ai -cf "$tmp" data
mv -- "$tmp" "$archive"
systemctl start badminton-ai
trap - EXIT INT TERM
sha256sum "$archive" > "$archive.sha256"
sha256sum -c "$archive.sha256"
