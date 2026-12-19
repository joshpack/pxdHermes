'use strict';
const H = window.hermes;
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let cfg = {};
let current = null;      // selected session id
let activeRun = null;    // { runId, bubble, text, tools }
let modelOptions = null; // /api/model/options result

const BACKGROUNDS = [
  { id: 'none', name: 'None' },
  { id: 'neural', name: 'Neural net', file: 'backgrounds/neural.svg' },
  { id: 'circuit', name: 'Circuit', file: 'backgrounds/circuit.svg' },
  { id: 'waves', name: 'Data waves', file: 'backgrounds/waves.svg' },
  { id: 'constellation', name: 'Constellation', file: 'backgrounds/constellation.svg' },
  { id: 'tokens', name: 'Tokens', file: 'backgrounds/tokens.svg' },
];

// From `hermes --help` (v1.0.7). These run in a terminal on the Hermes machine.
const HERMES_COMMANDS = [
  ['hermes', 'Start an interactive chat in the terminal'], ['hermes -z "task"', 'Run one task and exit'],
  ['hermes model', 'Pick the default model and provider'], ['hermes fallback', 'Providers tried when the main model fails'],
  ['hermes moa', 'Mixture of Agents model slots'], ['hermes setup', 'Interactive setup wizard'],
  ['hermes status', 'Status of all components'], ['hermes doctor', 'Check configuration and dependencies'],
  ['hermes config', 'View and edit configuration'], ['hermes gateway restart', 'Restart the gateway (and this API)'],
  ['hermes pause / resume', 'Emergency stop for cron, kanban and new turns'], ['hermes cron', 'Scheduled jobs'],
  ['hermes skills', 'Search, install and manage skills'], ['hermes bundles', 'Skill bundles (aliases for several skills)'],
  ['hermes curator', 'Background skill maintenance'], ['hermes plugins', 'Manage plugins'],
  ['hermes auth', 'Provider credentials'], ['hermes logout', 'Sign out of a provider'],
  ['hermes portal', 'Nous Portal login and model pick'], ['hermes approvals', 'Turn approval history into allowlist ideas'],
  ['hermes send', 'Send a message to a messaging platform'], ['hermes webhook', 'Webhook subscriptions'],
  ['hermes peer', 'Bot-to-bot DMs with other Hermes gateways'], ['hermes kanban', 'Multi-profile task board'],
  ['hermes project', 'Named multi-folder workspaces'], ['hermes hooks', 'Shell-script hooks'],
  ['hermes secrets', 'External secret sources (Bitwarden, 1Password)'], ['hermes security', 'Supply-chain audit'],
  ['hermes backup / import', 'Back up or restore the Hermes home folder'], ['hermes checkpoints', 'Inspect or prune checkpoints'],
  ['hermes dump', 'Setup summary for support'], ['hermes debug', 'Upload logs for support'],
  ['hermes machines', 'Saved machines shared with Desktop and Webapp'], ['hermes worktree', 'Clean up git worktrees'],
  ['hermes skin', 'Terminal skins'], ['hermes pets', 'Animated pets'],
];

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === name));
  if (name === 'jobs') loadJobs();
  if (name === 'reference') loadReference();
}
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------- text rendering (never inserts HTML from the server) ----------
function renderText(node, text) {
  node.replaceChildren();
  String(text || '').split(/```[\w-]*\n?/).forEach((p, i) => {
    if (i % 2) { node.append(el('pre', null, p.replace(/\n$/, ''))); return; }
    p.split(/(`[^`\n]+`)/).forEach((s) => {
      if (/^`[^`]+`$/.test(s)) node.append(el('code', 'inline', s.slice(1, -1)));
      else if (s) node.append(document.createTextNode(s));
    });
  });
}
// Assistant replies are Markdown: parse with marked, then strip anything unsafe with DOMPurify.
marked.setOptions({ gfm: true, breaks: true });
function renderMarkdown(node, text) {
  node.innerHTML = DOMPurify.sanitize(marked.parse(String(text || '')), { FORBID_TAGS: ['style', 'form', 'input', 'img'] });
  node.querySelectorAll('table').forEach((t) => {
    if (t.parentElement.classList.contains('table-wrap')) return;
    const w = el('div', 'table-wrap'); t.replaceWith(w); w.append(t);
  });
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('.msg a[href]');
  if (!a) return;
  e.preventDefault();
  if (/^https?:/i.test(a.href)) window.open(a.href); // main process opens it in the system browser
});
const textOf =(c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text || '').join('') : c == null ? '' : JSON.stringify(c));
const scroll = () => { const s = $('scroller'); s.scrollTop = s.scrollHeight; };
const setWelcome = () => { $('welcome').hidden = $('messages').children.length > 0; };

// ---------- appearance ----------
async function applyBackground() {
  const layer = $('bgLayer');
  const b = BACKGROUNDS.find((x) => x.id === cfg.bg);
  let url = null;
  if (cfg.bg === 'custom') url = await H.customBg();
  else if (b?.file) url = b.file;
  layer.style.backgroundImage = url ? `url("${url}")` : 'none';
  layer.style.opacity = (cfg.bgOpacity ?? 55) / 100;
  document.documentElement.style.setProperty('--glass', ((cfg.glass ?? 82) / 100).toFixed(2));
}

async function buildBgGrid() {
  const grid = $('bgGrid'); grid.replaceChildren();
  const custom = await H.customBg();
  const opts = [...BACKGROUNDS, ...(custom ? [{ id: 'custom', name: 'Your image', url: custom }] : [])];
  for (const b of opts) {
    const o = el('button', `bg-opt${b.id === 'none' ? ' none' : ''}${(cfg.bg || 'neural') === b.id ? ' sel' : ''}`);
    o.type = 'button';
    if (b.file || b.url) o.style.backgroundImage = `url("${b.url || b.file}")`;
    o.append(el('span', null, b.name));
    o.onclick = () => saveAppearance({ bg: b.id });
    grid.append(o);
  }
  const pick = el('button', 'bg-opt pick'); pick.type = 'button';
  pick.append(el('span', null, '＋ Choose image…'));
  pick.onclick = async () => { if (await H.pickBg()) saveAppearance({ bg: 'custom' }); };
  grid.append(pick);
}

async function saveAppearance(patch) {
  Object.assign(cfg, patch);
  await H.setCfg(patch);
  await applyBackground();
  if ('bg' in patch) buildBgGrid();
}

for (const [id, key, def] of [['bgOpacity', 'bgOpacity', 55], ['glass', 'glass', 82]]) {
  $(id).addEventListener('input', () => {
    $(`${id}Val`).textContent = `${$(id).value}%`;
    cfg[key] = Number($(id).value); applyBackground();
  });
  $(id).addEventListener('change', () => H.setCfg({ [key]: Number($(id).value) }));
  $(id).dataset.def = def;
}

// ---------- connection ----------
async function checkConn() {
  const c = $('conn');
  try { await H.call('health'); c.className = 'conn ok'; c.querySelector('.txt').textContent = 'Connected'; c.title = cfg.baseUrl || ''; return true; }
  catch (e) { c.className = 'conn bad'; c.querySelector('.txt').textContent = 'Not connected'; c.title = e.message; return false; }
}

// ---------- sessions ----------
async function loadSessions() {
  const list = $('sessionList');
  try {
    const res = await H.call('listSessions');
    list.replaceChildren();
    for (const s of res.data || []) {
      if (s.hidden) continue;
      const name = s.title || s.preview || s.id;
      const li = el('li', s.id === current ? 'sel' : '', name);
      li.title = `${name}\n${s.source || ''} · ${s.message_count ?? 0} messages`;
      li.onclick = () => { showTab('chat'); openSession(s.id, name); };
      list.append(li);
    }
  } catch (e) { list.replaceChildren(el('li', 'note', 'Could not load chats')); }
}

function newChat() {
  if (activeRun) return;
  current = null;
  $('convTitle').textContent = 'New chat';
  $('messages').replaceChildren(); setWelcome();
  showTab('chat'); loadSessions(); $('input').focus();
}

async function openSession(id, title) {
  current = id;
  $('convTitle').textContent = title || id;
  const box = $('messages'); box.replaceChildren();
  loadSessions();
  try {
    const res = await H.call('messages', id);
    for (const m of res.data || []) {
      if (m.role !== 'user' && m.role !== 'assistant') continue;
      const t = textOf(m.content);
      if (t) addMsg(m.role, t);
      for (const tc of m.tool_calls || []) addTool(tc.function?.name || tc.name || 'tool', '', false, true);
    }
  } catch (e) { box.append(el('div', 'error', e.message)); }
  setWelcome(); scroll();
}

function addMsg(role, text) {
  const d = el('div', `msg ${role}`); (role === 'assistant' ? renderMarkdown : renderText)(d, text);
  $('messages').append(d); setWelcome(); return d;
}

function addTool(name, preview, isErr, done) {
  const d = el('div', `tool${isErr ? ' err' : ''}`);
  const det = el('details'); const sum = el('summary');
  sum.append(done ? el('span', null, isErr ? '✕' : '✓') : el('span', 'spin'), el('span', null, name));
  det.append(sum);
  if (preview) det.append(el('pre', null, preview));
  d.append(det); $('messages').append(d); setWelcome(); return d;
}

$('newChat').onclick = newChat;
$('renameBtn').onclick = () => {
  if (!current) return;
  const span = $('convTitle');
  const inp = el('input'); inp.value = span.textContent;
  span.replaceWith(inp); inp.focus(); inp.select();
  let finished = false;
  const done = async (save) => {
    if (finished) return; finished = true;
    const t = inp.value.trim(); inp.replaceWith(span);
    if (!save || !t || t === span.textContent) return;
    try { await H.call('renameSession', current, t); span.textContent = t; loadSessions(); } catch (e) { alert(e.message); }
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
  inp.onblur = () => done(true);
};
$('deleteBtn').onclick = async () => {
  if (!current || !confirm('Delete this chat? This cannot be undone.')) return;
  try { await H.call('deleteSession', current); newChat(); } catch (e) { alert(e.message); }
};

// ---------- model picker ----------
function availableModels() {
  const groups = [];
  for (const p of modelOptions?.providers || []) {
    if (!p.authenticated || !(p.models || []).length) continue;
    const bad = new Set(p.unavailable_models || []);
    const models = p.models.filter((m) => !bad.has(m));
    if (models.length) groups.push({ provider: p.slug, name: p.name, current: p.is_current, models });
  }
  groups.sort((a, b) => (b.current - a.current));
  return groups;
}

function modelLabel() {
  if (cfg.model?.model) return cfg.model.model;
  const d = modelOptions?.model;
  return d ? `Default · ${d}` : 'Default model';
}

async function loadModels() {
  try { modelOptions = await H.call('models'); } catch { modelOptions = null; }
  $('modelLabel').textContent = modelLabel();
}

function renderModelMenu() {
  const q = $('modelSearch').value.trim().toLowerCase();
  const list = $('modelList'); list.replaceChildren();
  const def = el('div', `opt${!cfg.model?.model ? ' sel' : ''}`);
  def.append(el('span', null, 'Default'), el('small', null, modelOptions?.model ? `${modelOptions.model} · ${modelOptions.provider}` : 'server setting'));
  def.onclick = () => chooseModel(null);
  if (!q) list.append(def);
  for (const g of availableModels()) {
    const ms = g.models.filter((m) => !q || m.toLowerCase().includes(q) || g.name.toLowerCase().includes(q));
    if (!ms.length) continue;
    list.append(el('div', 'grp', `${g.name}${g.current ? ' · current' : ''}`));
    for (const m of ms) {
      const o = el('div', `opt${cfg.model?.model === m && cfg.model?.provider === g.provider ? ' sel' : ''}`);
      o.append(el('span', null, m));
      o.onclick = () => chooseModel({ provider: g.provider, model: m });
      list.append(o);
    }
  }
  if (!list.children.length) list.append(el('div', 'note', modelOptions ? 'No matching models.' : 'Could not load models from Hermes.'));
}

function chooseModel(m) {
  cfg.model = m; H.setCfg({ model: m });
  $('modelLabel').textContent = modelLabel();
  $('modelMenu').hidden = true;
}

$('modelBtn').onclick = async (e) => {
  e.stopPropagation();
  const menu = $('modelMenu');
  if (!menu.hidden) { menu.hidden = true; return; }
  if (!modelOptions) await loadModels();
  $('modelSearch').value = ''; renderModelMenu();
  menu.hidden = false; $('modelSearch').focus();
};
$('modelSearch').oninput = renderModelMenu;
$('modelMenu').onclick = (e) => e.stopPropagation();
document.addEventListener('click', () => { $('modelMenu').hidden = true; });

// ---------- sending and streaming ----------
const input = $('input');
input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 240)}px`; });
input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('composer').requestSubmit(); } });

$('composer').onsubmit = async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || activeRun) return;
  try {
    if (!current) { const s = await H.call('createSession'); current = s.id; $('convTitle').textContent = text.slice(0, 60); }
    addMsg('user', text);
    input.value = ''; input.style.height = 'auto';
    const run = await H.call('startRun', current, text, cfg.model || null);
    activeRun = { runId: run.run_id, bubble: null, text: '', tools: new Map() };
    setBusy(true);
    await H.stream(run.run_id);
    scroll();
  } catch (err) { $('messages').append(el('div', 'error', err.message)); setBusy(false); activeRun = null; }
};

$('stopBtn').onclick = async () => { if (activeRun) { try { await H.call('stopRun', activeRun.runId); } catch { /* already done */ } } };
function setBusy(b) { $('sendBtn').hidden = b; $('stopBtn').hidden = !b; }
function finishRun() {
  if (activeRun?.bubble) activeRun.bubble.classList.remove('streaming');
  activeRun = null; setBusy(false); loadSessions();
}

H.onRunEvent((runId, ev) => {
  const r = activeRun;
  if (!r || r.runId !== runId) return;
  switch (ev.event) {
    case 'message.delta':
      if (!r.bubble) { r.bubble = addMsg('assistant', ''); r.bubble.classList.add('streaming'); }
      r.text += ev.delta || ''; renderMarkdown(r.bubble, r.text); break;
    case 'message.interim':
      if (!ev.already_streamed && ev.text) addMsg('assistant', ev.text); break;
    case 'tool.started':
      if (r.bubble) r.bubble.classList.remove('streaming');
      r.bubble = null; r.text = '';
      r.tools.set(ev.tool, addTool(ev.tool, ev.preview || '', false, false)); break;
    case 'tool.completed': {
      const old = r.tools.get(ev.tool);
      const n = addTool(ev.tool, ev.preview || '', !!ev.error, true);
      if (old) old.replaceWith(n);
      r.tools.delete(ev.tool); break;
    }
    case 'approval.request': showApproval(runId, ev); break;
    case 'run.completed':
      if (!r.bubble && ev.output) addMsg('assistant', ev.output);
      else if (r.bubble && ev.output && ev.output !== r.text) renderMarkdown(r.bubble, ev.output);
      finishRun(); break;
    case 'run.failed': case 'run.interrupted':
      $('messages').append(el('div', 'error', ev.error || 'The run failed.')); finishRun(); break;
    case 'run.cancelled': $('messages').append(el('div', 'note', 'Stopped.')); finishRun(); break;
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
      try { await H.call('approve', runId, c, ev.request_id); row.replaceWith(el('div', 'note', `Answered: ${CHOICE_LABEL[c] || c}`)); }
      catch (e) { box.append(el('div', 'error', e.message)); row.querySelectorAll('button').forEach((x) => { x.disabled = false; }); }
    };
    row.append(b);
  }
  box.append(row); $('messages').append(box);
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
      const paused = j.paused || j.state === 'paused' || j.enabled === false;
      const title = el('strong', null, j.name || j.id);
      title.append(el('span', `badge${paused ? '' : ' on'}`, paused ? 'paused' : 'active'));
      d.append(title);
      const sched = j.schedule_display || j.schedule?.display || j.schedule?.expr || (typeof j.schedule === 'string' ? j.schedule : '');
      const next = j.next_run_at ? ` · next ${new Date(typeof j.next_run_at === 'number' ? j.next_run_at * 1000 : j.next_run_at).toLocaleString()}` : '';
      const last = j.last_status ? ` · last run ${j.last_status}` : '';
      d.append(el('div', 'meta', `${sched}${next}${last}`));
      d.append(el('div', null, j.prompt || ''));
      const acts = el('div', 'acts');
      const btn = (label, fn, cls) => { const b = el('button', cls || 'ghost', label); b.onclick = async () => { try { await fn(); loadJobs(); } catch (e) { alert(e.message); } }; acts.append(b); };
      btn('Run now', () => H.call('jobAction', j.id, 'run'));
      btn(paused ? 'Resume' : 'Pause', () => H.call('jobAction', j.id, paused ? 'resume' : 'pause'));
      btn('Delete', () => (confirm('Delete this job?') ? H.call('deleteJob', j.id) : null), 'ghost danger');
      d.append(acts); list.append(d);
    }
  } catch (e) { list.replaceChildren(el('p', 'error', e.message)); }
}
$('refreshJobs').onclick = loadJobs;
$('jobForm').onsubmit = async (e) => {
  e.preventDefault();
  const job = { name: $('jobName').value.trim(), prompt: $('jobPrompt').value.trim(), schedule: $('jobSchedule').value.trim() };
  try { await H.call('createJob', job); e.target.reset(); loadJobs(); } catch (err) { alert(err.message); }
};

// ---------- reference ----------
function refSection(title, items) {
  const wrap = el('div', 'ref-section');
  wrap.append(el('h3', null, `${title} (${items.length})`));
  const grid = el('div', 'ref-grid');
  for (const it of items) {
    const d = el('div', `ref-item${it.onclick ? ' click' : ''}`);
    const b = el('b'); if (it.code) b.append(el('code', null, it.name)); else b.textContent = it.name;
    d.append(b); if (it.desc) d.append(el('span', null, it.desc));
    if (it.onclick) { d.onclick = it.onclick; d.title = 'Use this model for new messages'; }
    d.dataset.search = `${it.name} ${it.desc || ''}`.toLowerCase();
    grid.append(d);
  }
  wrap.append(grid); return wrap;
}

async function loadReference() {
  const body = $('refBody'); body.replaceChildren(el('p', 'hint', 'Loading…'));
  const [models, skills, toolsets, caps] = await Promise.all(['models', 'skills', 'toolsets', 'capabilities2']
    .map((n) => H.call(n).catch((e) => ({ error: e.message }))));
  if (!models.error) modelOptions = models;
  body.replaceChildren();
  const now = el('div', 'card');
  now.append(el('div', 'label', 'Server default model'), el('b', null, models.error ? models.error : `${models.model} · ${models.provider}`));
  now.append(el('div', 'label', `This app sends: ${cfg.model?.model ? `${cfg.model.model} · ${cfg.model.provider}` : 'the server default'}`));
  body.append(now);
  for (const g of availableModels()) {
    body.append(refSection(`Models · ${g.name}${g.current ? ' (current)' : ''}`, g.models.map((m) => ({
      name: m, onclick: () => { chooseModel({ provider: g.provider, model: m }); loadReference(); },
    }))));
  }
  const ts = toolsets.data || (Array.isArray(toolsets) ? toolsets : []);
  body.append(refSection('Toolsets', ts.map((t) => ({ name: `${t.enabled ? '● ' : '○ '}${t.label || t.name}`, desc: t.description }))));
  const sk = skills.data || (Array.isArray(skills) ? skills : []);
  body.append(refSection('Skills', sk.map((s) => ({ name: s.name, desc: `${s.category ? `[${s.category}] ` : ''}${s.description || ''}` }))));
  body.append(refSection('Hermes commands (run on the Hermes machine)', HERMES_COMMANDS.map(([n, d]) => ({ name: n, desc: d, code: true }))));
  if (caps.features) {
    const f = el('div', 'ref-section'); f.append(el('h3', null, 'Server features'));
    const box = el('div', 'card');
    for (const [k, v] of Object.entries(caps.features)) {
      if (typeof v !== 'boolean') continue;
      const s = el('span', `feat${v ? ' on' : ''}`, k.replace(/_/g, ' ')); s.dataset.search = k.toLowerCase(); box.append(s);
    }
    f.append(box); body.append(f);
  }
  filterReference();
}
function filterReference() {
  const q = $('refSearch').value.trim().toLowerCase();
  document.querySelectorAll('#refBody [data-search]').forEach((n) => { n.style.display = !q || n.dataset.search.includes(q) ? '' : 'none'; });
  document.querySelectorAll('#refBody .ref-section').forEach((s) => {
    s.style.display = [...s.querySelectorAll('[data-search]')].some((n) => n.style.display !== 'none') ? '' : 'none';
  });
}
$('refSearch').oninput = filterReference;
$('refreshRef').onclick = loadReference;

// ---------- settings ----------
async function loadSettings() {
  cfg = await H.getCfg();
  if (!cfg.bg) cfg.bg = 'neural';
  for (const k of ['baseUrl', 'apiKey', 'cfClientId', 'cfClientSecret']) $(k).value = cfg[k] || '';
  $('bgOpacity').value = cfg.bgOpacity ?? 55; $('bgOpacityVal').textContent = `${$('bgOpacity').value}%`;
  $('glass').value = cfg.glass ?? 82; $('glassVal').textContent = `${$('glass').value}%`;
  await applyBackground(); buildBgGrid();
}
$('cfgForm').onsubmit = async (e) => {
  e.preventDefault();
  const c = {}; for (const k of ['baseUrl', 'apiKey', 'cfClientId', 'cfClientSecret']) c[k] = $(k).value.trim();
  await H.setCfg(c); Object.assign(cfg, c);
  const ok = await checkConn();
  $('cfgStatus').textContent = ok ? 'Connected.' : `Could not connect: ${$('conn').title}`;
  if (ok) { loadSessions(); loadModels(); }
};

(async () => {
  await loadSettings();
  setWelcome();
  if (await checkConn()) { loadSessions(); loadModels(); } else showTab('settings');
})();
