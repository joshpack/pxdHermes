'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { projectScope, api } = require('../src/api');
const cfg = { baseUrl: 'https://example.invalid/api', apiKey: 'synthetic', cfClientId: 'fixture' };

test('project scope is opaque, stable across appearance changes and specific to gateway and login', () => {
  assert.equal(typeof projectScope, 'function');
  const original = projectScope(cfg);
  assert.match(original, /^[0-9a-f]{64}$/);
  assert.equal(original, projectScope({ ...cfg, fontSize: 18 }));
  for (const key of ['baseUrl', 'apiKey', 'cfClientId', 'cfClientSecret']) {
    assert.notEqual(original, projectScope({ ...cfg, [key]: 'changed' }));
  }
});

test('a settings change while opening a project chat blocks the request before transport', async () => {
  await assert.rejects(async () => api.startRun(cfg, 'id', 'plain', null, null, 'project notes', 'stale'), /Project connection changed/);
});

test('notes only reach the configured run endpoint, separate from user text', async t => {
  const requests = [];
  const server = require('node:http').createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push([req.url, JSON.parse(body)]);
    if (requests.length === 2) res.writeHead(307, { Location: '/elsewhere' });
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const c = { baseUrl: `http://127.0.0.1:${server.address().port}` };
  const send = () => api.startRun(c, 'one', 'hello', null, null, 'fixture context', projectScope(c));
  await send();
  await assert.rejects(send);
  assert.deepEqual(requests, Array(2).fill(['/v1/runs', {
    session_id: 'one', input: 'hello', instructions: 'fixture context',
  }]));
});
