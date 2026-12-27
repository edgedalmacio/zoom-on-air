# Zoom On Air

An automatic "on air" light for Zoom calls.

When you join a Zoom meeting, a light near you turns on so people around you
know you're on a call. When the call ends, it turns off. It works at home and
at the office: Home Assistant knows where you are, so the right light comes on
in the right place.

## How it works

```text
┌──────┐  presence webhook   ┌─────────────────────┐   REST API   ┌────────────────┐
│ Zoom │ ──────────────────▶ │ Cloud Run service   │ ───────────▶ │ Home Assistant │
└──────┘  "In_Meeting"       │ verify · dedupe ·   │              │ switch / light │
                             │ decide              │              └────────────────┘
                             └─────────────────────┘
```

1. Zoom sends a webhook whenever your presence status changes.
2. The service checks the request's Zoom signature and drops duplicate or
   out-of-order events.
3. On a call, it asks Home Assistant where you are and turns on the indicator
   for that place. Otherwise it turns everything off.

| Zoom status | You're `home` | You're at `Work` | Anywhere else |
|---|---|---|---|
| `In_Meeting`, `Presenting` | Home switch on | Work light on (in your chosen colour) | Everything off |
| Anything else (`Available`, `In_Calendar_Event`, `Away`, …) | Everything off | Everything off | Everything off |

## Alternatives

[ha-zoom-automation](https://github.com/raman325/ha-zoom-automation) is a Home
Assistant integration that also reacts to Zoom presence. **If you want the
simplest setup, start there:** it runs inside Home Assistant and needs no cloud
service.

| | Zoom On Air | ha-zoom-automation |
|---|---|---|
| Runs on | Google Cloud Run | Home Assistant |
| Choosing a light by location | Built in | Write your own automation |
| Zoom events | Presence only | Any you subscribe to |
| Zoom setup | Webhook secret | OAuth app and sign-in |
| Late or out-of-order events | Ignored, using Zoom's event time | Corrected by polling Zoom, where the account allows it |

This project suits you if you want the logic tested and deployed outside Home
Assistant.

## What you need

- **A Zoom Marketplace app** with an event subscription for
  `user.presence_status_updated`, and its secret token.
- **Home Assistant** reachable from the internet (for example via Nabu Casa or
  a reverse proxy), with:
  - a long-lived access token
  - a `person` entity with location tracking, plus a zone named exactly
    `Work` (the person's state reads `home` or `Work`)
  - a switch for the home indicator (e.g. a smart plug with a lamp)
  - a colour light for the work indicator
- **A Google Cloud project** with billing enabled, for Cloud Run, Firestore
  and Secret Manager. Typical personal use stays within the free tiers.

## Getting started

```bash
cd platforms/cloud-run
npm test
```

Setup, configuration, local runs, smoke tests and deploy steps are in
[`platforms/cloud-run/README.md`](platforms/cloud-run/README.md). In short:
store the two secrets in Secret Manager, run `scripts/deploy.sh` once with your
Home Assistant URL, entity IDs and a random webhook path, then point the Zoom
app's event subscription at the service.

## Security

- Every Zoom request must carry a valid Zoom signature; unsigned or stale
  requests are rejected with `401`.
- Secrets (the Zoom webhook secret and the Home Assistant token) live in Secret
  Manager, never in this repo.
- Per-install settings, including the webhook path, are set on the Cloud Run
  service rather than committed here.
- Logs record which action ran, not your location.

## Repository layout

| Path | Contents |
|---|---|
| `platforms/cloud-run` | The service, its tests and deploy scripts |
| `cloudbuild.yaml` | Tests, builds and deploys on each push to `main` |
| `docs/deployments.md` | Operating notes: checks, logs, rollback and behaviour |

## Disclaimer

Not affiliated with or endorsed by Zoom.

## License

[MIT](LICENSE)
