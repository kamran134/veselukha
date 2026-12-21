#!/usr/bin/env bash
# Runs on the server as the forced command of the CI deploy key, so the key can do nothing else.
# Installed as /usr/local/bin/veselukha-deploy (root-owned). Input: the commit SHA as the SSH command
# and "<registry user> <registry token>" on stdin. Puts the previous version back if the new one fails.
set -euo pipefail

DIR=/opt/veselukha
REPO=ghcr.io/kamran134/veselukha
SHA="${SSH_ORIGINAL_COMMAND:-}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "expected a commit SHA" >&2; exit 2; }

exec 9>"/tmp/veselukha-deploy.lock"
flock -w 120 9 || { echo "another deployment is running" >&2; exit 3; }

read -r user token || { echo "expected registry credentials on stdin" >&2; exit 2; }
# A private config keeps the short-lived token away from other projects' registry logins.
DOCKER_CONFIG="$(mktemp -d)"
export DOCKER_CONFIG
trap 'rm -rf "$DOCKER_CONFIG"' EXIT
docker login ghcr.io -u "$user" --password-stdin <<<"$token" >/dev/null 2>&1 || { echo "registry login failed" >&2; exit 4; }

cd "$DIR"
git fetch --quiet origin main
git merge-base --is-ancestor "$SHA" origin/main || { echo "commit is not on main" >&2; exit 2; }
docker pull --quiet "$REPO:$SHA"

previous_sha="$(git rev-parse HEAD)"
previous_image="$(sed -n 's/^IMAGE=//p' deploy/.env)"

start() { # commit, image
  git checkout --quiet --detach "$1"
  sed -i '/^IMAGE=/d' deploy/.env
  echo "IMAGE=$2" >>deploy/.env
  docker compose -f deploy/compose.yml up -d --no-build --quiet-pull
  local port
  port="$(sed -n 's/^WEB_PORT=//p' deploy/.env)"
  for _ in $(seq 30); do
    curl -fs -m 2 "http://127.0.0.1:${port:-3400}/healthz" >/dev/null && return 0
    sleep 1
  done
  return 1
}

if start "$SHA" "$REPO:$SHA"; then
  echo "deployed $SHA"
  # Keep the running and the previous image, drop older ones of this project only.
  docker images "$REPO" --format '{{.Repository}}:{{.Tag}}' | grep -vxF -e "$REPO:$SHA" -e "${previous_image:-none}" | xargs -r docker rmi >/dev/null 2>&1 || true
else
  docker compose -f deploy/compose.yml logs --tail 30 >&2 || true
  echo "new version is unhealthy, restoring $previous_sha" >&2
  start "$previous_sha" "${previous_image:-veselukha:latest}" || echo "restore failed" >&2
  exit 1
fi
