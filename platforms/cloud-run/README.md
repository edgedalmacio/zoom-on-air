# Zoom On Air — Cloud Run service

Receives Zoom presence webhooks and switches Home Assistant devices to match:
a home switch when you're on a call at home, a coloured work light when you're
on a call at work, and everything off otherwise.

The service handles:

- Zoom webhook URL validation and signature validation
- `user.presence_status_updated` events
- Presence-event dedupe (Firestore, file or memory)
- Home Assistant person-state lookup and light/switch control

## Routes

| Route | Purpose |
|---|---|
| `GET /`, `/health`, `/ready` | Health check |
| `POST $ZOOM_WEBHOOK_PATH` | Zoom webhook (default `/webhook/zoom`) |

Every Zoom request must carry a valid Zoom signature; unsigned or stale
requests get `401`.

## Presence mapping

| Zoom status | Person state `home` | Person state `Work` | Anything else |
|---|---|---|---|
| `In_Meeting`, `Presenting` | home switch on | work light on | all off |
| Any other status (`Available`, `In_Calendar_Event`, `Away`, …) | all off | all off | all off |

## Environment

Required:

| Variable | Notes |
|---|---|
| `ZOOM_WEBHOOK_SECRET` | Zoom event subscription secret token |
| `HOME_ASSISTANT_BASE_URL` | Home Assistant base URL |
| `HOME_ASSISTANT_TOKEN` | Long-lived Home Assistant access token |
| `HOME_ASSISTANT_PERSON_ENTITY` | Person whose location picks the indicator, e.g. `person.your_name` |
| `HOME_SWITCH_ENTITY` | Switch turned on for calls at home, e.g. `switch.your_home_plug` |
| `WORK_LIGHT_ENTITY` | Light turned on for calls at work, e.g. `light.your_work_light` |

With `HOME_ASSISTANT_DRY_RUN=true`, no Home Assistant calls are made and none
of the Home Assistant variables are required.

Optional:

| Variable | Default |
|---|---|
| `ZOOM_WEBHOOK_PATH` | `/webhook/zoom` — use a random path in production |
| `ZOOM_SIGNATURE_TOLERANCE_SECONDS` | `300` |
| `WORK_LIGHT_RGB` | `255,0,0` |
| `WORK_LIGHT_BRIGHTNESS_PCT` | `20` |
| `HOME_ASSISTANT_DRY_RUN` | `false` |
| `HOME_ASSISTANT_DRY_RUN_STATE` | `home` |
| `DEDUP_STORE` | `firestore` when a project ID is present, otherwise `file` |
| `FIRESTORE_PROJECT_ID` | falls back to `GOOGLE_CLOUD_PROJECT` |
| `FIRESTORE_COLLECTION` | `zoom-on-air-dedupe` |
| `DEDUP_FILE_PATH` | `/tmp/zoom-on-air-dedupe.json` |

Use Firestore on Cloud Run if the service may scale beyond one instance. With
`file` or `memory`, deploy with `--max-instances=1`.

## Logging

Each event emits one structured JSON line with `component: "presence-workflow"`
and a `status` of `ok`, `duplicate`, `ignored`, `rejected` or `failed`. A `failed`
event was not applied; `willAcceptRetry` says whether Zoom's retry will be.

`result.action` records which branch ran (`home_on`, `work_on` or `off`). The
person's location is deliberately not logged; the raw state is kept, as
`result.unmatchedLocation`, only when it matched no branch. `duplicate` lines
carry `eventTs` and `previousEventTs`.

```bash
gcloud logging read 'jsonPayload.component="presence-workflow"' \
  --project "$PROJECT_ID" --limit 50
```

## Local run

```bash
npm test

export ZOOM_WEBHOOK_SECRET="..."
export HOME_ASSISTANT_BASE_URL="https://home-assistant.example.com"
export HOME_ASSISTANT_TOKEN="..."
npm start
```

See `.env.example` for all settings. Do not commit real secrets.

Verify a Home Assistant token without changing any devices:

```bash
HOME_ASSISTANT_BASE_URL="https://home-assistant.example.com" \
HOME_ASSISTANT_TOKEN="..." \
HOME_ASSISTANT_PERSON_ENTITY="person.your_name" \
npm run check:home-assistant
```

## Smoke tests

Replay signed synthetic Zoom events against a local or deployed URL:

```bash
ZOOM_SMOKE_URL="https://<service-url>$ZOOM_WEBHOOK_PATH" \
ZOOM_WEBHOOK_SECRET="..." \
npm run smoke:zoom -- --validation          # URL validation only, no device change

ZOOM_SMOKE_URL="https://<service-url>$ZOOM_WEBHOOK_PATH" \
ZOOM_WEBHOOK_SECRET="..." \
npm run smoke:zoom -- --status In_Meeting   # changes real devices unless dry-run
```

## Deploy

Create the secrets once:

```bash
PROJECT_ID=<your-project> ./scripts/put-secret.sh zoom-on-air-zoom-webhook-secret "$ZOOM_WEBHOOK_SECRET"
PROJECT_ID=<your-project> ./scripts/put-secret.sh zoom-on-air-home-assistant-token "$HOME_ASSISTANT_TOKEN"
```

Deploy from this directory. `PROJECT_ID` is required. Defaults: region
`asia-southeast1`, service `zoom-on-air`, collection `zoom-on-air-dedupe`.

The first deploy needs the per-install settings. They are stored on the Cloud
Run service, not in this repo:

```bash
PROJECT_ID=<your-project> \
HOME_ASSISTANT_BASE_URL="https://home-assistant.example.com" \
ZOOM_WEBHOOK_PATH="/webhook/$(uuidgen | tr A-Z a-z)" \
HOME_ASSISTANT_PERSON_ENTITY="person.your_name" \
HOME_SWITCH_ENTITY="switch.your_home_plug" \
WORK_LIGHT_ENTITY="light.your_work_light" \
./scripts/deploy.sh
```

Then point the Zoom app's event subscription at
`https://<service-url>` + `ZOOM_WEBHOOK_PATH`.

Later deploys keep the settings already on the service, so this is enough:

```bash
PROJECT_ID=<your-project> ./scripts/deploy.sh
```

Pass any setting again to change it. The script also grants the service account
access to both secrets and `roles/datastore.user` for Firestore.

## Automatic deploys

[`cloudbuild.yaml`](../../cloudbuild.yaml) runs the tests, builds the image and
updates the existing service. If a test fails, nothing is deployed. Do the first
deploy with `scripts/deploy.sh`; after that, settings and secrets stay on the
service and only the image changes.

Create a Cloud Build trigger with:

- **Event:** push to a branch, `^main$` (not pull requests)
- **Included files:** `platforms/cloud-run/**`, `cloudbuild.yaml`
- **Configuration:** Cloud Build configuration file, `cloudbuild.yaml`
- **Service account roles:** `roles/run.developer`, `roles/artifactregistry.writer`,
  `roles/logging.logWriter`, and `roles/iam.serviceAccountUser` on the account
  that runs the service
