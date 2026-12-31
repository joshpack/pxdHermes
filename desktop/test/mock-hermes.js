// Small stand-in for the Hermes 1.0.7 API server, using the event and response shapes from its source.
// Run alone with: node test/mock-hermes.js 8642 testkey
'use strict';
const http = require('http');

function start(port = 0, key = 'testkey') {
  const sessions = new Map([['s1', { id: 's1', title: 'First chat', source: 'api_server', message_count: 2 }]]);
  const msgs = new Map([['s1', [
    { id: 1, role: 'user', content: 'hello' }, { id: 2, role: 'assistant', content: 'Hi! ```\ncode\n```' }]]]);
  // Hermes stores the schedule string parsed: cron, interval or a one-off run.
  const asSchedule = (x) => (/^\d{4}-\d\d-\d\dT/.test(x) ? { kind: 'once', run_at: x, display: x } : /^every /.test(x) ? { kind: 'interval', minutes: 60, display: x } : { kind: 'cron', expr: x, display: x });
  const jobs = [{ id: 'j1', name: 'Daily check', prompt: 'check disk', schedule_display: 'every 1d', enabled: true }];
  const runs = new Map();
  const seen = [];
  const lastRun = {};

  const server = http.createServer(async (req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url !== '/health' && !req.url.startsWith('/repos/') && req.headers.authorization !== `Bearer ${key}`) return send(401, { error: { message: 'Invalid API key' } });
    let body = '';
    for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : {};
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    let m;
    if (p === '/health') return send(200, { status: 'ok' });
    if (p === '/api/sessions' && req.method === 'GET') {
      // Like Hermes: subagent sessions are internal children, listed only with source=subagent&include_children=true.
      const wantSubs = u.searchParams.get('source') === 'subagent' && u.searchParams.get('include_children') === 'true';
      return send(200, { object: 'list', data: [...sessions.values()].filter((x) => (x.source === 'subagent') === wantSubs) });
    }
    if (p === '/api/sessions' && req.method === 'POST') {
      if (lastRun.createDelay) await new Promise((resolve) => setTimeout(resolve, lastRun.createDelay));
      const id = `api_${sessions.size + 1}`; const s = { id, title: json.title || null, message_count: 0 };
      sessions.set(id, s); msgs.set(id, []); return send(201, { object: 'hermes.session', session: s });
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1]);
      if (!sessions.has(id)) return send(404, { error: { message: 'Session not found' } });
      if (req.method === 'PATCH') { Object.assign(sessions.get(id), json); return send(200, sessions.get(id)); }
      if (req.method === 'DELETE') { sessions.delete(id); return send(200, { deleted: true }); }
      return send(200, sessions.get(id));
    }
    if ((m = p.match(/^\/api\/sessions\/([^/]+)\/messages$/))) { const id = decodeURIComponent(m[1]); if (!sessions.has(id)) return send(404, { error: { message: "Session not found" } }); return send(200, { object: "list", data: msgs.get(id) }); }
    if (p === '/v1/runs' && req.method === 'POST') {
      const id = `run_${runs.size + 1}`; runs.set(id, { input: json.input, session_id: json.session_id });
      lastRun.steers = runs.get(id).steers = [];
      lastRun.body = json;
      return send(202, { run_id: id, status: 'started' });
    }
    if (req.method === 'POST' && (m = p.match(/^\/v1\/runs\/([^/]+)\/steer$/))) {
      if (!runs.has(m[1]) || json.input === 'too late') return send(409, { error: { message: 'Run closed' } });
      runs.get(m[1]).steers.push(json.input);
      return send(200, { run_id: m[1], accepted: true });
    }
    if (req.method === "GET" && (m = p.match(/^\/v1\/runs\/([^/]+)$/))) {
      const r = runs.get(m[1]); if (!r) return send(404, { error: { message: "no run" } });
      return send(200, { run_id: m[1], status: "running", execution_generation: 1,
        pending_controls: r.waiting ? [{ kind: "approval", prompt_id: "req1", execution_generation: 1, choices: ["once", "deny", "session", "always"] }] : [] });
    }
    if ((m = p.match(/^\/v1\/runs\/([^/]+)\/approval$/))) {
      const r = runs.get(m[1]); if (!r?.waiting) return send(409, { error: { message: 'Run has no pending approval' } });
      if (json.execution_generation !== 1 || json.request_id !== "req1") return send(409, { error: { message: "stale" } });
      lastRun.choice = json.choice; r.waiting(json.choice); return send(200, { object: 'hermes.run.approval_response', run_id: m[1], choice: json.choice, resolved: 1 });
    }
    if ((m = p.match(/^\/v1\/runs\/([^/]+)\/stop$/))) { const r = runs.get(m[1]); if (r) r.stopped = true; return send(200, { status: 'stopping' }); }
    if ((m = p.match(/^\/v1\/runs\/([^/]+)\/events$/))) {
      const runId = m[1]; const r = runs.get(runId);
      if (!r) return send(404, { error: { message: 'Run not found' } });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const ev = (name, f = {}) => res.write(`data: ${JSON.stringify({ event: name, run_id: runId, timestamp: Date.now() / 1000, ...f })}\n\n`);
      const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
      ev('run.started');
      if (/fail/.test(r.input)) {
        // The reply ends first and the subagent keeps going in the background, then its run fails: Hermes still
        // ends it with end_reason agent_close, and closes the transcript with a failed_turn notice.
        ev('tool.started', { tool: 'delegate_task', preview: 'Summarize the logs', tool_call_id: 'f1' });
        const subId = `subf_${runId}`; const t0 = Date.now() / 1000;
        sessions.set(subId, { id: subId, source: 'subagent', model: 'claude-haiku-5-5', parent_session_id: r.session_id, started_at: t0, last_active: t0, ended_at: null,
          title: 'Subagent', preview: 'CONTEXT:\nTest.\n\nTASK:\nSummarize the logs', tool_call_count: 0, message_count: 1 });
        msgs.set(subId, [{ role: 'user', content: 'CONTEXT:\nTest.\n\nTASK:\nSummarize the logs' }]);
        ev('tool.completed', { tool: 'delegate_task', duration: 0.1, error: false, preview: '', tool_call_id: 'f1' });
        msgs.get(r.session_id)?.push({ role: 'user', content: r.input }, { role: 'assistant', content: 'One subagent is running.' });
        ev('message.delta', { delta: 'One subagent is running.' });
        ev('run.completed', { output: 'One subagent is running.', runtime: { provider: 'commandcode-anthropic', model: 'claude-sonnet-5-5' } });
        res.end(': stream closed\n\n');
        setTimeout(() => {
          msgs.get(subId).push({ role: 'assistant', content: 'Your request was not processed. Send it again if you still want me to carry it out.', display_kind: 'failed_turn' });
          Object.assign(sessions.get(subId), { ended_at: Date.now() / 1000, end_reason: 'agent_close' });
        }, Number(process.env.MOCK_SUBAGENT_MS || 1500));
        return undefined;
      }
      // todo_list as Hermes stores it: the run stream carries no result, the full list is in the chat's messages.
      const partialPlan = r.input === 'second task with partial plan metadata';
      const plan = (st) => [['1', 'Read the PR workflow'], ['2', 'Check the test logs'], ['3', 'Clean up /tmp/x']].map(([id, content], i) => ({ id, content, status: st[i] }));
      const todo = async (callId, st, merge) => {
        callId = `${runId}-${callId}`;
        ev('tool.started', { tool: 'todo_list', preview: `${merge ? 'updating' : 'planning'} 3 task(s)`, tool_call_id: callId });
        const items = plan(st);
        const rows = [
          { role: 'assistant', content: '', tool_calls: [{ id: callId, type: 'function', function: { name: 'todo_list', arguments: JSON.stringify({ todos: items, merge }) } }] },
          { role: 'tool', tool_name: 'todo_list', tool_call_id: callId, timestamp: partialPlan && callId.endsWith('p4') ? null : 1700000000 + 12 * Number(callId.slice(-1)), content: JSON.stringify({ todos: items, revision: 1, summary: { total: 3 } }) }];
        const transcript = msgs.get(r.session_id);
        if (partialPlan && callId.endsWith('p1')) {
          const index = transcript.length;
          setTimeout(() => transcript.splice(index, 0, ...rows), 850);
        } else if (partialPlan && callId.endsWith('p4')) setTimeout(() => transcript.push(...rows), 1250);
        else transcript.push(...rows);
        ev('tool.completed', { tool: 'todo_list', duration: 0, error: false, preview: '', tool_call_id: callId });
        await wait(partialPlan && callId.endsWith('p2') ? 1500 : Number(process.env.MOCK_PLAN_MS || 300));
      };
      if (!r.planned) msgs.get(r.session_id)?.push({ role: 'user', content: Array.isArray(r.input) ? r.input.at(-1).content : r.input });
      await todo('p1', ['in_progress', 'pending', 'pending'], false);
      for (const d of ['Let me ', 'check.']) { ev('message.delta', { delta: d }); await wait(20); }
      ev("tool.started", { tool: "skill_view", preview: "github-pr-workflow", tool_call_id: "c1" });
      await wait(20);
      ev("tool.completed", { tool: "skill_view", duration: 0.2, error: false, preview: "skill text", tool_call_id: "c1" });
      ev('tool.started', { tool: 'browser_navigate', preview: 'https://example.test', tool_call_id: 'browser-check' });
      ev('tool.completed', { tool: 'browser_navigate', duration: 1, error: false, tool_call_id: 'browser-check' });
      // Real chat runs carry no subagent.* events (gateway/session_api_turn.py wires only tool start/complete),
      // so a subagent shows up as a delegate_task call plus a child session in the subagent listing.
      await todo('p2', ['completed', 'in_progress', 'pending'], true);
      ev('tool.started', { tool: 'delegate_task', preview: 'Check the test logs', tool_call_id: 'c2' });
      const subId = `sub_${runId}`; const t0 = Date.now() / 1000;
      ev('subagent.start', { subagent_id: `pending_${runId}`, goal: 'Check the test logs', model: 'gpt-6-luna' });
      sessions.set(subId, { id: subId, source: 'subagent', model: 'gpt-6-luna', parent_session_id: r.session_id, started_at: t0, last_active: t0, ended_at: null,
        title: 'Subagent: CONTEXT: #1', preview: 'CONTEXT:\nWork in the repo.\n\nTASK:\nCheck the test logs', tool_call_count: 0, message_count: 2 });
      msgs.set(subId, [{ role: 'user', content: 'CONTEXT:\nWork in the repo.\n\nTASK:\nCheck the test logs' },
        { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'terminal', arguments: JSON.stringify({ command: 'npm test' }) } }] }]);
      lastRun.subagentLive = true;
      await wait(Number(process.env.MOCK_SUBAGENT_MS || 1500));
      Object.assign(sessions.get(subId), { ended_at: Date.now() / 1000, end_reason: 'agent_close', tool_call_count: 3 });
      lastRun.subagentLive = false;
      ev('tool.completed', { tool: 'delegate_task', duration: 1.5, error: false, preview: 'Logs are clean.', tool_call_id: 'c2' });
      await todo('p3', ['completed', 'completed', 'in_progress'], true);
      for (const [id, label, exit] of [['review-ok', 'review-gpt62', 0], ['review-error', 'review-claude', 1], ['review-truncated', 'review-gpt62', 0]]) {
        const command = `PXD_AGENT_HANDOFF=${label} review PRIVATE_BRIEF`;
        ev('tool.started', { tool: 'terminal', preview: command, tool_call_id: id });
        await wait(id === 'review-ok' ? 1000 : 400);
        const content = JSON.stringify({ output: id === 'review-truncated' ? 'x'.repeat(600) : 'PRIVATE_OUTPUT', exit_code: exit, error: null });
        msgs.get(r.session_id)?.push({ role: 'tool', tool_name: 'terminal', tool_call_id: id, content });
        ev('tool.completed', { tool: 'terminal', preview: id === 'review-ok' ? '' : content.length > 500 ? content.slice(0, 497) + '...' : content, tool_call_id: id });
      }
      ev('tool.started', { tool: 'terminal', preview: 'rm -rf /tmp/x' });
      await wait(300);
      res.write(': keepalive\n\n');
      const choice = await new Promise((ok) => {
        r.waiting = ok;
        // Session-bound runs (every run this app starts) carry prompt_id, not request_id (gateway/session_pending_controls.py).
        ev('approval.request', { kind: 'approval', prompt_id: 'req1', execution_generation: 1, command: 'rm -rf /tmp/x', description: 'recursive delete', choices: ['once', 'deny', 'session', 'always'] });
      });
      for (const text of r.steers) msgs.get(r.session_id)?.push({ role: 'user', content: `[OUT-OF-BAND USER MESSAGE — test]\n${text}\n[/OUT-OF-BAND USER MESSAGE]` });
      ev('approval.responded', { choice });
      ev('tool.completed', { tool: 'terminal', duration: 0.1, error: choice === 'deny', preview: choice === 'deny' ? 'BLOCKED: denied' : 'ok' });
      const out = `Done (${choice}).\n\n### Fallback Chain (ordered)\n\n| Order | Provider | Model |\n|---|---|---|\n| 1 | \`openrouter\` (free) | \`nemotron\` |\n| 2 | \`custom\` | **glm-5.3** |\n\n- item one\n- item two\n\n\`\`\`python\ndef hi():\n    return 1\n\`\`\`\n\n[link](https://example.com) <img src=x onerror=alert(1)><script>alert(2)</script>`;
      await todo('p4', ['completed', 'completed', 'completed'], true);
      msgs.get(r.session_id)?.push({ role: 'assistant', content: out });
      ev('run.completed', { output: out, ...(choice === 'once' ? { usage: { input_tokens: 1200, output_tokens: 34, total_tokens: 1234 } } : {}), runtime: { provider: 'openai-codex', model: partialPlan ? '' : 'gpt-6.3-astra-served', route_source: 'raw_request' } });
      res.end(': stream closed\n\n');
      return undefined;
    }
    // Stands in for GitHub's latest-release API for the app's update check.
    if (p === '/repos/joshpack/pxdHermes/releases/latest') {
      return send(200, { tag_name: 'v9.9.9', body: 'Mock release notes', html_url: 'http://127.0.0.1/rel',
        assets: [{ name: 'pxd-Hermes-9.9.9-x86_64.AppImage', browser_download_url: 'http://127.0.0.1/a', size: 1 }, { name: 'SHA256SUMS', browser_download_url: 'http://127.0.0.1/s' }] });
    }
    if (p === '/api/jobs' && req.method === 'GET') return send(200, { jobs });
    if (p === '/api/jobs' && req.method === 'POST') {
      if (!json.name) return send(400, { error: 'Name is required' });
      const j = { id: `j${jobs.length + 1}`, enabled: true, ...json, schedule: asSchedule(json.schedule) }; jobs.push(j); lastRun.job = json; return send(200, { job: j });
    }
    if ((m = p.match(/^\/api\/jobs\/([^/]+)$/)) && req.method === 'PATCH') {
      const j = jobs.find((x) => x.id === m[1]); if (!j) return send(404, { error: 'Job not found' });
      Object.assign(j, json, json.schedule ? { schedule: asSchedule(json.schedule) } : {}); lastRun.jobPatch = json; return send(200, { job: j });
    }
    if ((m = p.match(/^\/api\/jobs\/([^/]+)\/(pause|resume|run)$/))) {
      const j = jobs.find((x) => x.id === m[1]); if (!j) return send(404, { error: 'Job not found' });
      if (m[2] !== 'run') j.enabled = m[2] === 'resume'; return send(200, { job: j });
    }
    if ((m = p.match(/^\/api\/jobs\/([^/]+)$/)) && req.method === 'DELETE') {
      const i = jobs.findIndex((x) => x.id === m[1]); jobs.splice(i, 1); return send(200, { ok: true });
    }
    if (p === '/api/model/options') return send(200, { model: 'gpt-6.2-sol', provider: 'openai-codex', providers: [
      { slug: 'openai-codex', name: 'ChatGPT or Codex Subscription', is_current: true, authenticated: true, models: ['gpt-6.2-sol', 'gpt-6.3-astra'],
        capabilities: { 'gpt-6.2-sol': { fast: false, reasoning: false }, 'gpt-6.3-astra': { fast: true, reasoning: true, ultrafast: true, can_disable_reasoning: true, persistent_reasoning: true } }, usage: { windows: [{ label: 'Session', used_percent: 6, resets_at: new Date(Date.now() + 3 * 3600e3).toISOString(), scope: 'account' }, { label: 'Weekly', used_percent: 85, resets_at: new Date(Date.now() + 5 * 86400e3).toISOString(), scope: 'account' }] } },
      { slug: 'openrouter', name: 'OpenRouter', is_current: false, authenticated: true, models: ['nvidia/nemotron-3-ultra-550b-a55b:free', 'locked/model'], unavailable_models: ['locked/model'] },
      // CommandCode as Hermes lists it: the whole catalog, Claude on both routes, models the plan refuses included.
      { slug: 'commandcode', name: 'CommandCode', is_current: false, authenticated: true, models: ['deepseek/deepseek-v4-flash', 'gpt-5.5', 'claude-sonnet-5-5'],
        capabilities: { 'deepseek/deepseek-v4-flash': { fast: false, reasoning: true } }, usage: { accounts: [{ windows: [] }] } },
      { slug: 'commandcode-anthropic', name: 'CommandCode (Anthropic)', is_current: false, authenticated: true, models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
        capabilities: { 'claude-sonnet-5-5': { fast: false, reasoning: true }, 'claude-haiku-5-5': { fast: false, reasoning: true } } },
      { slug: 'anthropic', name: 'Anthropic', authenticated: false, models: [] }] });
    if (p === '/v1/capabilities') return send(200, { features: { run_approval_response: true, audio_api: false } });
    if (p === '/v1/skills') return send(200, [{ name: 'github', description: 'GitHub work', category: 'dev' }]);
    if (p === '/v1/toolsets') return send(200, [{ name: 'core', label: 'Core', description: 'Files and terminal', enabled: true }]);
    return send(404, { error: { message: `no route ${req.method} ${p}` } });
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, port: server.address().port, seen, jobs, lastRun, sessions, msgs })));
}

module.exports = { start };
if (require.main === module) start(Number(process.argv[2] || 8642), process.argv[3] || 'testkey').then((s) => console.log(`mock Hermes on ${s.port}`));
