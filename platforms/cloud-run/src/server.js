'use strict';

const http = require('http');
const { createApp } = require('./app');
const { loadConfig } = require('./config');

const MAX_BODY_BYTES = 1024 * 1024;

function createServer(config = loadConfig(), options = {}) {
  const app = options.app || createApp(config, options);

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

      if (req.method === 'GET' && ['/', '/health', '/ready'].includes(url.pathname)) {
        send(res, 200, { status: 'ok' });
        return;
      }

      if (req.method !== 'POST') {
        send(res, 405, { status: 'method_not_allowed' });
        return;
      }

      const { rawBody, body } = await readJsonBody(req);
      let response;
      if (url.pathname === config.zoom.webhookPath) {
        response = await app.handleZoomRequest({ headers: req.headers, rawBody, body, url });
      } else {
        response = {
          statusCode: 404,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'not_found' }),
        };
      }

      res.writeHead(response.statusCode, response.headers);
      res.end(response.body);
    } catch (error) {
      const statusCode = error.statusCode || 500;
      send(res, statusCode, {
        status: 'error',
        message: statusCode >= 500 ? 'internal_error' : error.message,
      });
      if (statusCode >= 500) {
        console.error(error.stack || error.message);
      }
    }
  });
}

function send(res, statusCode, body) {
  res.writeHead(statusCode, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('Request body is too large.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  const rawBody = Buffer.concat(chunks).toString('utf8');
  if (!rawBody) return { rawBody: '', body: {} };

  try {
    return { rawBody, body: JSON.parse(rawBody) };
  } catch {
    const error = new Error('Request body must be valid JSON.');
    error.statusCode = 400;
    throw error;
  }
}

if (require.main === module) {
  const config = loadConfig();
  const server = createServer(config);
  server.listen(config.port, () => {
    console.log(`zoom-on-air listening on :${config.port}`);
  });
}

module.exports = {
  createServer,
  readJsonBody,
};
