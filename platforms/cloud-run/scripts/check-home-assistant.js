#!/usr/bin/env node
'use strict';

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = trimTrailingSlash(required(
    args.baseUrl || process.env.HOME_ASSISTANT_BASE_URL,
    'HOME_ASSISTANT_BASE_URL or --base-url',
  ));
  const token = required(
    args.token || process.env.HOME_ASSISTANT_TOKEN,
    'HOME_ASSISTANT_TOKEN or --token',
  );
  const entity = required(
    args.entity || process.env.HOME_ASSISTANT_PERSON_ENTITY,
    'HOME_ASSISTANT_PERSON_ENTITY or --entity',
  );

  const response = await fetch(`${baseUrl}/api/states/${encodeURIComponent(entity)}`, {
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
  });

  const text = await response.text();
  console.log(`GET ${baseUrl}/api/states/${entity}`);
  console.log(`HTTP ${response.status}`);

  if (!response.ok) {
    console.log(text.slice(0, 500));
    process.exit(1);
  }

  const body = JSON.parse(text);
  console.log(JSON.stringify({
    entity_id: body.entity_id,
    state: body.state,
    last_changed: body.last_changed,
  }, null, 2));
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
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

function trimTrailingSlash(value) {
  return String(value || '').replace(/\/+$/, '');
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
