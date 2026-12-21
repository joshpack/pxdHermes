// Local Claude adapter against a fake `claude -p` (stream-json), no SSH.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { ClaudeLocal, applyTodo, settings } = require('../src/claude-local');

const CFG = { claudeHost: 'claude.test', claudeUser: 'me', claudeDir: '~' };
const SID = '11111111-2222-4333-8444-555555555555';

// A fake remote process: records the command and every JSON line written to it; `say` emits lines on stdout.
function fakeRemote() {
  const procs = [];
  const spawnRemote = (_cfg, command) => {
    const p = new EventEmitter();
    p.command = command; p.sent = [];
    p.stdout = new PassThrough(); p.stderr = new PassThrough();
    let buf = '';
    p.stdin = new PassThrough();
    p.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { p.sent.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    p.say = (...objs) => { for (const o of objs) p.stdout.write(`${JSON.stringify(o)}\n`); };
    p.kill = () => p.end();
    p.end = () => { p.stdout.end(); setImmediate(() => p.emit('close', 0)); };
    procs.push(p);
    return p;
  };
  return { procs, spawnRemote };
}
const tick = () => new Promise((r) => setTimeout(r, 20));
const delta = (text) => ({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
const toolUse = (id, name, input, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', id, name, input }] } });
const toolResult = (id, content, parent = null, isError = false) => ({ type: 'user', parent_tool_use_id: parent, message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
const result = (text) => ({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 10, output_tokens: 5 } });

function collect(cl, runId) { const evs = []; cl.stream(runId, (e) => evs.push(e)); return evs; }

test('a run streams text, tools, approvals and a final answer in the chat\'s event shapes', async () => {
  const f = fakeRemote(); const cl = new ClaudeLocal({ spawnRemote: f.spawnRemote });
  const { id } = cl.createSession();
  const run = cl.startRun(CFG, id, 'hello', { provider: 'claude-code', model: 'claude-sonnet-5-5' }, { reasoning: { effort: 'high' } });
  const p = f.procs[0];
  assert.match(p.command, /^cd ~ && exec ~\/'\.local\/bin\/claude' '-p'/);
  assert.match(p.command, new RegExp(`'--session-id' '${id}'`));
  assert.match(p.command, /'--model' 'claude-sonnet-5-5'/);
  assert.match(p.command, /'--effort' 'high'/);
  assert.deepStrictEqual(p.sent[0], { type: 'user', message: { role: 'user', content: 'hello' }, parent_tool_use_id: null, session_id: id });
  p.say({ type: 'system', subtype: 'init', model: 'claude-sonnet-5-5' }, delta('Hi '));
  await tick();
  const evs = collect(cl, run.run_id); // events sent before the window asked for them are kept
  p.say(delta('there'), toolUse('t1', 'Bash', { command: 'ls' }),
    { type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, description: 'List files' } });
  await tick();
  const ask = evs.find((e) => e.event === 'approval.request');
  assert.strictEqual(ask.command, 'ls');
  assert.deepStrictEqual(ask.choices, ['once', 'session', 'always', 'deny']);
  cl.approve(CFG, run.run_id, 'session', 'r1');
  assert.deepStrictEqual(p.sent.at(-1), { type: 'control_response', response: { subtype: 'success', request_id: 'r1', response: { behavior: 'allow', updatedInput: { command: 'ls' } } } });
  p.say(toolResult('t1', 'a\nb'), result('Hi there'));
  await tick(); p.end(); await tick();
  assert.deepStrictEqual(evs.map((e) => e.event), ['message.delta', 'message.delta', 'tool.started', 'approval.request', 'approval.responded', 'tool.completed', 'run.completed', 'client.closed']);
  assert.strictEqual(evs[2].tool, 'terminal');
  assert.strictEqual(evs[5].preview, 'a\nb');
  const done = evs.find((e) => e.event === 'run.completed');
  assert.strictEqual(done.output, 'Hi there');
  assert.deepStrictEqual(done.runtime, { model: 'claude-sonnet-5-5', provider: 'claude-code' });
  assert.strictEqual(done.usage.total_tokens, 15);
  // The next message resumes the session and keeps the "this chat" rule.
  cl.startRun(CFG, id, 'again');
  assert.match(f.procs[1].command, new RegExp(`'--resume' '${id}'`));
  assert.match(f.procs[1].command, /'--allowedTools' 'Bash\(ls\)'/);
});

test('deny and stop answer Claude Code, and a stopped run ends as cancelled', async () => {
  const f = fakeRemote(); const cl = new ClaudeLocal({ spawnRemote: f.spawnRemote });
  const run = cl.startRun(CFG, SID, 'x');
  const evs = collect(cl, run.run_id); const p = f.procs[0];
  p.say({ type: 'control_request', request_id: 'r2', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/tmp/a' } } });
  await tick();
  cl.approve(CFG, run.run_id, 'deny', 'r2');
  assert.strictEqual(p.sent.at(-1).response.response.behavior, 'deny');
  assert.throws(() => cl.approve(CFG, run.run_id, 'once', 'r2'), /not pending/);
  cl.stopRun(CFG, run.run_id);
  assert.deepStrictEqual(p.sent.at(-1).request, { subtype: 'interrupt' });
  p.say({ type: 'result', subtype: 'error_during_execution', is_error: true });
  await tick(); p.end(); await tick();
  assert.ok(evs.some((e) => e.event === 'run.cancelled'));
  assert.strictEqual(cl.getRun(CFG, run.run_id).status, 'cancelled');
});

test('a run that dies without an answer reports why', async () => {
  const f = fakeRemote(); const cl = new ClaudeLocal({ spawnRemote: f.spawnRemote });
  const run = cl.startRun(CFG, SID, 'x');
  const evs = collect(cl, run.run_id);
  f.procs[0].stderr.write('ssh: connect to host claude.test port 22: Connection refused\n');
  await tick(); f.procs[0].end(); await tick();
  const failed = evs.find((e) => e.event === 'run.failed');
  assert.match(failed.error, /Connection refused/);
});

test('task tools become the plan checklist, and Agent calls become subagents', async () => {
  const f = fakeRemote(); const cl = new ClaudeLocal({ spawnRemote: f.spawnRemote });
  const run = cl.startRun(CFG, SID, 'x');
  const evs = collect(cl, run.run_id); const p = f.procs[0];
  p.say(toolUse('c1', 'TaskCreate', { subject: 'Read the code' }), toolResult('c1', 'Task #1 created successfully'),
    toolUse('c2', 'TaskUpdate', { taskId: '1', status: 'in_progress' }), toolResult('c2', 'Updated'),
    toolUse('a1', 'Agent', { description: 'Find tests', prompt: 'Look for tests' }),
    toolUse('s1', 'Grep', { pattern: 'test' }, 'a1'), toolResult('s1', 'found', 'a1'),
    toolResult('a1', [{ type: 'text', text: 'There are 3 tests' }]));
  await tick();
  assert.deepStrictEqual(evs.filter((e) => e.tool === 'todo').map((e) => e.event), ['tool.started', 'tool.completed', 'tool.started', 'tool.completed']);
  const rows = cl.liveRows(SID);
  assert.deepStrictEqual(JSON.parse(rows.at(-1).content), { todos: [{ id: '1', content: 'Read the code', status: 'in_progress' }] });
  const start = evs.find((e) => e.event === 'subagent.start');
  assert.strictEqual(start.child_session_id, 'a1'); assert.strictEqual(start.goal, 'Find tests');
  const end = evs.find((e) => e.event === 'subagent.complete');
  assert.strictEqual(end.status, 'completed'); assert.strictEqual(end.summary, 'There are 3 tests'); assert.strictEqual(end.tool_count, 1);
  const subs = cl.listSubagents().data;
  assert.strictEqual(subs[0].parent_session_id, SID); assert.ok(subs[0].ended_at); assert.strictEqual(subs[0].messages, undefined);
  assert.strictEqual((await cl.messages(CFG, 'a1')).data.length, 4);
  assert.ok(!evs.some((e) => e.event === 'tool.started' && e.tool_call_id === 's1'), 'subagent tools stay inside the subagent');
});

test('rate limits feed the plan usage in models()', async () => {
  const f = fakeRemote(); const cl = new ClaudeLocal({ spawnRemote: f.spawnRemote });
  cl.startRun(CFG, SID, 'x');
  f.procs[0].say({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.18, resetsAt: 1797831600 }, seven_day: { utilization: 0.93, resetsAt: 1797901200 } } } });
  await tick();
  const w = cl.models().providers[0].usage.windows;
  assert.deepStrictEqual(w.map((x) => [x.label, Math.round(x.used_percent)]), [['Session (5 hours)', 18], ['Week', 93]]);
});

test('settings refuse anything that could break out of the remote shell', () => {
  assert.throws(() => settings({ claudeHost: 'a;rm -rf /' }), /not allowed/);
  assert.throws(() => settings({ claudeHost: 'h', claudeDir: '~/x$(id)' }), /not allowed/);
  assert.throws(() => settings({}), /Set the Local Claude SSH host/);
  assert.strictEqual(settings({ claudeHost: 'h' }).dir, '~');
  const cl = new ClaudeLocal({ spawnRemote: () => { throw new Error('no'); } });
  assert.throws(() => cl.startRun(CFG, 'not-a-uuid', 'x'), /Unknown chat/);
});

test('TodoWrite replaces the list; unknown task updates are ignored', () => {
  const tasks = new Map();
  assert.strictEqual(applyTodo(tasks, 'TaskUpdate', { taskId: '9', status: 'completed' }, ''), null);
  const s = applyTodo(tasks, 'TodoWrite', { todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'pending' }] });
  assert.deepStrictEqual(JSON.parse(s).todos.map((t) => t.id), ['1', '2']);
});
