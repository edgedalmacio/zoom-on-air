'use strict';

const { createDedupeStore } = require('./dedupe');
const { DryRunHomeAssistantClient, HomeAssistantClient } = require('./home-assistant');
const { buildUrlValidationResponse, verifyZoomSignature } = require('./zoom');

function createApp(config, options = {}) {
  const dedupeStore = createDedupeStore(config.dedupe, options.dedupe || {});
  const homeAssistant = options.homeAssistant || createHomeAssistantClient(config, options);
  const logger = options.logger || console;

  async function handleZoomRequest({ headers, rawBody, body }) {
    const signature = verifyZoomSignature({
      headers,
      rawBody,
      secret: config.zoom.secret,
      toleranceSeconds: config.zoom.signatureToleranceSeconds,
    });
    if (!signature.ok) {
      logWorkflowEvent(logger, {
        source: 'zoom',
        status: 'rejected',
        reason: signature.reason,
        event: body?.event || '',
        eventTs: body?.event_ts,
      });
      return jsonResponse(401, { status: 'rejected', reason: signature.reason });
    }

    if (body?.event === 'endpoint.url_validation') {
      return jsonResponse(200, buildUrlValidationResponse(body, config.zoom.secret));
    }

    if (body?.event !== 'user.presence_status_updated') {
      logWorkflowEvent(logger, {
        source: 'zoom',
        status: 'ignored',
        reason: 'unsupported_event_type',
        event: body?.event || '',
        eventTs: body?.event_ts,
      });
      return jsonResponse(200, { status: 'ignored', event: body?.event || '' });
    }

    const presenceStatus = body?.payload?.object?.presence_status || '';
    const dedupe = await dedupeStore.rememberIfNew(config.dedupe.key, body.event_ts);
    if (!dedupe.process) {
      logWorkflowEvent(logger, {
        source: 'zoom',
        status: 'duplicate',
        event: body.event,
        eventTs: body.event_ts,
        previousEventTs: dedupe.previous,
        presenceStatus,
        dedupeKey: config.dedupe.key,
      });
      return jsonResponse(200, { status: 'duplicate', event_ts: body.event_ts, previous: dedupe.previous });
    }

    let result;
    try {
      result = await applyPresenceStatus(presenceStatus, homeAssistant);
    } catch (error) {
      await releaseEvent(body, presenceStatus);
      throw error;
    }
    logWorkflowEvent(logger, {
      source: 'zoom',
      status: 'ok',
      event: body.event,
      eventTs: body.event_ts,
      previousEventTs: dedupe.previous,
      presenceStatus,
      result: logSafeResult(result),
    });
    return jsonResponse(200, { status: 'ok', source: 'zoom', presenceStatus, result });
  }

  // The event is recorded before the lights change, so a failure has to undo that:
  // otherwise Zoom's retry looks like a duplicate and the light stays wrong. Seen on
  // 2026-12-07, when retries arriving five minutes after a failure were all dropped.
  async function releaseEvent(body, presenceStatus) {
    let released = false;
    try {
      released = await dedupeStore.release(config.dedupe.key, body.event_ts);
    } catch (error) {
      logger.log(`Could not release event ${body.event_ts} for retry: ${error.message}`);
    }
    logWorkflowEvent(logger, {
      source: 'zoom',
      status: 'failed',
      event: body.event,
      eventTs: body.event_ts,
      presenceStatus,
      willAcceptRetry: released,
    });
  }

  return {
    handleZoomRequest,
  };
}

function createHomeAssistantClient(config, options = {}) {
  if (config.homeAssistant.dryRun) {
    return new DryRunHomeAssistantClient(config.homeAssistant.dryRunState);
  }
  return new HomeAssistantClient(config.homeAssistant, options.homeAssistantOptions || {});
}

async function applyPresenceStatus(presenceStatus, homeAssistant) {
  if (presenceStatus === 'In_Meeting' || presenceStatus === 'Presenting') {
    const location = await homeAssistant.getPersonState();
    if (location === 'home') {
      await homeAssistant.homeOn();
      return { location, action: 'home_on' };
    }
    if (location === 'Work') {
      const outcome = await homeAssistant.workOn();
      return { location, action: 'work_on', skipped: outcome?.skipped === true };
    }

    await turnOffAll(homeAssistant);
    return { location, action: 'off' };
  }

  await turnOffAll(homeAssistant);
  return { action: 'off' };
}

// Logs record the branch that ran, not where the user is. The raw person state is kept
// only when it matched no branch, because that case is a misconfiguration worth seeing.
// `skipped` distinguishes a branch that commanded the device from one that found it
// already correct -- without it, a real change and a no-op log identically, which is
// how the work light sat white for twelve minutes on 2026-08-24 with nothing to see.
function logSafeResult(result = {}) {
  const { action, location, skipped } = result;
  if (!action) return result;
  if (action === 'off' && location) return { action, unmatchedLocation: location };
  if (skipped === undefined) return { action };
  return { action, skipped };
}

async function turnOffAll(homeAssistant) {
  await homeAssistant.homeOff();
  await homeAssistant.workOff();
}

function logWorkflowEvent(logger, fields) {
  logger.log(JSON.stringify({
    component: 'presence-workflow',
    ...fields,
  }));
}

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

module.exports = {
  applyPresenceStatus,
  createApp,
  createHomeAssistantClient,
  logSafeResult,
  logWorkflowEvent,
};
