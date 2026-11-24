'use strict';

const path = require('path');

const DEFAULT_ZOOM_WEBHOOK_PATH = '/webhook/zoom';

function loadConfig(env = process.env) {
  const firestoreProjectId = env.FIRESTORE_PROJECT_ID || env.GOOGLE_CLOUD_PROJECT || '';
  const dedupeStore = env.DEDUP_STORE || (firestoreProjectId ? 'firestore' : 'file');
  const homeAssistantDryRun = parseBoolean(env.HOME_ASSISTANT_DRY_RUN, false);

  return {
    port: numberEnv(env.PORT, 8080),
    zoom: {
      webhookPath: normalizePath(env.ZOOM_WEBHOOK_PATH || DEFAULT_ZOOM_WEBHOOK_PATH),
      secret: env.ZOOM_WEBHOOK_SECRET || '',
      signatureToleranceSeconds: numberEnv(env.ZOOM_SIGNATURE_TOLERANCE_SECONDS, 300),
    },
    dedupe: {
      store: dedupeStore,
      key: env.DEDUP_KEY || 'presence-status',
      filePath: env.DEDUP_FILE_PATH || path.join('/tmp', 'zoom-on-air-dedupe.json'),
      firestoreProjectId,
      firestoreDatabase: env.FIRESTORE_DATABASE || '(default)',
      firestoreCollection: env.FIRESTORE_COLLECTION || 'zoom-on-air-dedupe',
    },
    homeAssistant: {
      baseUrl: trimTrailingSlash(env.HOME_ASSISTANT_BASE_URL || ''),
      token: env.HOME_ASSISTANT_TOKEN || '',
      dryRun: homeAssistantDryRun,
      dryRunState: env.HOME_ASSISTANT_DRY_RUN_STATE || 'home',
      personEntity: env.HOME_ASSISTANT_PERSON_ENTITY || '',
      homeSwitchEntity: env.HOME_SWITCH_ENTITY || '',
      workLightEntity: env.WORK_LIGHT_ENTITY || '',
      workLightRgb: parseRgb(env.WORK_LIGHT_RGB || '255,0,0'),
      workLightBrightnessPct: numberEnv(env.WORK_LIGHT_BRIGHTNESS_PCT, 20),
    },
  };
}

function normalizePath(value) {
  const pathValue = String(value || '').trim();
  if (!pathValue) return '/';
  return pathValue.startsWith('/') ? pathValue : `/${pathValue}`;
}

function trimTrailingSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

function numberEnv(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBoolean(value, fallback) {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function parseRgb(value) {
  const rgb = String(value || '')
    .split(',')
    .map((part) => Number(part.trim()));
  if (rgb.length !== 3 || rgb.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255)) {
    throw new Error('WORK_LIGHT_RGB must be three comma-separated integers, for example 255,0,0.');
  }
  return rgb;
}

module.exports = {
  DEFAULT_ZOOM_WEBHOOK_PATH,
  loadConfig,
  normalizePath,
  parseBoolean,
  parseRgb,
};
