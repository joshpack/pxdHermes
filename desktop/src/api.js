// Hermes API server client (shared by main process and tests). No Electron imports here.
'use strict';
const { createHash } = require('node:crypto');

// Local namespace only. Never send the identifier to the gateway or expose raw credentials.
function projectScope(cfg) {
  const identity = [cfg.baseUrl, cfg.apiKey, cfg.cfClientId, cfg.cfClientSecret].map(v => v || '');
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function headers(cfg, extra = {}) {
  const h = { 'Content-Type': 'application/json', ...extra };
  if (cfg.apiKey) h.Authorization = `Bearer ${cfg.apiKey}`;
  if (cfg.cfClientId && cfg.cfClientSecret) {
    h['CF-Access-Client-Id'] = cfg.cfClientId;
    h['CF-Access-Client-Secret'] = cfg.cfClientSecret;
  }
  return h;
}

function url(cfg, path) {
  return cfg.baseUrl.replace(/\/+$/, '') + path;
}

async function call(cfg, method, path, body, redirect = 'follow') {
  const res = await fetch(url(cfg, path), {
    method, redirect, headers: headers(cfg), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || data?.message || text || res.statusText;
    const err = new Error(`${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Parse an SSE byte stream; calls onEvent(obj) for each JSON data frame.
function makeSseParser(onEvent) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = frame.split('\n').filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data) continue;
      try { onEvent(JSON.parse(data)); } catch { /* ignore bad frame */ }
    }
  };
}

// Read the run's event stream with node's http module, not fetch: fetch (undici) drops a response body that
// sends nothing for 5 minutes ("terminated"), and a Hermes run can stay silent that long during one tool call.
function streamRun(cfg, runId, onEvent, signal) {
  const target = new URL(url(cfg, `/v1/runs/${encodeURIComponent(runId)}/events`));
  const mod = target.protocol === 'https:' ? require('https') : require('http');
  return new Promise((resolve, reject) => {
    const req = mod.request(target, { method: 'GET', headers: headers(cfg, { Accept: 'text/event-stream' }), signal }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`${res.statusCode}: could not open event stream`));
      }
      const parse = makeSseParser(onEvent);
      res.setEncoding('utf8');
      res.on('data', parse);
      res.on('end', () => (res.complete ? resolve() : reject(new Error('event stream ended early'))));
      res.on('aborted', () => reject(new Error('event stream was cut off')));
      res.on('error', reject);
    });
    req.on('socket', (sock) => sock.setKeepAlive(true, 30000));
    req.on('error', reject);
    req.end();
  });
}

const api = {
  health: (c) => call(c, 'GET', '/health'),
  capabilities: (c) => call(c, 'GET', '/v1/capabilities'),
  listSessions: (c) => call(c, 'GET', '/api/sessions?limit=100'),
  // Subagent sessions from every chat and platform (they're internal children, hidden from listSessions).
  listSubagents: (c) => call(c, 'GET', '/api/sessions?limit=50&source=subagent&include_children=true'),
  createSession: async (c, title) => { const d = await call(c, 'POST', '/api/sessions', title ? { title } : {}); return d?.session || d; },
  renameSession: (c, id, title) => call(c, 'PATCH', `/api/sessions/${encodeURIComponent(id)}`, { title }),
  deleteSession: (c, id) => call(c, 'DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  messages: (c, id) => call(c, 'GET', `/api/sessions/${encodeURIComponent(id)}/messages`),
  // modelOptions is the gateway's per-run model_options: { reasoning: { effort } | { enabled: false }, fast, service_tier }.
  startRun: async (c, sessionId, input, model, modelOptions, instructions, scope) => {
    if (scope !== undefined && scope !== projectScope(c)) {
      throw new Error('Project connection changed. Reopen the project before sending.');
    }
    return call(c, 'POST', '/v1/runs', {
      input, session_id: sessionId, ...(model?.model ? { model: model.model, provider: model.provider } : {}),
      ...(typeof instructions === 'string' && instructions.trim() ? { instructions } : {}),
      ...(modelOptions && typeof modelOptions === 'object' && Object.keys(modelOptions).length ? { model_options: modelOptions } : {}) },
    scope === undefined ? 'follow' : 'error');
  },
  getRun: (c, runId) => call(c, 'GET', `/v1/runs/${encodeURIComponent(runId)}`),
  steerRun: async (c, id, input, scope) => {
    if (scope !== projectScope(c)) throw Error('Connection changed. Reopen the chat.');
    if (typeof input !== 'string' || !input.trim()) throw Error('Enter a follow-up.');
    const ack = await call(c, 'POST', `/v1/runs/${encodeURIComponent(id)}/steer`, { input }, 'error');
    if (ack?.accepted !== true || ack.run_id !== id) throw Error('Follow-up not confirmed');
    return ack;
  },
  stopRun: (c, runId) => call(c, 'POST', `/v1/runs/${encodeURIComponent(runId)}/stop`, {}),
  approve: async (c, runId, choice, requestId) => {
    // Match the live Hermes approval.respond contract; never infer a choice.
    if (!['once', 'session', 'always', 'deny'].includes(choice)) {
      throw new Error('Unsupported approval choice');
    }
    if (typeof requestId !== 'string' || !requestId.trim()) {
      throw new Error('Approval request id is required');
    }
    const path = `/v1/runs/${encodeURIComponent(runId)}`;
    const projection = await call(c, 'GET', path);
    const controls = projection?.pending_controls;
    if (projection?.run_id !== runId || !Array.isArray(controls) || !Number.isSafeInteger(projection.execution_generation) || projection.execution_generation < 1) {
      throw new Error('Run projection is missing or mismatches approval authority metadata');
    }
    const pending = controls.find((control) => control?.kind === 'approval'
      && (control.prompt_id === requestId || control.request_id === requestId));
    if (!pending) throw new Error('Approval request is not pending for this run');
    if (!Array.isArray(pending.choices) || !pending.choices.includes(choice)) {
      throw new Error('Approval choice is not offered for this request');
    }
    return call(c, 'POST', `${path}/approval`,
      { choice, request_id: requestId, execution_generation: projection.execution_generation });
  },
  listJobs: (c) => call(c, 'GET', '/api/jobs?include_disabled=true'),
  createJob: (c, job) => call(c, 'POST', '/api/jobs', job),
  updateJob: (c, id, fields) => call(c, 'PATCH', `/api/jobs/${encodeURIComponent(id)}`, fields),
  jobAction: (c, id, action) => call(c, 'POST', `/api/jobs/${encodeURIComponent(id)}/${action}`, {}),
  deleteJob: (c, id) => call(c, 'DELETE', `/api/jobs/${encodeURIComponent(id)}`),
  skills: (c) => call(c, 'GET', '/v1/skills'),
  toolsets: (c) => call(c, 'GET', '/v1/toolsets'),
  models: (c) => call(c, 'GET', '/api/model/options'),
  capabilities2: (c) => call(c, 'GET', '/v1/capabilities'),
};

module.exports = { api, streamRun, makeSseParser, headers, projectScope };
