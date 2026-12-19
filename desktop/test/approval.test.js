'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { api } = require('../src/api');

async function mock(handler) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ method: req.method, url: req.url, body });
    handler(req, res, body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { seen, cfg: { baseUrl: `http://127.0.0.1:${server.address().port}` }, close: () => new Promise(r => server.close(r)) };
}
const send = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };

test('approval binds the exact pending prompt to its integer generation', async () => {
  const m = await mock((req, res, body) => {
    if (req.method === 'GET' && req.url === '/v1/runs/r1') return send(res, 200, {
      run_id: 'r1', status: 'waiting_for_approval', execution_generation: 7,
      pending_controls: [{ kind: 'approval', prompt_id: 'p-2', choices: ['once', 'always'] }],
    });
    if (req.method === 'POST') return send(res, 200, { ok: true });
    send(res, 404, {});
  });
  try {
    await api.approve(m.cfg, 'r1', 'always', 'p-2');
    assert.deepEqual(m.seen.map(x => [x.method, x.url, x.body]), [
      ['GET', '/v1/runs/r1', undefined],
      ['POST', '/v1/runs/r1/approval', { choice: 'always', request_id: 'p-2', execution_generation: 7 }],
    ]);
  } finally { await m.close(); }
});

test('approval refuses a mismatched pending request without posting', async () => {
  const m = await mock((req, res) => send(res, 200, {
    run_id: 'r1', status: 'waiting_for_approval', execution_generation: 7,
    pending_controls: [{ kind: 'approval', prompt_id: 'other' }],
  }));
  try {
    await assert.rejects(api.approve(m.cfg, 'r1', 'always', 'p-2'), /not pending/);
    assert.equal(m.seen.length, 1);
  } finally { await m.close(); }
});

test('approval fails closed when projection authority is unavailable', async () => {
  const m = await mock((req, res) => send(res, 404, { error: 'not found' }));
  try {
    await assert.rejects(api.approve(m.cfg, 'r1', 'once', 'req1'), /404/);
    assert.deepEqual(m.seen.map(x => [x.method, x.url]), [['GET', '/v1/runs/r1']]);
  } finally { await m.close(); }
});

test('approval rejects unsupported choices and missing request ids before network access', async () => {
  const m = await mock(() => assert.fail('must not reach gateway'));
  try {
    for (const choice of ['allow', 'yes', '']) {
      await assert.rejects(api.approve(m.cfg, 'r1', choice, 'p-2'), /Unsupported approval choice/);
    }
    await assert.rejects(api.approve(m.cfg, 'r1', 'once', ''), /request id is required/);
    assert.equal(m.seen.length, 0);
  } finally { await m.close(); }
});

test('approval rejects stale or malformed authority metadata without posting', async () => {
  for (const projection of [
    { run_id: 'other', execution_generation: 7, pending_controls: [{ kind: 'approval', prompt_id: 'p-2', choices: ['once'] }] },
    { run_id: 'r1', execution_generation: 0, pending_controls: [{ kind: 'approval', prompt_id: 'p-2', choices: ['once'] }] },
    { run_id: 'r1', execution_generation: 7, pending_controls: [{ kind: 'approval', prompt_id: 'p-2', choices: ['once'] }] },
  ]) {
    const m = await mock((req, res) => send(res, 200, projection));
    try {
      await assert.rejects(api.approve(m.cfg, 'r1', 'always', 'p-2'));
      assert.equal(m.seen.length, 1);
    } finally { await m.close(); }
  }
});
