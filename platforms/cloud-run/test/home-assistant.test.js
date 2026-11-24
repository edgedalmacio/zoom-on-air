'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { HomeAssistantClient } = require('../src/home-assistant');

function workLightConfig() {
  return {
    baseUrl: 'https://home-assistant.test',
    token: 'token',
    personEntity: 'person.test_user',
    homeSwitchEntity: 'switch.home_plug',
    workLightEntity: 'light.work',
    workLightRgb: [255, 0, 0],
    workLightBrightnessPct: 20,
  };
}

function stubFetch(lightState) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({
      route: String(url).replace('https://home-assistant.test', ''),
      method: options.method,
      body: options.body ? JSON.parse(options.body) : undefined,
    });
    const payload = String(url).endsWith('/api/states/light.work') ? lightState : {};
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  };
  return { calls, fetch };
}

function routes(calls) {
  return calls.map((call) => call.route);
}

test('workOn skips the command when the work light already matches the target', async () => {
  const { calls, fetch } = stubFetch({
    state: 'on',
    attributes: { color_mode: 'hs', rgb_color: [255, 0, 0], brightness: 51 },
  });

  const result = await new HomeAssistantClient(workLightConfig(), { fetch }).workOn();

  assert.deepEqual(result, { skipped: true });
  assert.deepEqual(routes(calls), ['/api/states/light.work']);
});

// The bulb ignores colour writes while it is on, so a redundant turn_on leaves
// it white. Recovery requires an off -> on transition.
test('workOn power cycles when the bulb drifted to its white channel', async () => {
  const { calls, fetch } = stubFetch({
    state: 'on',
    attributes: { color_mode: 'color_temp', color_temp_kelvin: 4000, brightness: 51 },
  });

  await new HomeAssistantClient(workLightConfig(), { fetch }).workOn();

  assert.deepEqual(routes(calls), [
    '/api/states/light.work',
    '/api/services/light/turn_off',
    '/api/services/light/turn_on',
  ]);
  assert.deepEqual(calls[2].body, {
    entity_id: 'light.work',
    rgb_color: [255, 0, 0],
    brightness_pct: 20,
  });
});

test('workOn power cycles when the reported brightness does not match', async () => {
  const { calls, fetch } = stubFetch({
    state: 'on',
    attributes: { color_mode: 'hs', rgb_color: [255, 0, 0], brightness: 255 },
  });

  await new HomeAssistantClient(workLightConfig(), { fetch }).workOn();

  assert.deepEqual(routes(calls), [
    '/api/states/light.work',
    '/api/services/light/turn_off',
    '/api/services/light/turn_on',
  ]);
});

test('workOn power cycles when the reported colour does not match', async () => {
  const { calls, fetch } = stubFetch({
    state: 'on',
    attributes: { color_mode: 'hs', rgb_color: [0, 255, 0], brightness: 51 },
  });

  await new HomeAssistantClient(workLightConfig(), { fetch }).workOn();

  assert.equal(routes(calls).length, 3);
});

// Home Assistant's state has been observed to disagree with the device, so the
// turn_off is sent even when it already reports off, to force the transition.
test('workOn still sends turn_off when the light reports off', async () => {
  const { calls, fetch } = stubFetch({ state: 'off', attributes: {} });

  await new HomeAssistantClient(workLightConfig(), { fetch }).workOn();

  assert.deepEqual(routes(calls), [
    '/api/states/light.work',
    '/api/services/light/turn_off',
    '/api/services/light/turn_on',
  ]);
});

test('workOn tolerates brightness rounding when matching the target', async () => {
  // 20% of 255 rounds to 51, so 50 and 52 are still the configured brightness.
  for (const brightness of [50, 51, 52]) {
    const { calls, fetch } = stubFetch({
      state: 'on',
      attributes: { color_mode: 'hs', rgb_color: [255, 0, 0], brightness },
    });

    await new HomeAssistantClient(workLightConfig(), { fetch }).workOn();

    assert.deepEqual(routes(calls), ['/api/states/light.work'], `brightness ${brightness}`);
  }
});

test('HomeAssistantClient requires entity settings', () => {
  assert.throws(
    () => new HomeAssistantClient({ baseUrl: 'https://home-assistant.test', token: 'token' }),
    /HOME_ASSISTANT_PERSON_ENTITY, HOME_SWITCH_ENTITY, WORK_LIGHT_ENTITY/,
  );
});
