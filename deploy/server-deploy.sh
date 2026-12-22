#!/usr/bin/env bash
# Runs on the server as the forced command of the CI deploy key, so the key can do nothing else.
# Installed as /usr/local/bin/veselukha-deploy (root-owned). Input: the commit SHA as the SSH command
# and "<registry user> <registry token>" on stdin.
#
# Blue/green by generation: slots web0-2 are generation A, web3-5 generation B (deploy/compose.yml).
# The new version starts in the generation that is not live; when all its processes are healthy the
# old generation is told to drain (SIGUSR2): it takes no new rooms, finishes the running games and
# exits by itself. nginx needs no change: it skips stopped and draining slots. If the new version
# is unhealthy it is removed and the live generation keeps serving.
set -euo pipefail

DIR=/opt/veselukha
REPO=ghcr.io/kamran134/veselukha
COMPOSE=(docker compose -f deploy/compose.yml)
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
docker pull --quiet "$REPO:$SHA" >/dev/null

env_get() { sed -n "s/^$1=//p" deploy/.env | tail -1; }
env_set() { sed -i "/^$1=/d" deploy/.env; echo "$1=$2" >>deploy/.env; }

shards="$(env_get SHARDS)"; shards="${shards:-3}"
[[ "$shards" =~ ^[1-3]$ ]] || { echo "SHARDS must be 1, 2 or 3" >&2; exit 2; }
live="$(cat deploy/live 2>/dev/null || true)"
if [[ "$live" == A ]]; then target=B; first=3; else target=A; first=0; fi
gen_services() { local f=$1; for i in 0 1 2; do echo "web$((f + i))"; done; }
mapfile -t target_all < <(gen_services "$first")
target_services=("${target_all[@]:0:$shards}")
old_first=$(( first == 0 ? 3 : 0 ))
mapfile -t old_all < <(gen_services "$old_first")

running() { "${COMPOSE[@]}" --profile a --profile b ps -q --status running "$@" 2>/dev/null; }

# The target generation may still be finishing games of the deploy before last: wait, never cut them.
for _ in $(seq 60); do
  [[ -z "$(running "${target_all[@]}")" ]] && break
  sleep 5
done
if [[ -n "$(running "${target_all[@]}")" ]]; then
  echo "the previous version is still finishing games; run the deployment again later" >&2
  exit 5
fi

previous_sha="$(git rev-parse HEAD)"
git checkout --quiet --detach "$SHA"
env_set "IMAGE_$target" "$REPO:$SHA"

"${COMPOSE[@]}" --profile a --profile b rm -fs "${target_all[@]}" >/dev/null 2>&1 || true
"${COMPOSE[@]}" up -d --no-build --quiet-pull "${target_services[@]}"

healthy() {
  local svc port
  for svc in "${target_services[@]}"; do
    port=$((3401 + ${svc#web}))
    curl -fs -m 2 "http://127.0.0.1:$port/healthz" >/dev/null || return 1
  done
}
ok=0
for _ in $(seq 45); do
  if healthy; then ok=1; break; fi
  sleep 1
done
if [[ $ok != 1 ]]; then
  "${COMPOSE[@]}" logs --tail 30 "${target_services[@]}" >&2 || true
  "${COMPOSE[@]}" --profile a --profile b rm -fs "${target_all[@]}" >/dev/null 2>&1 || true
  git checkout --quiet --detach "$previous_sha"
  echo "new version is unhealthy; the running version keeps serving" >&2
  exit 1
fi
echo "$target" >deploy/live
echo "deployed $SHA (generation $target, ${#target_services[@]} processes)"

# Old generation: no restart after it exits, then drain.
for id in $(running "${old_all[@]}"); do
  docker update --restart=no "$id" >/dev/null
  docker kill -s USR2 "$id" >/dev/null
done
# The single-process layout before generations (service "web", port 3400) cannot drain: stop it.
legacy="$(docker ps -aq --filter name='^veselukha-web-1$')"
if [[ -n "$legacy" ]]; then
  docker update --restart=no "$legacy" >/dev/null
  docker stop -t 10 "$legacy" >/dev/null || true
  docker rm "$legacy" >/dev/null || true
fi

# Keep the images of both generations, drop older ones of this project only.
keep_a="$(env_get IMAGE_A)"; keep_b="$(env_get IMAGE_B)"
docker images "$REPO" --format '{{.Repository}}:{{.Tag}}' | grep -vxF -e "${keep_a:-none}" -e "${keep_b:-none}" | xargs -r docker rmi >/dev/null 2>&1 || true
