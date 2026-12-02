#!/usr/bin/env bash
set -euo pipefail

# 12 §4.1: Trial data purge helper.
# Lists everything created for a trial id and removes it ONLY when `--yes` is passed.

if [ $# -lt 1 ]; then
  echo "Usage: $0 <trial-id> [--yes]" >&2
  exit 2
fi

TRIAL_ID="$1"
CONFIRM="${2:-}"

TARGETS=(
  ".wingman/${TRIAL_ID}"
  "deploy/dev/local/sources/${TRIAL_ID}.yaml"
  "deploy/dev/local/semantic/${TRIAL_ID}.yaml"
  "deploy/dev/local/semantic/${TRIAL_ID}.draft.yaml"
  "deploy/dev/local/semantic/${TRIAL_ID}.draft-labelled.yaml"
  "evals/local/${TRIAL_ID}"
  "reports/local/${TRIAL_ID}"
  "docs/trials/${TRIAL_ID}/local"
)
DOCKER_VOLUME="wingman-dev_wingman-trial-data"

echo "Trial purge plan for '${TRIAL_ID}':"
for p in "${TARGETS[@]}"; do
  echo "  - path: ${p}"
done
echo "  - docker volume: ${DOCKER_VOLUME}"

if [ "${CONFIRM}" != "--yes" ]; then
  echo ""
  echo "Dry run only. Re-run with '--yes' to delete the items above."
  exit 0
fi

for p in "${TARGETS[@]}"; do
  if [ -e "${p}" ]; then
    rm -rf "${p}"
    echo "removed ${p}"
  fi
done

if command -v docker >/dev/null 2>&1; then
  if docker volume inspect "${DOCKER_VOLUME}" >/dev/null 2>&1; then
    docker volume rm "${DOCKER_VOLUME}" >/dev/null
    echo "removed docker volume ${DOCKER_VOLUME}"
  fi
fi

echo "Purge complete for '${TRIAL_ID}'."
