'use strict';

const fs = require('fs');
const path = require('path');

const DEDUPE_CAS_ATTEMPTS = 5;

function createDedupeStore(config, options = {}) {
  if (options.store) return options.store;

  if (config.store === 'memory') return new MemoryDedupeStore();
  if (config.store === 'firestore') return new FirestoreDedupeStore(config, options);
  return new FileDedupeStore(config.filePath);
}

class MemoryDedupeStore {
  constructor() {
    this.values = new Map();
  }

  async rememberIfNew(key, value) {
    return rememberInObject({
      values: Object.fromEntries(this.values.entries()),
      key,
      value,
      write: (next) => {
        this.values = new Map(Object.entries(next));
      },
    });
  }

  async release(key, value) {
    return releaseInObject({
      values: Object.fromEntries(this.values.entries()),
      key,
      value,
      write: (next) => {
        this.values = new Map(Object.entries(next));
      },
    });
  }
}

class FileDedupeStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async rememberIfNew(key, value) {
    const values = this.readValues();
    return rememberInObject({
      values,
      key,
      value,
      write: (next) => this.writeValues(next),
    });
  }

  async release(key, value) {
    return releaseInObject({
      values: this.readValues(),
      key,
      value,
      write: (next) => this.writeValues(next),
    });
  }

  readValues() {
    try {
      return JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  writeValues(values) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(values, null, 2));
    fs.renameSync(tmpPath, this.filePath);
  }
}

class FirestoreDedupeStore {
  constructor(config, options = {}) {
    this.projectId = config.firestoreProjectId;
    this.database = config.firestoreDatabase || '(default)';
    this.collection = config.firestoreCollection || 'zoom-on-air-dedupe';
    this.fetch = options.fetch || global.fetch;
    this.token = null;
    this.tokenExpiresAt = 0;

    if (!this.projectId) {
      throw new Error('FIRESTORE_PROJECT_ID or GOOGLE_CLOUD_PROJECT is required when DEDUP_STORE=firestore.');
    }
  }

  // A plain read-then-write is not atomic: two events arriving together both
  // read the same previous value, both pass the comparison, and the older one
  // can apply last. Observed on 2026-08-24, where an In_Meeting and an
  // In_Calendar_Event 199ms apart both logged the same previousEventTs and the
  // stale one won. The write is therefore conditional on the document not
  // having moved since the read, and a lost race re-reads.
  async rememberIfNew(key, value) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return { process: true, value, previous: null, skipped: false };

    for (let attempt = 1; attempt <= DEDUPE_CAS_ATTEMPTS; attempt += 1) {
      const current = await this.readDocument(key);
      if (current.value != null && numericValue <= current.value) {
        return { process: false, value: numericValue, previous: current.value, skipped: true };
      }

      if (await this.writeValue(key, numericValue, current)) {
        return { process: true, value: numericValue, previous: current.value, skipped: false };
      }
    }

    throw new Error(`Firestore dedupe compare-and-set for ${key} lost ${DEDUPE_CAS_ATTEMPTS} races.`);
  }

  // Lets a failed event be delivered again. A no-op when a newer event has been
  // recorded since, including one that lands between the read and the write.
  async release(key, value) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return true;

    const current = await this.readDocument(key);
    if (current.value !== numericValue) return false;
    return this.writeValue(key, releasedValue(numericValue), current);
  }

  async readDocument(key) {
    const response = await this.request('GET', this.documentUrl(key));
    if (response.status === 404) return { value: null, updateTime: null };
    if (!response.ok) throw new Error(`Firestore read failed: HTTP ${response.status} ${await response.text()}`);
    const body = await response.json();
    const field = body.fields?.value;
    const raw = field?.doubleValue ?? field?.integerValue;
    const numeric = raw == null ? null : Number(raw);
    return {
      value: Number.isFinite(numeric) ? numeric : null,
      updateTime: body.updateTime || null,
    };
  }

  // Resolves true when the write landed, false when another writer moved the
  // document first and the caller should re-read.
  async writeValue(key, value, current = {}) {
    const body = {
      fields: {
        value: { doubleValue: value },
        updatedAt: { timestampValue: new Date().toISOString() },
      },
    };
    const params = [
      'updateMask.fieldPaths=value',
      'updateMask.fieldPaths=updatedAt',
      current.updateTime
        ? `currentDocument.updateTime=${encodeURIComponent(current.updateTime)}`
        : 'currentDocument.exists=false',
    ].join('&');

    const response = await this.request('PATCH', `${this.documentUrl(key)}?${params}`, body);
    if (response.ok) return true;

    const text = await response.text();
    if (isPreconditionFailure(response.status, text)) return false;
    throw new Error(`Firestore write failed: HTTP ${response.status} ${text}`);
  }

  documentUrl(key) {
    const encodedKey = encodeURIComponent(key).replace(/%2F/g, '-');
    const encodedDatabase = encodeURIComponent(this.database);
    return `https://firestore.googleapis.com/v1/projects/${this.projectId}/databases/${encodedDatabase}/documents/${this.collection}/${encodedKey}`;
  }

  async request(method, url, body) {
    const token = await this.getAccessToken();
    return this.fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async getAccessToken() {
    const now = Date.now();
    if (this.token && now < this.tokenExpiresAt - 60000) return this.token;

    const response = await this.fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
      headers: { 'Metadata-Flavor': 'Google' },
    });
    if (!response.ok) throw new Error(`Could not fetch metadata access token: HTTP ${response.status}`);
    const body = await response.json();
    this.token = body.access_token;
    this.tokenExpiresAt = now + Number(body.expires_in || 300) * 1000;
    return this.token;
  }
}

// Firestore reports a failed currentDocument precondition as FAILED_PRECONDITION
// or ABORTED, so a lost race is separated from a genuinely malformed request.
function isPreconditionFailure(status, text) {
  if (![400, 409, 412].includes(status)) return false;
  return /FAILED_PRECONDITION|ABORTED|precondition/i.test(String(text || ''));
}

function rememberInObject({ values, key, value, write }) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    return { process: true, value, previous: null, skipped: false };
  }

  const previous = values[key] == null ? null : Number(values[key]);
  if (previous != null && Number.isFinite(previous) && numericValue <= previous) {
    return { process: false, value: numericValue, previous, skipped: true };
  }

  const next = { ...values, [key]: numericValue };
  write(next);
  return { process: true, value: numericValue, previous, skipped: false };
}

// Stepping back by one, rather than to the previous value, accepts the same event
// again while still rejecting anything older than it.
function releasedValue(numericValue) {
  return numericValue - 1;
}

function releaseInObject({ values, key, value, write }) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return true;
  if (values[key] == null || Number(values[key]) !== numericValue) return false;
  write({ ...values, [key]: releasedValue(numericValue) });
  return true;
}

module.exports = {
  DEDUPE_CAS_ATTEMPTS,
  FileDedupeStore,
  FirestoreDedupeStore,
  MemoryDedupeStore,
  createDedupeStore,
  isPreconditionFailure,
};
