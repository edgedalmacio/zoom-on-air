'use strict';

const crypto = require('crypto');

function calculateZoomHmac(secret, value) {
  return crypto
    .createHmac('sha256', secret)
    .update(value)
    .digest('hex');
}

function calculateZoomSignature(secret, timestamp, rawBody) {
  return `v0=${calculateZoomHmac(secret, `v0:${timestamp}:${rawBody}`)}`;
}

function calculateUrlValidationToken(secret, plainToken) {
  return calculateZoomHmac(secret, plainToken);
}

function verifyZoomSignature({ headers, rawBody, secret, now = Date.now(), toleranceSeconds = 300 }) {
  if (!secret) return { ok: false, reason: 'missing_zoom_secret' };

  const signature = headerValue(headers, 'x-zm-signature');
  const timestamp = headerValue(headers, 'x-zm-request-timestamp');
  if (!signature || !timestamp) return { ok: false, reason: 'missing_signature_headers' };

  const timestampMs = Number(timestamp) * 1000;
  if (toleranceSeconds > 0 && Number.isFinite(timestampMs)) {
    const ageSeconds = Math.abs(now - timestampMs) / 1000;
    if (ageSeconds > toleranceSeconds) return { ok: false, reason: 'stale_signature' };
  }

  const expected = calculateZoomSignature(secret, timestamp, rawBody);
  const expectedBare = expected.replace(/^v0=/, '');
  if (safeEqual(signature, expected) || safeEqual(signature, expectedBare) || signature.endsWith(expectedBare)) {
    return { ok: true };
  }

  return { ok: false, reason: 'signature_mismatch' };
}

function buildUrlValidationResponse(body, secret) {
  const plainToken = body?.payload?.plainToken;
  if (!plainToken) {
    const error = new Error('Zoom URL validation payload is missing payload.plainToken.');
    error.statusCode = 400;
    throw error;
  }
  return {
    plainToken,
    encryptedToken: calculateUrlValidationToken(secret, plainToken),
  };
}

function headerValue(headers, name) {
  const exact = headers?.[name];
  if (exact != null) return String(Array.isArray(exact) ? exact[0] : exact);
  const found = Object.keys(headers || {}).find((key) => key.toLowerCase() === name);
  return found ? String(Array.isArray(headers[found]) ? headers[found][0] : headers[found]) : '';
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

module.exports = {
  buildUrlValidationResponse,
  calculateUrlValidationToken,
  calculateZoomSignature,
  verifyZoomSignature,
};
