'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildUrlValidationResponse,
  calculateUrlValidationToken,
  calculateZoomSignature,
  verifyZoomSignature,
} = require('../src/zoom');

test('buildUrlValidationResponse returns Zoom challenge response', () => {
  const response = buildUrlValidationResponse({
    payload: { plainToken: 'plain-token' },
  }, 'secret');

  assert.equal(response.plainToken, 'plain-token');
  assert.equal(response.encryptedToken, calculateUrlValidationToken('secret', 'plain-token'));
});

test('verifyZoomSignature accepts a valid raw-body signature', () => {
  const rawBody = JSON.stringify({ event: 'user.presence_status_updated' });
  const timestamp = '1779277945';
  const signature = calculateZoomSignature('secret', timestamp, rawBody);

  const result = verifyZoomSignature({
    headers: {
      'x-zm-request-timestamp': timestamp,
      'x-zm-signature': signature,
    },
    rawBody,
    secret: 'secret',
    now: Number(timestamp) * 1000,
  });

  assert.deepEqual(result, { ok: true });
});

test('verifyZoomSignature rejects stale signatures', () => {
  const rawBody = '{}';
  const timestamp = '100';
  const signature = calculateZoomSignature('secret', timestamp, rawBody);

  const result = verifyZoomSignature({
    headers: {
      'x-zm-request-timestamp': timestamp,
      'x-zm-signature': signature,
    },
    rawBody,
    secret: 'secret',
    now: 1000 * 1000,
    toleranceSeconds: 300,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'stale_signature');
});
