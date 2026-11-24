#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${PROJECT_ID:-}" ]]; then
  echo "PROJECT_ID is required: PROJECT_ID=<your-project> $0" >&2
  exit 2
fi
REGION="${REGION:-asia-southeast1}"
SERVICE_NAME="${SERVICE_NAME:-zoom-on-air}"
ZOOM_SECRET_NAME="${ZOOM_SECRET_NAME:-zoom-on-air-zoom-webhook-secret}"
HOME_ASSISTANT_TOKEN_SECRET_NAME="${HOME_ASSISTANT_TOKEN_SECRET_NAME:-zoom-on-air-home-assistant-token}"
FIRESTORE_COLLECTION="${FIRESTORE_COLLECTION:-zoom-on-air-dedupe}"
MAX_INSTANCES="${MAX_INSTANCES:-3}"

# Per-install settings live on the Cloud Run service, not in this repo. They are
# required for the first deploy; later deploys keep the values already set on
# the service (--update-env-vars) unless you pass new ones.
SETTINGS=(HOME_ASSISTANT_BASE_URL ZOOM_WEBHOOK_PATH HOME_ASSISTANT_PERSON_ENTITY HOME_SWITCH_ENTITY WORK_LIGHT_ENTITY)

service_exists=false
if gcloud run services describe "$SERVICE_NAME" --project "$PROJECT_ID" --region "$REGION" >/dev/null 2>&1; then
  service_exists=true
fi

env_vars="HOME_ASSISTANT_DRY_RUN=false,DEDUP_STORE=firestore,FIRESTORE_PROJECT_ID=${PROJECT_ID},FIRESTORE_COLLECTION=${FIRESTORE_COLLECTION}"
missing=()
for name in "${SETTINGS[@]}"; do
  if [[ -n "${!name:-}" ]]; then
    env_vars+=",${name}=${!name}"
  elif [[ "$service_exists" == false ]]; then
    missing+=("$name")
  fi
done
if (( ${#missing[@]} )); then
  echo "First deploy of ${SERVICE_NAME}: set ${missing[*]}." >&2
  echo "Use a random ZOOM_WEBHOOK_PATH such as /webhook/\$(uuidgen | tr A-Z a-z)." >&2
  exit 2
fi

gcloud services enable firestore.googleapis.com secretmanager.googleapis.com \
  --project "$PROJECT_ID"

service_account="$(gcloud run services describe "$SERVICE_NAME" \
  --project "$PROJECT_ID" \
  --region "$REGION" \
  --format 'value(spec.template.spec.serviceAccountName)' 2>/dev/null || true)"

if [[ -z "$service_account" ]]; then
  project_number="$(gcloud projects describe "$PROJECT_ID" --format 'value(projectNumber)')"
  service_account="${project_number}-compute@developer.gserviceaccount.com"
fi

for secret_name in "$ZOOM_SECRET_NAME" "$HOME_ASSISTANT_TOKEN_SECRET_NAME"; do
  gcloud secrets add-iam-policy-binding "$secret_name" \
    --project "$PROJECT_ID" \
    --member "serviceAccount:${service_account}" \
    --role roles/secretmanager.secretAccessor >/dev/null
done

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member "serviceAccount:${service_account}" \
  --role roles/datastore.user \
  --condition=None >/dev/null

gcloud run deploy "$SERVICE_NAME" \
  --source . \
  --project "$PROJECT_ID" \
  --region "$REGION" \
  --allow-unauthenticated \
  --max-instances "$MAX_INSTANCES" \
  --update-env-vars "$env_vars" \
  --update-secrets "ZOOM_WEBHOOK_SECRET=${ZOOM_SECRET_NAME}:latest,HOME_ASSISTANT_TOKEN=${HOME_ASSISTANT_TOKEN_SECRET_NAME}:latest"
