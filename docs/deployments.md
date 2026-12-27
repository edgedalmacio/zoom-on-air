# Deployment

`scripts/deploy.sh` sets up the service; pushes to `main` update it through
`cloudbuild.yaml` once a trigger exists. Commands below assume `PROJECT_ID` and
`REGION` are exported in your shell.

Worth knowing about the configuration:

- `HOME_ASSISTANT_DRY_RUN=false` controls real devices
- `DEDUP_STORE=firestore` needs a Firestore database in Native mode
- Per-install settings (`HOME_ASSISTANT_BASE_URL`, `ZOOM_WEBHOOK_PATH`, the three
  entity IDs) are set on the service and intentionally not stored in this repo
- New projects need `roles/cloudbuild.builds.builder` on the default compute
  service account for `--source` builds

The Zoom app's event subscription (Zoom Marketplace → your app → Features →
Access → Event Subscriptions) points at the service URL plus `ZOOM_WEBHOOK_PATH`.
To see both:

```bash
gcloud run services describe zoom-on-air --project "$PROJECT_ID" --region "$REGION" --format=yaml
```

## Operating

Health check (expects `{"status":"ok"}`):

```bash
curl https://<service-url>/health
```

Checks that touch no devices:

- Unsigned `POST` to the webhook path → `401`
- `npm run smoke:zoom -- --validation` → response includes `plainToken` and `encryptedToken`
- `npm run check:home-assistant` → reads the person entity only

Logs:

```bash
gcloud logging read 'jsonPayload.component="presence-workflow"' \
  --project "$PROJECT_ID" --limit 50
```

Deploy (from `platforms/cloud-run`; settings already on the service are kept):

```bash
./scripts/deploy.sh
```

Roll back to a previous revision:

```bash
gcloud run revisions list --service zoom-on-air --project "$PROJECT_ID" --region "$REGION"
gcloud run services update-traffic zoom-on-air --project "$PROJECT_ID" --region "$REGION" \
  --to-revisions <previous-revision>=100
```

A rollback pins traffic to that revision, so later deploys do not go live until
you unpin it:

```bash
gcloud run services update-traffic zoom-on-air --project "$PROJECT_ID" --region "$REGION" --to-latest
```

## Behaviour notes

- **Work light colour.** The work light only applies a colour on an
  `off` → `on` transition; colour writes while it is on can leave it white
  while Home Assistant still reports the old colour. The service skips the
  light when it is already correct and otherwise power-cycles it.
- **`In_Calendar_Event` counts as off-call.** Zoom sends it, not `Available`,
  when a call ends into a calendar block, so it turns outputs off. Accepted
  risk: a spurious mid-call `In_Calendar_Event` can blink the light off until
  the next `In_Meeting`/`Presenting` event.
- **Dedupe.** The latest Zoom `event_ts` is stored in Firestore with a
  compare-and-set write, so a late or concurrent older event cannot override a
  newer one. If Home Assistant cannot be reached, the event is released again so
  that Zoom's retry, about five minutes later, is applied instead of dropped.
