#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: PROJECT_ID=<project> $0 <secret-name> <secret-value>" >&2
  exit 2
fi

if [[ -z "${PROJECT_ID:-}" ]]; then
  echo "PROJECT_ID is required." >&2
  exit 2
fi

secret_name="$1"
secret_value="$2"

if gcloud secrets describe "$secret_name" --project "$PROJECT_ID" >/dev/null 2>&1; then
  printf '%s' "$secret_value" | gcloud secrets versions add "$secret_name" \
    --project "$PROJECT_ID" \
    --data-file=-
else
  printf '%s' "$secret_value" | gcloud secrets create "$secret_name" \
    --project "$PROJECT_ID" \
    --replication-policy=automatic \
    --data-file=-
fi
