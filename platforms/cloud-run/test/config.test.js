'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadConfig } = require('../src/config');
const { createHomeAssistantClient } = require('../src/app');
const { DryRunHomeAssistantClient } = require('../src/home-assistant');

test('loadConfig enables Home Assistant dry-run mode from env', () => {
  const config = loadConfig({
    HOME_ASSISTANT_DRY_RUN: 'true',
    HOME_ASSISTANT_DRY_RUN_STATE: 'Work',
  });

  assert.equal(config.homeAssistant.dryRun, true);
  assert.equal(config.homeAssistant.dryRunState, 'Work');
});

test('createHomeAssistantClient returns dry-run client when enabled', () => {
  const config = loadConfig({
    HOME_ASSISTANT_DRY_RUN: 'true',
    HOME_ASSISTANT_DRY_RUN_STATE: 'Work',
  });

  const client = createHomeAssistantClient(config);

  assert.ok(client instanceof DryRunHomeAssistantClient);
});

test('loadConfig uses zoom-on-air Firestore collection by default', () => {
  const config = loadConfig({
    GOOGLE_CLOUD_PROJECT: 'example-project',
  });

  assert.equal(config.dedupe.store, 'firestore');
  assert.equal(config.dedupe.firestoreProjectId, 'example-project');
  assert.equal(config.dedupe.firestoreCollection, 'zoom-on-air-dedupe');
});
