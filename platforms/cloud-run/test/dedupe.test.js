'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { FirestoreDedupeStore, isPreconditionFailure } = require('../src/dedupe');

const UPDATE_TIME_ONE = '2026-08-24T03:44:23.065524Z';
const UPDATE_TIME_TWO = '2026-08-24T03:44:23.264269Z';

function documentResponse(value, updateTime) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ fields: { value: { doubleValue: value } }, updateTime }),
    text: async () => '',
  };
}

const MISSING_DOCUMENT = { ok: false, status: 404, json: async () => ({}), text: async () => '' };
const WRITE_OK = { ok: true, status: 200, json: async () => ({}), text: async () => '' };
const PRECONDITION_FAILED = {
  ok: false,
  status: 400,
  json: async () => ({}),
  text: async () => JSON.stringify({ error: { status: 'FAILED_PRECONDITION' } }),
};

function firestoreStub(responses) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    if (String(url).startsWith('http://metadata.google.internal')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'token', expires_in: 3600 }) };
    }
    calls.push({ url: String(url), method: options.method });
    assert.ok(responses.length > 0, `unexpected extra request: ${options.method} ${url}`);
    return responses.shift();
  };
  return { calls, fetch };
}

function store(fetch) {
  return new FirestoreDedupeStore(
    { firestoreProjectId: 'project', firestoreCollection: 'dedupe' },
    { fetch },
  );
}

function writes(calls) {
  return calls.filter((call) => call.method === 'PATCH');
}

test('first write requires the document to be absent', async () => {
  const { calls, fetch } = firestoreStub([MISSING_DOCUMENT, WRITE_OK]);

  const result = await store(fetch).rememberIfNew('presence-status', 100);

  assert.equal(result.process, true);
  assert.equal(result.previous, null);
  assert.ok(writes(calls)[0].url.includes('currentDocument.exists=false'));
});

test('write is conditional on the document not moving since the read', async () => {
  const { calls, fetch } = firestoreStub([documentResponse(100, UPDATE_TIME_ONE), WRITE_OK]);

  const result = await store(fetch).rememberIfNew('presence-status', 200);

  assert.equal(result.process, true);
  assert.equal(result.previous, 100);
  assert.ok(writes(calls)[0].url.includes(`currentDocument.updateTime=${encodeURIComponent(UPDATE_TIME_ONE)}`));
});

// The race that fired on 2026-08-24: two presence events read the same previous
// value. The loser must re-read rather than overwrite the winner.
test('a lost race re-reads and skips an event the winner already superseded', async () => {
  const { calls, fetch } = firestoreStub([
    documentResponse(100, UPDATE_TIME_ONE),
    PRECONDITION_FAILED,
    documentResponse(300, UPDATE_TIME_TWO),
  ]);

  const result = await store(fetch).rememberIfNew('presence-status', 200);

  assert.equal(result.process, false);
  assert.equal(result.skipped, true);
  assert.equal(result.previous, 300);
  assert.equal(writes(calls).length, 1);
});

test('a lost race retries against the value the winner wrote', async () => {
  const { calls, fetch } = firestoreStub([
    documentResponse(100, UPDATE_TIME_ONE),
    PRECONDITION_FAILED,
    documentResponse(150, UPDATE_TIME_TWO),
    WRITE_OK,
  ]);

  const result = await store(fetch).rememberIfNew('presence-status', 200);

  assert.equal(result.process, true);
  assert.equal(result.previous, 150);
  assert.ok(writes(calls)[1].url.includes(`currentDocument.updateTime=${encodeURIComponent(UPDATE_TIME_TWO)}`));
});

test('a genuine write failure is raised instead of retried', async () => {
  const { fetch } = firestoreStub([
    documentResponse(100, UPDATE_TIME_ONE),
    { ok: false, status: 500, json: async () => ({}), text: async () => 'backend error' },
  ]);

  await assert.rejects(
    store(fetch).rememberIfNew('presence-status', 200),
    /Firestore write failed: HTTP 500 backend error/,
  );
});

test('losing every race raises rather than silently dropping the event', async () => {
  const responses = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    responses.push(documentResponse(100, UPDATE_TIME_ONE), PRECONDITION_FAILED);
  }
  const { fetch } = firestoreStub(responses);

  await assert.rejects(
    store(fetch).rememberIfNew('presence-status', 200),
    /lost 5 races/,
  );
});

test('non-numeric event timestamps are always processed', async () => {
  const { calls, fetch } = firestoreStub([]);

  const result = await store(fetch).rememberIfNew('presence-status', 'not-a-number');

  assert.equal(result.process, true);
  assert.deepEqual(calls, []);
});

test('isPreconditionFailure separates a lost race from a malformed request', () => {
  assert.equal(isPreconditionFailure(400, '{"error":{"status":"FAILED_PRECONDITION"}}'), true);
  assert.equal(isPreconditionFailure(409, 'ABORTED'), true);
  assert.equal(isPreconditionFailure(400, 'invalid updateMask'), false);
  assert.equal(isPreconditionFailure(500, 'FAILED_PRECONDITION'), false);
});
