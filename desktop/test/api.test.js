'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { api, streamRun, makeSseParser } = require('../src/api');
const { start } = require('./mock-hermes');

test('SSE parser handles split frames, comments and multi-frame chunks', () => {
  const got = [];
  const p = makeSseParser((e) => got.push(e));
  p('data: {"event":"a"}\n\n: keepalive\n\ndata: {"ev');
  p('ent":"b"}\n');
  p('\nevent: x\ndata: {"event":"c"}\n\n');
  assert.deepStrictEqual(got.map((e) => e.event), ['a', 'b', 'c']);
});

test('full chat flow against mock Hermes', async () => {
  const { server, port, seen, lastRun } = await start();
  const cfg = { baseUrl: `http://127.0.0.1:${port}/`, apiKey: 'testkey', cfClientId: 'cid', cfClientSecret: 'csec' };
  try {
    await assert.rejects(api.listSessions({ ...cfg, apiKey: 'wrong' }), /401/);
    assert.strictEqual((await api.health(cfg)).status, 'ok');
    const s = await api.createSession(cfg);
    await api.renameSession(cfg, s.id, 'Renamed');
    assert.ok((await api.listSessions(cfg)).data.some((x) => x.title === 'Renamed'));

    const run = await api.startRun(cfg, s.id, 'clean tmp', null, null, 'Keep a todo list.');
    assert.strictEqual(lastRun.body.instructions, 'Keep a todo list.');
    const scope = require('../src/api').projectScope(cfg);
    await assert.rejects(api.steerRun(cfg, run.run_id, 'private', 'wrong'), /connection/i);
    await assert.rejects(api.steerRun(cfg, 'gone', 'more', scope), /409/);
    await api.steerRun(cfg, run.run_id, 'more', scope);
    assert.deepEqual(lastRun.steers, ['more']);
    const events = [];
    await streamRun(cfg, run.run_id, (ev) => {
      events.push(ev);
      if (ev.event === 'approval.request') {
        // Session-bound runs carry prompt_id only; it goes back as request_id.
        assert.ok(ev.prompt_id && !('request_id' in ev));
        api.approve(cfg, run.run_id, 'once', ev.request_id || ev.prompt_id);
      }
    });
    const names = events.filter((e) => e.tool !== 'todo_list' && !e.tool_call_id?.startsWith('review-') && !e.event.startsWith('subagent.')).map((e) => e.event);
    assert.deepStrictEqual(names, ['run.started', 'message.delta', 'message.delta', 'tool.started', 'tool.completed', 'tool.started', 'tool.completed', 'tool.started',
      'tool.completed', 'tool.started', 'approval.request', 'approval.responded', 'tool.completed', 'run.completed']);
    assert.deepStrictEqual(events.filter((e) => e.tool === 'browser_navigate').map((e) => e.event), ['tool.started', 'tool.completed']);
    assert.strictEqual(events.filter((e) => e.tool === 'todo_list' && e.event === 'tool.completed').length, 4);
    assert.ok(events.at(-1).output.startsWith('Done (once).'));
    const stored = (await api.messages(cfg, s.id)).data;
    assert.strictEqual(stored.filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content)).length, 3);
    assert.match(stored.filter(m => m.role === 'user')[1].content, /\nmore\n/);
    assert.deepStrictEqual(JSON.parse(stored.filter((m) => m.tool_name === 'todo_list').at(-1).content).todos.map((t) => t.status), ['completed', 'completed', 'completed']);

    // Cloudflare Access headers go on every request when set.
    const last = seen.at(-1).headers;
    assert.strictEqual(last['cf-access-client-id'], 'cid');
    assert.strictEqual(last['cf-access-client-secret'], 'csec');

    await api.deleteSession(cfg, s.id);
    await assert.rejects(api.messages(cfg, s.id), /404/);
  } finally { server.close(); }
});

test('jobs and skills', async () => {
  const { server, port } = await start();
  const cfg = { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'testkey' };
  try {
    await assert.rejects(api.createJob(cfg, { schedule: 'every 1h', prompt: 'x' }), /Name is required/);
    await api.createJob(cfg, { name: 'n', schedule: 'every 1h', prompt: 'x' });
    await api.jobAction(cfg, 'j2', 'pause');
    const jobs = (await api.listJobs(cfg)).jobs;
    assert.strictEqual(jobs.find((j) => j.id === 'j2').enabled, false);
    await api.deleteJob(cfg, 'j2');
    assert.strictEqual((await api.listJobs(cfg)).jobs.length, 1);
    assert.strictEqual((await api.skills(cfg))[0].name, 'github');
  } finally { server.close(); }
});
