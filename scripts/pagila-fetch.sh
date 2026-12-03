#!/usr/bin/env bash
set -euo pipefail

# 12 §3.1: Fetch Pagila at a pinned commit and verify file hashes.
# Approved at STOP A. Recorded in docs/third-party.md.

PAGILA_REPO="https://github.com/xzilla/pagila.git"
PAGILA_COMMIT="fc7a86771a7ff213597139942f1f57c36125d37d"
SCHEMA_SHA256="e4fb54694cd89feb7604cc3c0d99773b95e57252035e199555a45353b9408caa"
DATA_SHA256="eb0652bfcfc252989e6d4fb2b00a850ab453dc6ba4010c6855e6619dd8391370"

DEST_DIR=".wingman/pagila-src"
mkdir -p .wingman

if [ ! -d "${DEST_DIR}/.git" ]; then
  git clone --quiet "${PAGILA_REPO}" "${DEST_DIR}"
fi

git -C "${DEST_DIR}" fetch --quiet origin
git -C "${DEST_DIR}" checkout --quiet "${PAGILA_COMMIT}"

ACTUAL_SCHEMA=$(sha256sum "${DEST_DIR}/pagila-schema.sql" | awk '{print tolower($1)}')
ACTUAL_DATA=$(sha256sum "${DEST_DIR}/pagila-data.sql" | awk '{print tolower($1)}')

if [ "${ACTUAL_SCHEMA}" != "${SCHEMA_SHA256}" ]; then
  echo "ERROR: pagila-schema.sql sha256 mismatch: expected ${SCHEMA_SHA256}, got ${ACTUAL_SCHEMA}" >&2
  exit 1
fi
if [ "${ACTUAL_DATA}" != "${DATA_SHA256}" ]; then
  echo "ERROR: pagila-data.sql sha256 mismatch: expected ${DATA_SHA256}, got ${ACTUAL_DATA}" >&2
  exit 1
fi

echo "Pagila fetched cleanly at ${PAGILA_COMMIT} (sha256 verified)."
echo "Reminder after loading as superuser:"
echo "  1. ALTER EVENT TRIGGER welcome_message DISABLE;"
echo "  2. Do NOT run make_payment_data_current()."
echo "  3. Run ANALYZE;"
