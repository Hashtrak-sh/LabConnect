#!/usr/bin/env bash
# Brings the server to the latest commit of the branch it is on, with the old containers kept
# running while the new images are built:
#   1. git pull --ff-only          (SKIP_PULL=yes to skip, e.g. for a local change)
#   2. check the free disk space   (below MIN_BUILD_GB, default 10: delete the build cache and
#                                    unused images, and stop if that is still not enough)
#      build the images            (the running containers are untouched; a failed build stops here)
#   3. apply the migrations        (the old code keeps running for these seconds)
#   4. recreate only what changed, then wait for health
#   5. delete dangling images and build cache older than three days
#
# Usage: ./update.sh            build with the cache (only what changed is rebuilt)
#        ./update.sh --fresh    delete the build cache and unused images first, then build from
#                               scratch (slower; frees the most space before the build). Run it
#                               with the stack up: images of stopped services would be deleted
#                               too and downloaded again.
. "$(dirname "$0")/lib.sh"

build_mode=""
[[ $# -le 1 ]] || die "too many arguments. Usage: ./update.sh [--fresh]"
case "${1:-}" in
  "") ;;
  --fresh) build_mode=fresh ;;
  *) die "unknown option '$1'. Usage: ./update.sh [--fresh]" ;;
esac

need_docker
validate_env
take_lock

if [[ "${SKIP_PULL:-no}" == yes ]]; then
  step "git pull skipped (SKIP_PULL=yes)"
else
  step "pulling the branch you are on"
  git -C "$KIT" pull --ff-only
fi
git -C "$KIT" log -1 --format='    now at %h %s' 2>/dev/null || true

# The pull may bring a new lib.sh and a compose file that needs new .env lines (I5-SHR-01 added
# the Garage secrets, and the lib.sh loaded above, from before the pull, did not know them): load
# the pulled lib.sh and check .env again before anything uses the new compose file. Reloading
# resets LOCK_DIR, so the lock taken above is carried over.
held_lock="$LOCK_DIR"
. "$KIT/lib.sh"
LOCK_DIR="$held_lock"
validate_env

ensure_build_space "$build_mode"

step "building the new images while the old containers keep running"
export COMPOSE_PARALLEL_LIMIT=1
dc build

step "applying the migrations"
dc run --rm --no-deps migrate

step "replacing the changed containers"
dc up -d
# The Caddyfile and snippets are bind mounts: a pull that changes only them recreates nothing, so
# load them now. A broken config fails here, with the operator watching, not at the next reboot.
step "reloading the proxy configuration"
dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile

wait_healthy 420

step "cleaning up old images and build cache"
docker image prune -f >/dev/null
docker builder prune -f --filter until=72h >/dev/null

dc ps
echo "Updated. Check it: node check/check.mjs $(envval WEB_ORIGIN)  (DEMO.md, \"Checking it works\")"
