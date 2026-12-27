'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createApp, logSafeResult } = require('../src/app');
const { MemoryDedupeStore } = require('../src/dedupe');
const { RecordingHomeAssistantClient } = require('../src/home-assistant');
const { calculateUrlValidationToken, calculateZoomSignature } = require('../src/zoom');

function baseConfig() {
  return {
    zoom: {
      secret: 'secret',
      signatureToleranceSeconds: 0,
    },
    dedupe: {
      store: 'memory',
      key: 'presence-status',
    },
    homeAssistant: {},
  };
}

function signedZoomRequest(body) {
  const rawBody = JSON.stringify(body);
  const timestamp = '1779277945';
  return {
    headers: {
      'x-zm-request-timestamp': timestamp,
      'x-zm-signature': calculateZoomSignature('secret', timestamp, rawBody),
    },
    rawBody,
    body,
  };
}

test('Zoom in-meeting event turns on home switch when the user is home', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('home');
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log() {} },
  });

  const response = await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'In_Meeting' } },
  }));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(homeAssistant.actions, [['getPersonState'], ['homeOn']]);
});

test('Zoom presenting event turns on work light when the user is at Work', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('Work');
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log() {} },
  });

  const response = await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'Presenting' } },
  }));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(homeAssistant.actions, [['getPersonState'], ['workOn']]);
});

test('Zoom available event turns all outputs off', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('home');
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log() {} },
  });

  const response = await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'Available' } },
  }));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(homeAssistant.actions, [['homeOff'], ['workOff']]);
});

// In_Calendar_Event means "not on a call, but something is on the calendar" --
// the same "not in a meeting" family as Available, just with calendar context
// attached. It must turn outputs off like any other non-call status, otherwise
// a call that ends into a back-to-back calendar block leaves the light on
// indefinitely, since Zoom never sends a subsequent Available.
test('Zoom in-calendar-event status turns all outputs off', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('Work');
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log() {} },
  });

  const response = await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'In_Calendar_Event' } },
  }));

  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).status, 'ok');
  assert.deepEqual(homeAssistant.actions, [['homeOff'], ['workOff']]);
});

test('Zoom in-calendar-event status ends an active meeting indicator', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('Work');
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log() {} },
  });

  for (const [eventTs, presenceStatus] of [[10, 'In_Meeting'], [11, 'In_Calendar_Event']]) {
    await app.handleZoomRequest(signedZoomRequest({
      event: 'user.presence_status_updated',
      event_ts: eventTs,
      payload: { object: { presence_status: presenceStatus } },
    }));
  }

  // The work light is turned on by In_Meeting and turned off by In_Calendar_Event.
  assert.deepEqual(homeAssistant.actions, [
    ['getPersonState'], ['workOn'],
    ['homeOff'], ['workOff'],
  ]);
});

test('Zoom in-meeting event turns all outputs off for unknown locations', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('not_home');
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log() {} },
  });

  const response = await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'In_Meeting' } },
  }));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(homeAssistant.actions, [['getPersonState'], ['homeOff'], ['workOff']]);
});

test('Zoom URL validation returns challenge response', async () => {
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant: new RecordingHomeAssistantClient('home'),
  });

  const response = await app.handleZoomRequest(signedZoomRequest({
    event: 'endpoint.url_validation',
    event_ts: 10,
    payload: { plainToken: 'plain-token' },
  }));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    plainToken: 'plain-token',
    encryptedToken: calculateUrlValidationToken('secret', 'plain-token'),
  });
});

test('unknown Zoom events are acknowledged and ignored', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('home');
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log() {} },
  });

  const response = await app.handleZoomRequest(signedZoomRequest({
    event: 'account.updated',
    event_ts: 10,
    payload: {},
  }));

  assert.equal(response.statusCode, 200);
  assert.match(response.body, /ignored/);
  assert.deepEqual(homeAssistant.actions, []);
});

test('duplicate Zoom event is skipped', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('home');
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log() {} },
  });

  await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'In_Meeting' } },
  }));
  const response = await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'In_Meeting' } },
  }));

  assert.equal(response.statusCode, 200);
  assert.match(response.body, /duplicate/);
  assert.deepEqual(homeAssistant.actions, [['getPersonState'], ['homeOn']]);
});

test('Zoom presence event logs the branch that ran without the person state', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('home');
  const logs = [];
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log: (line) => logs.push(JSON.parse(line)) },
  });

  await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'Presenting' } },
  }));

  assert.equal(logs.length, 1);
  assert.equal(logs[0].component, 'presence-workflow');
  assert.equal(logs[0].source, 'zoom');
  assert.equal(logs[0].status, 'ok');
  assert.equal(logs[0].presenceStatus, 'Presenting');
  assert.equal(logs[0].eventTs, 10);
  assert.deepEqual(logs[0].result, { action: 'home_on' });
  assert.equal('location' in logs[0].result, false);
});

test('Zoom duplicate event is logged with the timestamp that suppressed it', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('Work');
  const logs = [];
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log: (line) => logs.push(JSON.parse(line)) },
  });

  await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'In_Meeting' } },
  }));
  await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'Presenting' } },
  }));

  assert.equal(logs.length, 2);
  assert.equal(logs[1].status, 'duplicate');
  assert.equal(logs[1].eventTs, 10);
  assert.equal(logs[1].previousEventTs, 10);
  assert.equal(logs[1].presenceStatus, 'Presenting');
  assert.equal(logs[1].dedupeKey, 'presence-status');
});

test('Zoom log keeps the person state when it matched no branch', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('not_home');
  const logs = [];
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log: (line) => logs.push(JSON.parse(line)) },
  });

  await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'In_Meeting' } },
  }));

  assert.deepEqual(logs[0].result, { action: 'off', unmatchedLocation: 'not_home' });
});

test('Zoom signature rejection is logged', async () => {
  const logs = [];
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant: new RecordingHomeAssistantClient('home'),
    logger: { log: (line) => logs.push(JSON.parse(line)) },
  });

  const response = await app.handleZoomRequest({
    headers: { 'x-zm-request-timestamp': '1779277945', 'x-zm-signature': 'v0=bogus' },
    rawBody: '{"event":"user.presence_status_updated"}',
    body: { event: 'user.presence_status_updated' },
  });

  assert.equal(response.statusCode, 401);
  assert.equal(logs[0].source, 'zoom');
  assert.equal(logs[0].status, 'rejected');
});

test('logSafeResult drops the person state on a matched branch', () => {
  assert.deepEqual(logSafeResult({ location: 'Work', action: 'work_on' }), { action: 'work_on' });
  assert.deepEqual(logSafeResult({ action: 'off' }), { action: 'off' });
  assert.deepEqual(
    logSafeResult({ location: 'not_home', action: 'off' }),
    { action: 'off', unmatchedLocation: 'not_home' },
  );
});

test('logSafeResult reports whether the work light was actually commanded', () => {
  assert.deepEqual(
    logSafeResult({ location: 'Work', action: 'work_on', skipped: false }),
    { action: 'work_on', skipped: false },
  );
  assert.deepEqual(
    logSafeResult({ location: 'Work', action: 'work_on', skipped: true }),
    { action: 'work_on', skipped: true },
  );
});

test('Zoom meeting status logs that the work light was commanded', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('Work');
  const logs = [];
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log(line) { logs.push(JSON.parse(line)); } },
  });

  await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'In_Meeting' } },
  }));

  assert.deepEqual(logs[0].result, { action: 'work_on', skipped: false });
});

// Without this field a real colour change and a no-op are indistinguishable in
// the logs, which is what made the white work light impossible to see.
test('Zoom meeting status logs that an already-correct work light was skipped', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('Work');
  homeAssistant.workOn = async () => {
    homeAssistant.actions.push(['workOn']);
    return { skipped: true };
  };
  const logs = [];
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log(line) { logs.push(JSON.parse(line)); } },
  });

  await app.handleZoomRequest(signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: 10,
    payload: { object: { presence_status: 'Presenting' } },
  }));

  assert.deepEqual(logs[0].result, { action: 'work_on', skipped: true });
  assert.deepEqual(homeAssistant.actions, [['getPersonState'], ['workOn']]);
});

function presenceEvent(eventTs, presenceStatus) {
  return signedZoomRequest({
    event: 'user.presence_status_updated',
    event_ts: eventTs,
    payload: { object: { presence_status: presenceStatus } },
  });
}

function flakyApp(state) {
  const homeAssistant = new RecordingHomeAssistantClient(state);
  const logs = [];
  let failing = true;
  for (const method of ['getPersonState', 'homeOff']) {
    const original = homeAssistant[method].bind(homeAssistant);
    homeAssistant[method] = async () => {
      if (failing) throw new Error('fetch failed');
      return original();
    };
  }
  const app = createApp(baseConfig(), {
    dedupe: { store: new MemoryDedupeStore() },
    homeAssistant,
    logger: { log: (line) => logs.push(line) },
  });
  return { app, homeAssistant, logs, recover: () => { failing = false; } };
}

for (const [presenceStatus, actions] of [
  ['In_Meeting', [['getPersonState'], ['homeOn']]],
  ['Available', [['homeOff'], ['workOff']]],
]) {
  test(`a ${presenceStatus} event that failed is applied when Zoom retries it`, async () => {
    const { app, homeAssistant, logs, recover } = flakyApp('home');

    await assert.rejects(app.handleZoomRequest(presenceEvent(10, presenceStatus)), /fetch failed/);
    assert.equal(JSON.parse(logs[0]).status, 'failed');
    assert.equal(JSON.parse(logs[0]).willAcceptRetry, true);

    recover();
    const retry = await app.handleZoomRequest(presenceEvent(10, presenceStatus));
    assert.equal(JSON.parse(retry.body).status, 'ok');
    assert.deepEqual(homeAssistant.actions, actions);

    const repeat = await app.handleZoomRequest(presenceEvent(10, presenceStatus));
    assert.equal(JSON.parse(repeat.body).status, 'duplicate');
  });
}

test('a retry is still dropped when a newer event was applied after the failure', async () => {
  const { app, homeAssistant, recover } = flakyApp('home');

  await assert.rejects(app.handleZoomRequest(presenceEvent(10, 'In_Meeting')), /fetch failed/);
  recover();
  await app.handleZoomRequest(presenceEvent(11, 'Available'));
  const retry = await app.handleZoomRequest(presenceEvent(10, 'In_Meeting'));

  assert.equal(JSON.parse(retry.body).status, 'duplicate');
  assert.deepEqual(homeAssistant.actions, [['homeOff'], ['workOff']]);
});

test('a failure still rejects events older than the one that failed', async () => {
  const { app, recover } = flakyApp('home');

  await assert.rejects(app.handleZoomRequest(presenceEvent(10, 'Available')), /fetch failed/);
  recover();
  const older = await app.handleZoomRequest(presenceEvent(9, 'In_Meeting'));

  assert.equal(JSON.parse(older.body).status, 'duplicate');
});

test('a failed release does not hide the original error', async () => {
  const homeAssistant = new RecordingHomeAssistantClient('home');
  homeAssistant.homeOff = async () => { throw new Error('fetch failed'); };
  const store = new MemoryDedupeStore();
  store.release = async () => { throw new Error('store down'); };
  const app = createApp(baseConfig(), { dedupe: { store }, homeAssistant, logger: { log() {} } });

  await assert.rejects(app.handleZoomRequest(presenceEvent(10, 'Available')), /fetch failed/);
});
