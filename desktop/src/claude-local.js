// "Local Claude": the same chat, talking to Claude Code on one of your own machines over SSH.
// Each message runs `claude -p` in stream-json mode on that machine (no server is installed there); its
// output is turned into the run events the Hermes chat already draws (message.delta, tool.started, ...),
// and its permission prompts become the chat's approval cards. Chats are Claude Code's own sessions, so
// they can also be resumed from a terminal on that machine.
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const HELPER = fs.readFileSync(path.join(__dirname, 'claude-remote.py'), 'utf8');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROVIDER = 'claude-code';
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const RUN_PREFIX = 'lc_';

// Claude Code tool names -> the names the chat already labels. Keep in step with TOOL_NAMES in claude-remote.py.
const TOOL_NAMES = { Bash: 'terminal', BashOutput: 'process', KillShell: 'process', Read: 'read_file', Write: 'write_file',
  Edit: 'patch', MultiEdit: 'patch', NotebookEdit: 'patch', Grep: 'search_files', Glob: 'search_files',
  WebSearch: 'web_search', WebFetch: 'web_extract', TodoWrite: 'todo', Task: 'delegate_task', Agent: 'delegate_task', Skill: 'skill_view' };
const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate']);
const AGENT_TOOLS = new Set(['Task', 'Agent']);
function toolName(n) {
  if (TASK_TOOLS.has(n)) return 'todo';
  if (TOOL_NAMES[n]) return TOOL_NAMES[n];
  if (/^mcp__/.test(n)) return `mcp_${n.slice(5).replace(/__/g, '_')}`;
  return n || 'tool';
}
function preview(input) {
  const i = input && typeof input === 'object' ? input : {};
  for (const k of ['command', 'file_path', 'path', 'notebook_path', 'pattern', 'query', 'url', 'skill', 'description', 'subject', 'prompt']) {
    if (typeof i[k] === 'string' && i[k]) return i[k];
  }
  return '';
}
const resultText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x?.type === 'text' ? x.text : '')).join('') : '');
const clip = (s, n) => { s = String(s || ''); return s.length > n ? `${s.slice(0, n)}\n…` : s; };

// The checklist: TodoWrite sends the whole list; TaskCreate/TaskUpdate change one task at a time.
function applyTodo(tasks, name, input, result) {
  const i = input && typeof input === 'object' ? input : {};
  if (name === 'TodoWrite' && Array.isArray(i.todos)) {
    tasks.clear();
    i.todos.forEach((t, n) => { if (t && typeof t === 'object') tasks.set(String(t.id || n + 1), { content: String(t.content || ''), status: String(t.status || 'pending') }); });
  } else if (name === 'TaskCreate') {
    const id = /#(\d+)/.exec(resultText(result))?.[1] || String(tasks.size + 1);
    tasks.set(id, { content: String(i.subject || i.description || 'Task'), status: 'pending' });
  } else if (name === 'TaskUpdate') {
    const id = String(i.taskId ?? i.id ?? '');
    const t = tasks.get(id); if (!t) return null;
    if (i.status === 'deleted') tasks.delete(id);
    else { if (typeof i.status === 'string') t.status = i.status; if (typeof i.subject === 'string') t.content = i.subject; }
  } else return null;
  return JSON.stringify({ todos: [...tasks].map(([id, t]) => ({ id, ...t })) });
}

// Everything that reaches the remote shell is checked against a narrow character set, then quoted.
// "Bash(git status)" -> { toolName: 'Bash', ruleContent: 'git status' }
const ruleOf = (r) => { const m = /^([^(]+)\((.*)\)$/s.exec(r); return m ? { toolName: m[1], ruleContent: m[2] } : { toolName: r }; };
const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
function settings(cfg) {
  const c = {
    host: String(cfg.claudeHost || '').trim(), user: String(cfg.claudeUser || '').trim(), key: String(cfg.claudeKey || '').trim(),
    dir: String(cfg.claudeDir || '').trim() || '~', bin: String(cfg.claudeBin || '').trim() || '~/.local/bin/claude', port: cfg.claudePort,
  };
  if (!c.host) throw new Error('Set the Local Claude SSH host in Settings first.');
  if (!/^[A-Za-z0-9.:_-]+$/.test(c.host)) throw new Error('The Local Claude host has characters that are not allowed.');
  if (c.user && !/^[A-Za-z0-9._-]+$/.test(c.user)) throw new Error('The Local Claude user name has characters that are not allowed.');
  for (const [k, label] of [['dir', 'folder'], ['bin', 'Claude path']]) {
    if (!/^~?[A-Za-z0-9_./-]*$/.test(c[k]) || c[k].includes('..')) throw new Error(`The Local Claude ${label} has characters that are not allowed.`);
  }
  return c;
}
// A path that starts with ~ stays unquoted up to the first slash so the remote shell expands it.
const shPath = (p) => (p === '~' ? '~' : p.startsWith('~/') ? `~/${shq(p.slice(2))}` : shq(p));

function sshSpawn(cfg, command) {
  const c = settings(cfg);
  const a = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=20'];
  if (c.port) a.push('-p', String(c.port));
  if (c.key) a.push('-i', c.key);
  a.push(c.user ? `${c.user}@${c.host}` : c.host, command);
  return spawn('ssh', a, { windowsHide: true });
}

class ClaudeLocal {
  // `spawnRemote(cfg, command)` runs a shell command on the Claude machine; tests swap it for a local fake.
  constructor({ spawnRemote = sshSpawn } = {}) {
    this.spawnRemote = spawnRemote;
    this.runs = new Map();       // run id -> run
    this.fresh = new Set();      // session ids made here that Claude Code has not written yet
    this.chatRules = new Map();  // session id -> tool rules allowed "for this chat"
    this.tasks = new Map();      // session id -> Map of checklist tasks
    this.subagents = new Map();  // subagent (Agent tool call) id -> row, like Hermes's subagent sessions
    this.defaultModel = '';
    this.rateLimits = null;
  }

  exec(cfg, command, input, timeoutMs = 30000) {
    return new Promise((ok, bad) => {
      let p;
      try { p = this.spawnRemote(cfg, command); } catch (e) { bad(e); return; }
      let out = ''; let err = '';
      const t = setTimeout(() => { p.kill(); bad(new Error('Local Claude did not answer in time')); }, timeoutMs);
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', (e) => { clearTimeout(t); bad(e); });
      p.on('close', (code) => { clearTimeout(t); code === 0 ? ok(out) : bad(new Error(err.trim().split('\n').pop() || `exited with ${code}`)); });
      p.stdin.end(input == null ? undefined : input);
    });
  }

  async helper(cfg, ...args) {
    const c = settings(cfg);
    const out = await this.exec(cfg, `python3 - ${args.map((a) => (a === '__DIR__' ? shPath(c.dir) : shq(a))).join(' ')}`, HELPER);
    try { return JSON.parse(out); } catch { throw new Error('Local Claude sent something unexpected'); }
  }

  // ---------- the calls the chat makes (same names and shapes as api.js) ----------
  async health(cfg) {
    const c = settings(cfg);
    const out = await this.exec(cfg, `${shPath(c.bin)} --version && ${shPath(c.bin)} auth status`, null, 20000);
    const version = /^(\S+)/.exec(out.trim())?.[1] || '';
    let auth = null; try { auth = JSON.parse(out.slice(out.indexOf('{'))); } catch { /* older CLI */ }
    if (auth && auth.loggedIn === false) throw new Error('Claude Code is not signed in on that machine. Run `claude auth login` there.');
    return { status: 'ok', version, plan: auth?.subscriptionType || '' };
  }

  async listSessions(cfg) {
    const res = await this.helper(cfg, 'list', '__DIR__');
    const busy = new Set([...this.runs.values()].filter((r) => !r.done).map((r) => r.sessionId));
    for (const s of res.data || []) { this.fresh.delete(s.id); if (busy.has(s.id)) s.last_active = Date.now() / 1000; }
    return res;
  }

  createSession() {
    const id = crypto.randomUUID();
    this.fresh.add(id);
    return { id };
  }

  renameSession(cfg, id, title) {
    if (!UUID.test(id)) throw new Error('Unknown chat');
    return this.helper(cfg, 'rename', '__DIR__', id, Buffer.from(String(title), 'utf8').toString('base64'));
  }

  async deleteSession(cfg, id) {
    if (!UUID.test(id)) throw new Error('Unknown chat');
    if ([...this.runs.values()].some((r) => r.sessionId === id && !r.done)) throw new Error('Stop Claude in this chat first.');
    this.fresh.delete(id); this.chatRules.delete(id); this.tasks.delete(id);
    return this.helper(cfg, 'delete', '__DIR__', id);
  }

  async messages(cfg, id) {
    const sub = this.subagents.get(id);
    if (sub) return { data: sub.messages };
    if (!UUID.test(id)) throw new Error('Unknown chat');
    if (this.fresh.has(id)) return { data: this.liveRows(id) };
    const res = await this.helper(cfg, 'messages', '__DIR__', id);
    // While Claude works, its newest checklist may not be on disk yet: add what this run has seen.
    const seen = new Set((res.data || []).filter((m) => m.role === 'tool').map((m) => m.tool_call_id));
    // Pick the checklist back up after a restart, so a later TaskUpdate has the tasks it refers to.
    const last = (res.data || []).filter((m) => m.role === 'tool' && m.tool_name === 'todo').pop();
    if (last && !this.tasks.has(id)) {
      try { this.tasks.set(id, new Map(JSON.parse(last.content).todos.map((t) => [String(t.id), { content: t.content, status: t.status }]))); } catch { /* not a list */ }
    }
    res.data = [...(res.data || []), ...this.liveRows(id).filter((m) => !seen.has(m.tool_call_id))];
    return res;
  }

  liveRows(id) {
    return [...this.runs.values()].filter((r) => r.sessionId === id).flatMap((r) => r.liveRows);
  }

  models() {
    const capabilities = Object.fromEntries(MODELS.map((m) => [m, { reasoning: !/haiku/.test(m), reasoning_efforts: EFFORTS }]));
    const usage = { windows: [] };
    const w = this.rateLimits?.unifiedWindows;
    for (const [key, label] of [['five_hour', 'Session (5 hours)'], ['seven_day', 'Week']]) {
      const x = w?.[key];
      if (x && typeof x.utilization === 'number') usage.windows.push({ label, used_percent: x.utilization * 100, resets_at: x.resetsAt ? new Date(x.resetsAt * 1000).toISOString() : null });
    }
    return {
      model: this.defaultModel || null, provider: PROVIDER,
      providers: [{ slug: PROVIDER, name: 'Claude Code', authenticated: true, is_current: true, models: MODELS, capabilities, usage }],
    };
  }

  listSubagents() {
    const now = Date.now() / 1000;
    for (const [id, s] of this.subagents) if (s.ended_at && now - s.ended_at > 3600) this.subagents.delete(id);
    return { data: [...this.subagents.values()].map(({ messages, ...row }) => row).reverse() };
  }

  getRun(_cfg, runId) {
    const r = this.runs.get(runId);
    if (!r) { const e = new Error('404: run not found'); e.status = 404; throw e; }
    return { run_id: runId, status: r.done ? r.status : 'running' };
  }

  startRun(cfg, sessionId, input, model, modelOptions) {
    const c = settings(cfg);
    if (!UUID.test(sessionId)) throw new Error('Unknown chat');
    if ([...this.runs.values()].some((r) => r.sessionId === sessionId && !r.done)) throw new Error('Claude is already working in this chat.');
    const runId = RUN_PREFIX + crypto.randomBytes(12).toString('hex');
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-prompt-tool', 'stdio', '--disallowedTools', 'AskUserQuestion'];
    args.push(this.fresh.has(sessionId) ? '--session-id' : '--resume', sessionId);
    if (model?.model && MODELS.includes(model.model)) args.push('--model', model.model);
    const effort = modelOptions?.reasoning?.effort;
    if (EFFORTS.includes(effort)) args.push('--effort', effort);
    const rules = [...(this.chatRules.get(sessionId) || [])];
    if (rules.length) args.push('--allowedTools', ...rules);
    const command = `cd ${shPath(c.dir)} && exec ${shPath(c.bin)} ${args.map(shq).join(' ')}`;
    const proc = this.spawnRemote(cfg, command);
    const run = { runId, sessionId, cfg, proc, done: false, status: 'running', events: [], send: null, closed: false, text: '', model: model?.model || '',
      pending: new Map(), calls: new Map(), blocks: new Map(), liveRows: [], stderr: '', buf: '' };
    this.runs.set(runId, run);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      run.buf += d;
      let i;
      while ((i = run.buf.indexOf('\n')) >= 0) {
        const line = run.buf.slice(0, i).trim(); run.buf = run.buf.slice(i + 1);
        if (!line) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        try { this.onLine(run, o); } catch (e) { console.error('pxd Hermes: Local Claude event:', e.message); }
      }
    });
    proc.stderr.on('data', (d) => { run.stderr = (run.stderr + d).slice(-4000); });
    proc.on('error', (e) => { run.stderr += e.message; });
    proc.on('close', () => {
      if (!run.done) {
        const why = run.stderr.trim().split('\n').filter(Boolean).pop();
        this.finish(run, run.stopping ? 'cancelled' : 'failed', run.stopping ? {} : { error: why ? `Local Claude stopped: ${why}` : 'Local Claude stopped without an answer.' });
      }
      this.fresh.delete(sessionId);
      run.closed = true; run.proc = null;
      this.emit(run, { event: 'client.closed' });
      setTimeout(() => this.runs.delete(runId), 10 * 60 * 1000).unref?.();
    });
    this.write(run, { type: 'user', message: { role: 'user', content: String(input) }, parent_tool_use_id: null, session_id: sessionId });
    return { run_id: runId, status: 'running' };
  }

  // The window asks for a run's events right after startRun returns; anything sent before that waits here.
  stream(runId, send) {
    const r = this.runs.get(runId);
    if (!r) { send({ event: 'client.error', error: 'This Local Claude run is gone.' }); send({ event: 'client.closed' }); return; }
    r.send = send;
    for (const ev of r.events.splice(0)) send(ev);
  }

  emit(run, ev) { if (run.send) run.send(ev); else run.events.push(ev); }
  write(run, obj) { try { if (run.proc && !run.proc.stdin.destroyed) run.proc.stdin.write(`${JSON.stringify(obj)}\n`); } catch { /* process gone */ } }

  finish(run, status, extra) {
    if (run.done) return;
    run.done = true; run.status = status;
    for (const id of run.pending.keys()) this.emit(run, { event: 'approval.responded', request_id: id });
    run.pending.clear();
    for (const s of this.subagents.values()) if (s.runId === run.runId && !s.ended_at) { s.ended_at = Date.now() / 1000; s.end_reason = status === 'completed' ? 'agent_close' : status; }
    this.emit(run, { event: `run.${status}`, ...extra });
    try { run.proc?.stdin.end(); } catch { /* gone */ }
  }

  onLine(run, o) {
    const now = Date.now() / 1000;
    const sub = o.parent_tool_use_id ? this.subagents.get(o.parent_tool_use_id) : null;
    switch (o.type) {
      case 'system':
        if (o.subtype === 'init') { if (o.model) { run.model = o.model; if (!this.defaultModel) this.defaultModel = o.model; } this.fresh.delete(run.sessionId); }
        return;
      case 'rate_limit_event': if (o.rate_limit_info) this.rateLimits = o.rate_limit_info; return;
      case 'stream_event': {
        if (o.parent_tool_use_id) return;
        const e = o.event || {};
        if (e.type === 'content_block_start') run.blocks.set(e.index, { type: e.content_block?.type, text: '' });
        else if (e.type === 'content_block_delta') {
          const b = run.blocks.get(e.index);
          if (e.delta?.type === 'text_delta' && e.delta.text) {
            // Two replies in a row with no tool between them share one bubble, a paragraph apart.
            const delta = run.gap ? `\n\n${e.delta.text}` : e.delta.text;
            run.gap = false; run.text += delta; this.emit(run, { event: 'message.delta', delta });
          }
          else if (e.delta?.type === 'thinking_delta' && b) b.text += e.delta.thinking || '';
        } else if (e.type === 'content_block_stop') {
          const b = run.blocks.get(e.index); run.blocks.delete(e.index);
          if (b?.type === 'thinking' && b.text.trim()) this.emit(run, { event: 'reasoning.available', text: b.text });
        } else if (e.type === 'message_start' && run.text && !run.afterTool) run.gap = true;
        else if (e.type === 'message_start') run.afterTool = false;
        return;
      }
      case 'assistant': {
        const blocks = Array.isArray(o.message?.content) ? o.message.content : [];
        if (sub) {
          sub.last_active = now; if (o.message?.model && o.message.model !== '<synthetic>') sub.model = o.message.model;
          const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
          const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, function: { name: toolName(b.name), arguments: JSON.stringify({ command: preview(b.input) }) } }));
          sub.tool_call_count += calls.length;
          sub.messages.push({ role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls } : {}), timestamp: now });
          return;
        }
        if (o.message?.model && o.message.model !== '<synthetic>') run.model = o.message.model;
        if (o.error && !run.text) {
          const t = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
          if (t) run.apiError = t;
        }
        for (const b of blocks) {
          if (b.type !== 'tool_use') continue;
          run.calls.set(b.id, { name: b.name, input: b.input, started: now });
          run.afterTool = true; run.gap = false;
          if (AGENT_TOOLS.has(b.name)) {
            const goal = String(b.input?.description || preview(b.input) || 'Delegated task');
            this.subagents.set(b.id, { id: b.id, source: 'subagent', parent_session_id: run.sessionId, runId: run.runId, title: goal, preview: goal,
              model: b.input?.model || '', started_at: now, last_active: now, ended_at: null, end_reason: null, tool_call_count: 0,
              messages: [{ role: 'user', content: String(b.input?.prompt || goal), timestamp: now }] });
            this.emit(run, { event: 'subagent.start', subagent_id: b.id, child_session_id: b.id, goal, preview: goal });
          } else {
            this.emit(run, { event: 'tool.started', tool: toolName(b.name), tool_call_id: b.id, preview: preview(b.input) });
          }
        }
        return;
      }
      case 'user': {
        const blocks = Array.isArray(o.message?.content) ? o.message.content : [];
        for (const b of blocks) {
          if (b.type !== 'tool_result') continue;
          if (sub) { sub.last_active = now; sub.messages.push({ role: 'tool', tool_call_id: b.tool_use_id, content: clip(resultText(b.content), 4000), timestamp: now }); continue; }
          const call = run.calls.get(b.tool_use_id); if (!call) continue;
          const text = resultText(b.content);
          const duration = now - call.started;
          if (AGENT_TOOLS.has(call.name)) {
            const s = this.subagents.get(b.tool_use_id);
            if (s) { s.ended_at = now; s.end_reason = b.is_error ? 'failed' : 'agent_close'; s.messages.push({ role: 'assistant', content: text, timestamp: now }); }
            this.emit(run, { event: 'subagent.complete', subagent_id: b.tool_use_id, child_session_id: b.tool_use_id, status: b.is_error ? 'failed' : 'completed',
              summary: clip(text, 4000), duration_seconds: duration, tool_count: s?.tool_call_count });
            continue;
          }
          if (call.name === 'TodoWrite' || TASK_TOOLS.has(call.name)) {
            if (!this.tasks.has(run.sessionId)) this.tasks.set(run.sessionId, new Map());
            const snapshot = b.is_error ? null : applyTodo(this.tasks.get(run.sessionId), call.name, call.input, b.content);
            if (snapshot) run.liveRows.push({ role: 'tool', tool_name: 'todo', tool_call_id: b.tool_use_id, content: snapshot, timestamp: now });
            this.emit(run, { event: 'tool.completed', tool: 'todo', tool_call_id: b.tool_use_id, ...(snapshot ? {} : { error: true }) });
            continue;
          }
          this.emit(run, { event: 'tool.completed', tool: toolName(call.name), tool_call_id: b.tool_use_id, preview: clip(text, 4000), duration, ...(b.is_error ? { error: true } : {}) });
        }
        return;
      }
      case 'control_request': return this.onControl(run, o);
      case 'result': {
        const u = o.usage || {};
        const total = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0);
        if (run.stopping) this.finish(run, 'cancelled', {});
        else if (o.is_error || o.subtype !== 'success') this.finish(run, 'failed', { error: String(o.result || run.apiError || (o.errors || []).join(' ') || 'Claude Code stopped with an error.') });
        else this.finish(run, 'completed', { output: typeof o.result === 'string' ? o.result : run.text, runtime: { model: run.model, provider: PROVIDER }, usage: { total_tokens: total } });
        return;
      }
      default:
    }
  }

  onControl(run, o) {
    const req = o.request || {};
    if (req.subtype !== 'can_use_tool') {
      this.write(run, { type: 'control_response', response: { subtype: 'error', request_id: o.request_id, error: `pxd Hermes does not handle ${req.subtype}` } });
      return;
    }
    const suggestions = Array.isArray(req.permission_suggestions) ? req.permission_suggestions : [];
    const rules = suggestions.filter((s) => s?.type === 'addRules' && s.behavior === 'allow').flatMap((s) => s.rules || [])
      .map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)).filter(Boolean);
    const input = req.input && typeof req.input === 'object' ? req.input : {};
    const command = typeof input.command === 'string' ? input.command : preview(input) || JSON.stringify(input).slice(0, 600);
    // Without suggestions from Claude Code, a command is allowed only as typed; other tools by name.
    const fallback = req.tool_name === 'Bash' && typeof input.command === 'string' ? `Bash(${input.command})` : req.tool_name;
    const choices = ['once', 'session', 'always', 'deny'];
    run.pending.set(o.request_id, { req, suggestions, rules: rules.length ? rules : [fallback] });
    this.emit(run, { event: 'approval.request', request_id: o.request_id, prompt_id: o.request_id, tool: toolName(req.tool_name),
      description: `${req.title || `Claude wants to use ${req.display_name || req.tool_name}`}${req.description ? `: ${req.description}` : ''}`,
      command, choices });
  }

  approve(_cfg, runId, choice, requestId) {
    const run = this.runs.get(runId);
    const p = run?.pending.get(requestId);
    if (!run || run.done || !p) throw new Error('Approval request is not pending for this run');
    if (!['once', 'session', 'always', 'deny'].includes(choice)) throw new Error('Unsupported approval choice');
    let response;
    if (choice === 'deny') response = { behavior: 'deny', message: 'The user denied this in pxd Hermes.' };
    else {
      response = { behavior: 'allow', updatedInput: p.req.input || {} };
      if (choice === 'session') {
        // Each message is a new `claude -p`, so "this chat" rules are kept here and passed with --allowedTools.
        const set = this.chatRules.get(run.sessionId) || new Set();
        for (const r of p.rules) if (typeof r === 'string' && r) set.add(r);
        this.chatRules.set(run.sessionId, set);
        if (p.suggestions.length) response.updatedPermissions = p.suggestions.map((s) => ({ ...s, destination: 'session' }));
      } else if (choice === 'always') {
        const perms = p.suggestions.length ? p.suggestions : [{ type: 'addRules', behavior: 'allow', rules: p.rules.map(ruleOf) }];
        response.updatedPermissions = perms.map((s) => ({ ...s, destination: 'userSettings' }));
      }
    }
    run.pending.delete(requestId);
    this.write(run, { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    this.emit(run, { event: 'approval.responded', request_id: requestId, choice });
    return { ok: true };
  }

  stopRun(_cfg, runId) {
    const run = this.runs.get(runId);
    if (!run || run.done) return { ok: true };
    run.stopping = true;
    this.write(run, { type: 'control_request', request_id: `stop_${runId}`, request: { subtype: 'interrupt' } });
    setTimeout(() => { if (!run.closed) this.kill(run); }, 8000).unref?.();
    return { ok: true };
  }

  kill(run) {
    try { run.proc?.kill(); } catch { /* gone */ }
    // The ssh client going away does not always stop Claude on the other end.
    this.exec(run.cfg, `pkill -f -- ${shq(`claude -p .*${run.sessionId}`)} ; true`, null, 10000).catch(() => {});
  }

  async stopAll() {
    for (const run of this.runs.values()) if (!run.closed) this.kill(run);
  }
}

ClaudeLocal.isRun = (id) => typeof id === 'string' && id.startsWith(RUN_PREFIX);
module.exports = { ClaudeLocal, applyTodo, toolName, settings, shq };
