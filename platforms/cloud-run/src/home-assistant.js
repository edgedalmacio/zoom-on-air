'use strict';

// Colour modes that mean the bulb is rendering an RGB colour rather than a
// white/CCT channel. color_temp is deliberately excluded.
const COLOR_MODES = new Set(['hs', 'rgb', 'rgbw', 'rgbww', 'rgbwww', 'xy', 'hsv']);

class HomeAssistantClient {
  constructor(config, options = {}) {
    const missing = [
      ['personEntity', 'HOME_ASSISTANT_PERSON_ENTITY'],
      ['homeSwitchEntity', 'HOME_SWITCH_ENTITY'],
      ['workLightEntity', 'WORK_LIGHT_ENTITY'],
    ].filter(([key]) => !config[key]).map(([, envName]) => envName);
    if (missing.length) {
      throw new Error(`Missing Home Assistant entity settings: ${missing.join(', ')}.`);
    }
    this.config = config;
    this.fetch = options.fetch || global.fetch;
  }

  async getPersonState() {
    const body = await this.request('GET', `/api/states/${encodeURIComponent(this.config.personEntity)}`);
    return body.state || '';
  }

  async homeOn() {
    return this.callService('switch', 'turn_on', {
      entity_id: this.config.homeSwitchEntity,
    });
  }

  async homeOff() {
    return this.callService('switch', 'turn_off', {
      entity_id: this.config.homeSwitchEntity,
    });
  }

  async getLightState(entityId) {
    return this.request('GET', `/api/states/${encodeURIComponent(entityId)}`);
  }

  // The work light only applies a colour on an off -> on transition. A turn_on
  // that Home Assistant already considers satisfied has its work_mode write
  // elided, and the brightness write that survives drags the bulb into its
  // white channel -- observed live on 2026-08-24, where a second turn_on left
  // the bulb white while Home Assistant still reported red. So skip when the
  // light is already correct, and power cycle when it is not.
  async workOn() {
    const current = await this.getLightState(this.config.workLightEntity);
    if (this.workLightMatchesTarget(current)) return { skipped: true };

    await this.callService('light', 'turn_off', {
      entity_id: this.config.workLightEntity,
    });
    return this.callService('light', 'turn_on', {
      entity_id: this.config.workLightEntity,
      rgb_color: this.config.workLightRgb,
      brightness_pct: this.config.workLightBrightnessPct,
    });
  }

  workLightMatchesTarget(state) {
    if (!state || state.state !== 'on') return false;
    const attributes = state.attributes || {};
    if (!COLOR_MODES.has(attributes.color_mode)) return false;
    if (!sameRgb(attributes.rgb_color, this.config.workLightRgb)) return false;
    return sameBrightness(attributes.brightness, this.config.workLightBrightnessPct);
  }

  async workOff() {
    return this.callService('light', 'turn_off', {
      entity_id: this.config.workLightEntity,
    });
  }

  async callService(domain, service, payload) {
    return this.request('POST', `/api/services/${domain}/${service}`, payload);
  }

  async request(method, route, body) {
    if (!this.config.baseUrl) throw new Error('HOME_ASSISTANT_BASE_URL is required.');
    if (!this.config.token) throw new Error('HOME_ASSISTANT_TOKEN is required.');

    const response = await this.fetch(`${this.config.baseUrl}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${this.config.token}`,
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Home Assistant ${method} ${route} failed: HTTP ${response.status} ${text.slice(0, 500)}`);
    }

    return text ? JSON.parse(text) : {};
  }
}

class RecordingHomeAssistantClient {
  constructor(state = 'home') {
    this.state = state;
    this.actions = [];
  }

  async getPersonState() {
    this.actions.push(['getPersonState']);
    return this.state;
  }

  async homeOn() {
    this.actions.push(['homeOn']);
  }

  async homeOff() {
    this.actions.push(['homeOff']);
  }

  async workOn() {
    this.actions.push(['workOn']);
  }

  async workOff() {
    this.actions.push(['workOff']);
  }
}

class DryRunHomeAssistantClient extends RecordingHomeAssistantClient {
  constructor(state = 'home') {
    super(state);
  }

  record(action) {
    console.log(`[dry-run] Home Assistant action: ${action}`);
  }

  async getPersonState() {
    this.record(`get person state -> ${this.state}`);
    return super.getPersonState();
  }

  async homeOn() {
    this.record('home switch on');
    return super.homeOn();
  }

  async homeOff() {
    this.record('home switch off');
    return super.homeOff();
  }

  async workOn() {
    this.record('work light on');
    return super.workOn();
  }

  async workOff() {
    this.record('work light off');
    return super.workOff();
  }
}

function sameRgb(actual, expected) {
  if (!Array.isArray(actual) || !Array.isArray(expected)) return false;
  if (actual.length !== expected.length) return false;
  return actual.every((channel, index) => Number(channel) === Number(expected[index]));
}

// Home Assistant stores brightness as 0-255, so the configured percentage is
// compared after conversion, with a rounding tolerance.
function sameBrightness(actual, expectedPct) {
  if (actual == null) return false;
  const expected = Math.round((Number(expectedPct) / 100) * 255);
  return Math.abs(Number(actual) - expected) <= 1;
}

module.exports = {
  COLOR_MODES,
  DryRunHomeAssistantClient,
  HomeAssistantClient,
  RecordingHomeAssistantClient,
  sameBrightness,
  sameRgb,
};
