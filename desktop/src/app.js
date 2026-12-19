'use strict';
const H = window.hermes;
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let current = null;      // selected session id
let activeRun = null;    // { runId, bubble, text }
const runHandlers = new Map();

// ---------- tabs ----------
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === b.dataset.tab));
  if (b.dataset.tab === 'jobs') loadJobs();
  if (b.dataset.tab === 'skills') loadSkills();
}));

// ---------- text rendering (no HTML from the server is ever inserted) ----------
function renderText(node, text) {
  node.replaceChildren();
  const parts = String(text || '').split(/```[\w-]*\n?/);
  parts.forEach((p, i) => {
    if (i % 2) { const pre = el('pre'); pre.textContent = p.replace(/\n$/, ''); node.append(pre); }
    else if (p) node.append(document.createTextNode(p));
  });
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => c.text || '').join('');
  return content == null ? '' : JSON.stringify(content);
}

function scroll() { const m = $('messages'); m.scrollTop = m.scrollHeight; }

// ---------- connection ----------
async function checkConn() {
  const c = $('conn');
  try { await H.call('health'); c.textContent = 'Connected'; c.className = 'conn ok'; return true; }
  catch (e) { c.textContent = 'Not connected'; c.className = 'conn bad'; c.title = e.message; return false; }
}

// ---------- sessions ----------
async function loadSessions() {
  const list = $('sessionList');
  try {
    const res = await H.call('listSessions');
    list.replaceChildren();
    for (const s of res.data || []) {
      if (s.hidden) continue;
      const li = el('li', s.id === current ? 'sel' : '');
      li.append(document.createTextNode(s.title || s.preview || s.id));
      li.append(el('small', null, `${s.source || ''} · ${s.message_count ?? 0} messages`));
      li.title = s.title || s.preview || s.id;
      li.onclick = () => openSession(s.id, s.title || s.preview || s.id);
      list.append(li);
    }
  } catch (e) { list.replaceChildren(el('li', 'error', e.message)); }
}

async function openSession(id, title) {
  current = id;
  $('convTitle').textContent = title || id;
  const box = $('messages');
  box.replaceChildren();
  loadSessions();
  try {
    const res = await H.call('messages', id);
    for (const m of res.data || []) {
      if (m.role === 'user' || m.role === 'assistant') {
        const t = textOf(m.content);
        if (t) addMsg(m.role, t);
        for (const tc of m.tool_calls || []) addTool(tc.function?.name || tc.name || 'tool', '', false, true);
      }
    }
    scroll();
  } catch (e) { box.append(el('div', 'error', e.message)); }
}

function addMsg(role, text) {
  const d = el('div', `msg ${role}`);
  renderText(d, text);
  $('messages').append(d);
  return d;
}

function addTool(name, preview, isErr, done) {
  const d = el('div', `tool${isErr ? ' err' : ''}`);
  const det = el('details');
  det.append(el('summary', null, `${done ? '✓' : '…'} ${name}`));
  if (preview) det.append(el('pre', null, preview));
  d.append(det);
  $('messages').append(d);
  return d;
}

$('newChat').onclick = async () => {
  try { const s = await H.call('createSession'); await openSession(s.id, s.title || 'New chat'); }
  catch (e) { alert(e.message); }
};
$('renameBtn').onclick = async () => {
  if (!current) return;
  // Electron has no window.prompt, so edit the title in place.
  const span = $('convTitle');
  const inp = el('input'); inp.value = span.textContent; inp.style.maxWidth = '420px';
  span.replaceWith(inp); inp.focus(); inp.select();
  const done = async (save) => {
    const t = inp.value.trim();
    inp.replaceWith(span);
    if (!save || !t || t === span.textContent) return;
    try { await H.call('renameSession', current, t); span.textContent = t; loadSessions(); } catch (e) { alert(e.message); }
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
  inp.onblur = () => done(true);
};
$('deleteBtn').onclick = async () => {
  if (!current || !confirm('Delete this chat? This cannot be undone.')) return;
  try { await H.call('deleteSession', current); current = null; $('messages').replaceChildren(); $('convTitle').textContent = 'No chat selected'; loadSessions(); }
  catch (e) { alert(e.message); }
};

// ---------- sending and streaming ----------
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('composer').requestSubmit(); }
});

$('composer').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('input').value.trim();
  if (!text || activeRun) return;
  try {
    if (!current) { const s = await H.call('createSession'); current = s.id; $('convTitle').textContent = text.slice(0, 60); }
    addMsg('user', text);
    $('input').value = '';
    const run = await H.call('startRun', current, text);
    activeRun = { runId: run.run_id, bubble: null, text: '', tools: new Map() };
    setBusy(true);
    await H.stream(run.run_id);
    scroll();
  } catch (err) { $('messages').append(el('div', 'error', err.message)); setBusy(false); activeRun = null; }
};

$('stopBtn').onclick = async () => { if (activeRun) { try { await H.call('stopRun', activeRun.runId); } catch (e) { /* run may be done */ } } };

function setBusy(b) { $('sendBtn').hidden = b; $('stopBtn').hidden = !b; }

function finishRun() {
  activeRun = null; setBusy(false); loadSessions();
}

H.onRunEvent((runId, ev) => {
  const r = activeRun;
  if (!r || r.runId !== runId) return;
  switch (ev.event) {
    case 'message.delta':
      if (!r.bubble) r.bubble = addMsg('assistant', '');
      r.text += ev.delta || ''; renderText(r.bubble, r.text); break;
    case 'message.interim':
      if (!ev.already_streamed && ev.text) addMsg('assistant', ev.text); break;
    case 'tool.started':
      r.bubble = null; r.text = '';
      r.tools.set(ev.tool, addTool(ev.tool, ev.preview || '', false, false)); break;
    case 'tool.completed': {
      const old = r.tools.get(ev.tool);
      const n = addTool(ev.tool, ev.preview || '', !!ev.error, true);
      if (old) old.replaceWith(n); else $('messages').append(n);
      r.tools.delete(ev.tool); break;
    }
    case 'approval.request': showApproval(runId, ev); break;
    case 'run.completed':
      if (!r.bubble && ev.output) addMsg('assistant', ev.output);
      else if (r.bubble && ev.output && ev.output !== r.text) renderText(r.bubble, ev.output);
      finishRun(); break;
    case 'run.failed': case 'run.interrupted':
      $('messages').append(el('div', 'error', ev.error || 'The run failed.')); finishRun(); break;
    case 'run.cancelled': $('messages').append(el('div', 'tool', 'Stopped.')); finishRun(); break;
    case 'client.error': $('messages').append(el('div', 'error', ev.error)); finishRun(); break;
    case 'client.closed': if (activeRun === r) finishRun(); break;
    default: break;
  }
  scroll();
});

const CHOICE_LABEL = { once: 'Allow once', session: 'Allow for this chat', always: 'Always allow', deny: 'Deny' };
function showApproval(runId, ev) {
  const box = el('div', 'approval');
  box.append(el('strong', null, 'Hermes wants approval'));
  if (ev.description) box.append(el('div', null, ev.description));
  if (ev.command) box.append(el('code', null, ev.command));
  const row = el('div');
  for (const c of ev.choices || ['once', 'deny']) {
    const b = el('button', c === 'deny' ? 'danger' : (c === 'once' ? 'primary' : ''), CHOICE_LABEL[c] || c);
    b.onclick = async () => {
      row.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      try { await H.call('approve', runId, c, ev.request_id); box.append(el('div', 'tool', `Answered: ${CHOICE_LABEL[c] || c}`)); }
      catch (e) { box.append(el('div', 'error', e.message)); row.querySelectorAll('button').forEach((x) => { x.disabled = false; }); }
    };
    row.append(b);
  }
  box.append(row);
  $('messages').append(box);
}

// ---------- jobs ----------
async function loadJobs() {
  const list = $('jobList');
  try {
    const res = await H.call('listJobs');
    const jobs = res.jobs || res.data || (Array.isArray(res) ? res : []);
    list.replaceChildren();
    if (!jobs.length) list.append(el('p', 'hint', 'No scheduled jobs.'));
    for (const j of jobs) {
      const d = el('div', 'job');
      d.append(el('strong', null, j.name || j.id));
      const sched = j.schedule_display || j.schedule?.display || j.schedule?.expr || (typeof j.schedule === 'string' ? j.schedule : '');
      const paused = j.paused || j.state === 'paused' || j.enabled === false;
      d.append(el('div', 'meta', `${sched}${paused ? ' · paused' : ''}${j.next_run_at ? ' · next ' + new Date(j.next_run_at).toLocaleString() : ''}`));
      d.append(el('div', null, j.prompt || ''));
      const acts = el('div'); acts.style.marginTop = '8px';
      const btn = (label, fn, cls) => { const b = el('button', cls, label); b.onclick = async () => { try { await fn(); loadJobs(); } catch (e) { alert(e.message); } }; acts.append(b); };
      btn('Run now', () => H.call('jobAction', j.id, 'run'));
      btn(paused ? 'Resume' : 'Pause', () => H.call('jobAction', j.id, paused ? 'resume' : 'pause'));
      btn('Delete', () => (confirm('Delete this job?') ? H.call('deleteJob', j.id) : null), 'danger');
      d.append(acts);
      list.append(d);
    }
  } catch (e) { list.replaceChildren(el('p', 'error', e.message)); }
}
$('refreshJobs').onclick = loadJobs;
$('jobForm').onsubmit = async (e) => {
  e.preventDefault();
  const job = { prompt: $('jobPrompt').value.trim(), schedule: $('jobSchedule').value.trim() };
  if ($('jobName').value.trim()) job.name = $('jobName').value.trim();
  try { await H.call('createJob', job); e.target.reset(); loadJobs(); } catch (err) { alert(err.message); }
};

// ---------- skills ----------
async function loadSkills() {
  const list = $('skillList');
  try {
    const [skills, toolsets] = await Promise.all([H.call('skills'), H.call('toolsets')]);
    list.replaceChildren(el('h3', null, 'Toolsets'));
    for (const t of (toolsets.data || toolsets || [])) {
      const d = el('div', 'skill');
      d.append(el('strong', null, `${t.enabled ? '●' : '○'} ${t.label || t.name}`));
      d.append(el('small', null, ` ${t.description || ''}`));
      list.append(d);
    }
    list.append(el('h3', null, 'Skills'));
    for (const s of (skills.data || skills || [])) {
      const d = el('div', 'skill');
      d.append(el('strong', null, s.name));
      d.append(el('small', null, ` ${s.category ? '[' + s.category + '] ' : ''}${s.description || ''}`));
      list.append(d);
    }
  } catch (e) { list.replaceChildren(el('p', 'error', e.message)); }
}
$('refreshSkills').onclick = loadSkills;

// ---------- settings ----------
async function loadCfg() {
  const c = await H.getCfg();
  for (const k of ['baseUrl', 'apiKey', 'cfClientId', 'cfClientSecret']) $(k).value = c[k] || '';
}
$('cfgForm').onsubmit = async (e) => {
  e.preventDefault();
  const c = {}; for (const k of ['baseUrl', 'apiKey', 'cfClientId', 'cfClientSecret']) c[k] = $(k).value.trim();
  await H.setCfg(c);
  const ok = await checkConn();
  $('cfgStatus').textContent = ok ? 'Connected.' : `Could not connect: ${$('conn').title}`;
  if (ok) loadSessions();
};

(async () => {
  await loadCfg();
  if (await checkConn()) loadSessions();
  else document.querySelector('[data-tab=settings]').click();
})();
