#!/usr/bin/env node
'use strict';

const crypto = require('crypto');

const DEFAULT_EVENT_TS = Date.now();

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const url = required(args.url || process.env.ZOOM_SMOKE_URL, 'ZOOM_SMOKE_URL or --url');
  const secret = required(args.secret || process.env.ZOOM_WEBHOOK_SECRET, 'ZOOM_WEBHOOK_SECRET or --secret');
  const rawBody = JSON.stringify(buildPayload(args));
  const timestamp = String(args.timestamp || Math.floor(Date.now() / 1000));
  const signature = calculateZoomSignature(secret, timestamp, rawBody);

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-zm-request-timestamp': timestamp,
      'x-zm-signature': signature,
    },
    body: rawBody,
  });

  const text = await response.text();
  console.log(`POST ${url}`);
  console.log(`HTTP ${response.status}`);
  console.log(text);

  if (response.status >= 300) {
    process.exitCode = 1;
  }
}

function buildPayload(args) {
  if (args.validation || args.event === 'endpoint.url_validation') {
    return {
      event: 'endpoint.url_validation',
      event_ts: Number(args.eventTs || DEFAULT_EVENT_TS),
      payload: {
        plainToken: args.plainToken || 'zoom-on-air-smoke-token',
      },
    };
  }

  return {
    event: args.event || 'user.presence_status_updated',
    event_ts: Number(args.eventTs || DEFAULT_EVENT_TS),
    payload: {
      account_id: args.accountId || 'smoke-account',
      object: {
        id: args.userId || 'smoke-user',
        presence_status: args.status || 'In_Meeting',
      },
    },
  };
}

function calculateZoomSignature(secret, timestamp, rawBody) {
  const message = `v0:${timestamp}:${rawBody}`;
  const digest = crypto.createHmac('sha256', secret).update(message).digest('hex');
  return `v0=${digest}`;
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--validation') {
      args.validation = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument: ${arg}`);
    }

    const key = toCamelCase(arg.slice(2));
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) {
      throw new Error(`Missing value for ${arg}`);
    }
    args[key] = next;
    index += 1;
  }
  return args;
}

function toCamelCase(value) {
  return value.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}

function required(value, label) {
  if (!value) {
    console.error(`Missing ${label}.`);
    process.exit(2);
  }
  return value;
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
