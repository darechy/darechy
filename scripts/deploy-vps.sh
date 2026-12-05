#!/usr/bin/env bash
# Install as a root-owned SSH forced command on the VPS.
set -Eeuo pipefail

if [[ ! ${SSH_ORIGINAL_COMMAND:-} =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
    echo 'Expected: deploy <commit SHA>' >&2
    exit 2
fi
commit=${BASH_REMATCH[1]}
umask 022

deploy_dir=/srv/darechy/deploy
releases=$deploy_dir/releases
current=$deploy_dir/current
previous=$deploy_dir/previous
domain=darechy.jaraslau.dev
service=darechy-api.service

exec 9>"$deploy_dir/deploy.lock"
flock -w 120 9
old_release=$(readlink -e "$current")
old_previous=$(readlink -e "$previous" || true)
release=$(mktemp -d "$releases/$commit.XXXXXX")
pending_link="$release.link"
switched=false

set_link() {
    ln -s "$1" "$pending_link"
    mv -Tf "$pending_link" "$2"
}

check_portal() {
    local path
    for path in /health /api/services /api/news /; do
        curl --fail --silent --show-error --max-time 3 \
            --resolve "$domain:443:127.0.0.1" "https://$domain$path" >/dev/null || return 1
    done
}

cleanup() {
    local status=$?
    trap - EXIT
    rm -f -- "$pending_link"
    if (( status != 0 )); then
        if "$switched"; then
            echo "Deploy failed. Restoring $old_release." >&2
            if ! set_link "$old_release" "$current" || ! sudo -n /usr/bin/systemctl restart "$service"; then
                echo 'Rollback failed. Inspect the VPS service.' >&2
                exit "$status"
            fi
        fi
        rm -rf -- "$release"
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM

echo "Preparing $commit"
python3 - "$release" 3<&0 <<'PY'
import os
import sys
import tarfile

with os.fdopen(3, "rb") as stream, tarfile.open(fileobj=stream, mode="r|gz") as archive:
    archive.extractall(sys.argv[1], filter="data")
PY
test -s "$release/frontend/dist/index.html"
test -f "$release/backend/app/main.py"
test -d "$release/kb_corpus/curated"

mkdir -p "$release/infra"
ln -s /srv/darechy/data "$release/infra/data"
python3 -m venv "$release/backend/.venv"
"$release/backend/.venv/bin/python" -m pip --disable-pip-version-check install \
    --no-cache-dir --quiet -r "$release/backend/requirements.txt"
chmod 755 "$release"

switched=true
set_link "$release" "$current"
sudo -n /usr/bin/systemctl restart "$service"
for (( attempt = 1; attempt <= 15; attempt++ )); do
    if check_portal; then
        break
    fi
    if (( attempt == 15 )); then
        exit 1
    fi
    sleep 1
done

set_link "$old_release" "$previous"
# Retain the active release and its immediate predecessor.
if [[ $old_previous == "$releases/"* && $old_previous != "$old_release" && $old_previous != "$release" ]]; then
    rm -rf -- "$old_previous" || echo "Could not remove $old_previous" >&2
fi
echo "Deployed $commit"
