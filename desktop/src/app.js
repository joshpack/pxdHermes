'use strict';
// The chat page talks to one agent at a time: Hermes (the Chats tab) or Local Claude (Claude Code on your
// own machine, through claude-local.js in the main process). Both answer the same calls with the same shapes,
// so everything the chat does (streaming, tools, approvals, plans, subagents, models, usage) works for both.
const RAW = window.hermes;
let backend = 'hermes';
const BACKEND_KEY = 'pxd.chatBackend';
const BACKEND_TEXT = {
  hermes: { name: 'Hermes', place: 'Hermes', title: 'What should Hermes work on?', text: 'Ask anything. Hermes runs on your server and asks before doing anything risky.' },
  claude: { name: 'Claude', place: 'Local Claude', title: 'What should Claude work on?', text: 'Claude Code runs on your own machine and asks before doing anything risky.' },
};
const agentName = () => BACKEND_TEXT[backend].name;
const CHAT_CALLS = new Set(['health', 'listSessions', 'createSession', 'models', 'listSubagents', 'startRun']);
const RUN_CALLS = new Set(['getRun', 'stopRun', 'approve']);
const ID_CALLS = new Set(['messages', 'renameSession', 'deleteSession']);
const claudeIds = new Set(); // chats and subagents that are Local Claude's, whichever tab is shown
const isClaudeRun = (id) => typeof id === 'string' && id.startsWith('lc_');
function callBackend(name, args) {
  if (RUN_CALLS.has(name)) return isClaudeRun(args[0]) ? 'claude' : 'hermes';
  if (ID_CALLS.has(name)) return claudeIds.has(args[0]) ? 'claude' : 'hermes';
  return CHAT_CALLS.has(name) ? backend : 'hermes';
}
const H = {
  ...RAW,
  call: async (name, ...args) => {
    if (callBackend(name, args) !== 'claude') return RAW.call(name, ...args);
    const res = await RAW.claude(name, ...args);
    if (name === 'createSession' && res?.id) claudeIds.add(res.id);
    if ((name === 'listSessions' || name === 'listSubagents') && Array.isArray(res?.data)) for (const s of res.data) claudeIds.add(s.id);
    return res;
  },
  stream: (runId) => (isClaudeRun(runId) ? RAW.claudeStream(runId) : RAW.stream(runId)),
  goatLimit: () => (backend === 'claude' ? null : RAW.goatLimit()),
};
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let cfg = {};
const { ProjectStore, projectInstructions } = window.ProjectStoreAPI;
let projectStore = new ProjectStore(localStorage, '');
let activeProjectId = null;
let projectContextRevision = 0;
let projectEditId = null;
let projectChatTarget = null;
function projectScope() { return cfg.projectScope || cfg.baseUrl || ''; }
function refreshProjectStore(resetCurrent = false) {
  projectStore = new ProjectStore(localStorage, projectScope());
  activeProjectId = null; // a server/account switch always starts unscoped
  projectContextRevision += 1;
  if (resetCurrent) resetChat(false);
  renderProjects();
}
function beginProjectChat(projectId) {
  if (backend !== 'hermes') return;
  activeProjectId = projectId || null;
  projectContextRevision += 1;
  resetChat();
  renderProjects();
}
function selectedProject() { return projectStore.list().find(p => p.id === activeProjectId) || null; }
function renderProjects() {
  const list = $('projectList');
  if (!list) return;
  const projects = projectStore.list();
  list.replaceChildren();
  const all = el('li', `project-row${activeProjectId ? '' : ' active'}`);
  all.tabIndex = 0; all.setAttribute('role', 'button'); all.setAttribute('aria-label', 'All chats'); all.title = 'Show all chats'; all.dataset.projectId = '';
  all.append(el('span', 'project-mark', '◫'), el('span', 'project-name', 'All chats'));
  all.onclick = () => beginProjectChat(null);
  all.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); all.click(); } };
  list.append(all);
  for (const project of projects) {
    const row = el('li', `project-row${activeProjectId === project.id ? ' active' : ''}`);
    row.tabIndex = 0; row.setAttribute('role', 'button'); row.setAttribute('aria-label', project.name); row.dataset.projectId = project.id; row.title = project.notes ? `${project.name} · project notes saved locally · press E to edit` : `${project.name} · press E to edit`;
    row.append(el('span', 'project-mark', '▰'), el('span', 'project-name', project.name));
    const edit = el('button', 'project-edit', '⋯'); edit.type = 'button'; edit.title = `Edit ${project.name}`; edit.setAttribute('aria-label', `Edit project ${project.name}`);
    edit.onclick = (event) => { event.stopPropagation(); openProjectEditor(project); };
    row.append(edit);
    row.onclick = () => beginProjectChat(project.id);
    row.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.click(); }
      else if (event.key.toLowerCase() === 'e') { event.preventDefault(); openProjectEditor(project); }
    };
    list.append(row);
  }
  filterChats();
}
function openProjectEditor(project = null) {
  projectEditId = project?.id || null;
  $('projectName').value = project?.name || '';
  $('projectNotes').value = project?.notes || '';
  $('projectDialogTitle').textContent = project ? 'Edit project' : 'Create project';
  $('deleteProject').hidden = !project;
  $('projectDialog').showModal();
  $('projectName').focus();
}
$('createProject').onclick = () => openProjectEditor();
$('cancelProject').onclick = () => $('projectDialog').close();
$('projectForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('projectName').value.trim();
  if (!name) return $('projectName').focus();
  const editingId = projectEditId;
  const project = editingId
    ? projectStore.update(editingId, { name, notes: $('projectNotes').value })
    : projectStore.create(name, $('projectNotes').value);
  projectEditId = null;
  if (editingId) renderProjects();
  else beginProjectChat(project.id);
  $('projectDialog').close();
});
$('deleteProject').onclick = () => {
  if (!projectEditId) return;
  const wasActive = activeProjectId === projectEditId;
  projectStore.remove(projectEditId);
  projectEditId = null;
  if (wasActive) beginProjectChat(null);
  else { renderProjects(); loadSessions(); }
  $('projectDialog').close();
};
$('cancelChatProject').onclick = () => $('chatProjectDialog').close();
$('chatProjectDialog').addEventListener('close', () => {
  if (!projectChatTarget) return;
  if ($('chatProjectDialog').returnValue !== 'save') { projectChatTarget = null; return; }
  const projectId = $('chatProjectSelect').value || null;
  projectStore.associate(projectChatTarget.agent, projectChatTarget.id, projectId);
  if (current === projectChatTarget.id && backend === projectChatTarget.agent) activeProjectId = projectId;
  projectChatTarget = null; renderProjects(); loadSessions();
});
renderProjects();
let draftAllowAll = false; // "Allow all" switched on before a new chat has an id
let current = null;      // selected session id
let currentTitle = 'New chat';
let currentSource = null; // where that chat was started (only api_server chats accept messages from this app)
const SOURCE_NAMES = { telegram: 'Telegram', cron: 'Scheduled job', oneshot: 'One-off run', local: 'Terminal', cli: 'Terminal', discord: 'Discord', slack: 'Slack' };
const sourceName = (src) => SOURCE_NAMES[src] || src;
const readOnly = (src) => !!src && src !== 'api_server';
let activeRun = null;    // { runId, bubble, text, tools }
let sending = false;     // latch duplicate submits while startRun is pending
let modelOptions = null; // /api/model/options result

const BACKGROUNDS = [
  { id: 'none', name: 'None' },
  { id: 'neural', name: 'Neural net', file: 'backgrounds/neural.svg' },
  { id: 'circuit', name: 'Circuit', file: 'backgrounds/circuit.svg' },
  { id: 'waves', name: 'Data waves', file: 'backgrounds/waves.svg' },
  { id: 'constellation', name: 'Constellation', file: 'backgrounds/constellation.svg' },
  { id: 'tokens', name: 'Tokens', file: 'backgrounds/tokens.svg' },
  { id: 'matrix-rain', name: 'Matrix Rain', file: 'backgrounds/matrix-rain.svg', animated: true },
  { id: 'neural-bloom', name: 'Neural Bloom', file: 'backgrounds/neural-bloom.svg', animated: true },
  { id: 'inference-grid', name: 'Inference Grid', file: 'backgrounds/inference-grid.svg', animated: true },
  // Designed by Claude for its own chat: Local Claude always shows it (own: never picked at random).
  { id: 'claude-contours', name: "Claude's Contours", file: 'backgrounds/claude-contours.svg', animated: true, own: true },
];

// From `hermes --help` (v1.0.7). These run in a terminal on the Hermes machine.
const HERMES_COMMANDS = [
  ['hermes', 'Start an interactive chat in the terminal'], ['hermes -z "task"', 'Run one task and exit'],
  ['hermes model', 'Pick the default model and provider'], ['hermes fallback', 'Providers tried when the main model fails'],
  ['hermes moa', 'Mixture of Agents model slots'], ['hermes setup', 'Interactive setup wizard'],
  ['hermes status', 'Status of all components'], ['hermes doctor', 'Check configuration and dependencies'],
  ['hermes config', 'View and edit configuration'], ['hermes gateway restart', 'Restart the gateway (and this API)'],
  ['hermes pause / resume', 'Emergency stop for cron, kanban and new turns'], ['hermes cron', 'Routines (scheduled jobs)'],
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
// "claude" is the chat page talking to Local Claude. Code that opens the chat ("chat") stays with the agent shown.
function showTab(name, picked) {
  if (sending && (name === 'claude' || name === 'chat') && backend !== (name === 'claude' ? 'claude' : 'hermes')) return;
  closeChatMenu();
  if (name === 'chat' && !picked && backend === 'claude') name = 'claude';
  if (name === 'chat' || name === 'claude') void useBackend(name === 'claude' ? 'claude' : 'hermes');
  const page = name === 'claude' ? 'chat' : name;
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === page));
  if (name === 'jobs') loadJobs();
  if (name === 'reference') loadReference();
  if (name === 'connections') loadConnections();
}
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab, true)));

// Switch the chat page to the other agent: its own chats, models, plan usage and last open chat.
let hermesModel = null;
async function useBackend(b) {
  if (b === backend || sending) return;
  clearImageDraft();
  if (b === 'claude') { hermesModel = cfg.model || null; cfg.model = cfg.claudeModel || null; }
  else { cfg.claudeModel = cfg.model || null; cfg.model = hermesModel; }
  backend = b;
  activeProjectId = null;
  projectContextRevision += 1;
  try { localStorage.setItem(BACKEND_KEY, b); } catch { /* storage unavailable */ }
  document.body.dataset.backend = b;
  $('input').value = ''; $('input').style.height = 'auto';
  renderProjects();
  const t = BACKEND_TEXT[b];
  $('welcomeTitle').textContent = t.title; $('welcomeText').textContent = t.text;
  $('input').placeholder = `Message ${t.name}…`;
  sessionLoadRevision += 1;
  current = null; currentSource = null; draftWallpaper = null; $('roNote').hidden = true;
  draftAllowAll = false; syncAllowAll();
  currentTitle = 'New chat';
  $('messages').replaceChildren(); setWelcome(); void applyBackground();
  $('sessionList').replaceChildren(el('li', 'note', 'Loading chats…'));
  $('subagentList').replaceChildren(el('li', 'sa-empty', 'None running')); $('subagentCount').textContent = '';
  modelOptions = null; usageRoute = null; usageSelectionRevision += 1; goatLimit = null;
  $('modelLabel').textContent = modelLabel(); renderUsage(); renderModeControls();
  const ok = await checkConn();
  if (backend !== b) return;
  if (ok) { loadSessions(); loadModels(); reopenLastChat(); void pollSubagents(); }
  else {
    $('sessionList').replaceChildren(el('li', 'note', 'Could not load chats'));
    if (!current) $('messages').append(el('div', 'error', `Could not reach ${t.place}: ${($('conn').title || 'no answer').replace(/\.$/, '')}. Check Settings → ${t.place}.`));
  }
}

// ---------- app toolbar ----------
const SIDEBAR_KEY = 'pxd.sidebarCollapsed';
function labelButton(button, label) {
  button.title = label;
  button.setAttribute('aria-label', label);
}
function setSidebar(collapsed) {
  $('sidebar').classList.toggle('collapsed', collapsed);
  $('toggleSidebar').setAttribute('aria-expanded', String(!collapsed));
  labelButton($('toggleSidebar'), collapsed ? 'Expand sidebar' : 'Collapse sidebar');
  try { localStorage.setItem(SIDEBAR_KEY, String(collapsed)); } catch { /* storage is optional */ }
}
try { setSidebar(localStorage.getItem(SIDEBAR_KEY) === 'true'); } catch { /* default visible */ }
$('toggleSidebar').onclick = () => setSidebar(!$('sidebar').classList.contains('collapsed'));
$('toolbarNewChat').onclick = newChat;

function setWindowMaximized(maximized) {
  const button = $('windowMaximize');
  button.classList.toggle('maximized', maximized);
  labelButton(button, maximized ? 'Restore window' : 'Maximize window');
}
H.onWindowMaximized?.(setWindowMaximized);
const winActions = { windowMinimize: 'minimize', windowMaximize: 'toggle-maximize', windowClose: 'close' };
for (const [id, action] of Object.entries(winActions)) {
  $(id).onclick = () => { void H.windowAction?.(action).catch(() => {}); };
}

const activityButtons = { browser: $('browserActivity'), terminal: $('terminalActivity') };
let activityMode = null;
function toolCategory(name) {
  if (/^browser(?:_|$)/.test(name)) return 'browser';
  if (/^(terminal|process|process_manage|execute_code)$/.test(name)) return 'terminal';
  return '';
}
function renderToolActivity() {
  for (const [kind, button] of Object.entries(activityButtons)) {
    const rows = [...$('messages').querySelectorAll(`[data-tool-category="${kind}"]`)];
    const live = rows.filter((row) => row.dataset.toolState === 'Running').length;
    const badge = button.querySelector('.tool-live');
    badge.hidden = !live;
    const label = kind === 'browser' ? 'Browser activity' : 'Terminal activity';
    labelButton(button, live ? `${label} · ${live} running` : label);
    if (activityMode !== kind) continue;
    $('toolActivityEmpty').hidden = rows.length > 0;
    const items = rows.slice(-50).reverse().map((row) => {
      const item = el('li');
      const status = row.dataset.toolState;
      item.append(el('strong', '', row.querySelector('.act-label').textContent),
        el('span', status === 'Failed' ? 'tool-state failed' : 'tool-state', status));
      return item;
    });
    $('toolActivityList').replaceChildren(...items);
  }
}
function showToolActivity(kind, restoreFocus = false) {
  const previous = activityMode;
  activityMode = kind;
  $('toolActivity').hidden = !kind;
  for (const [key, button] of Object.entries(activityButtons)) button.setAttribute('aria-expanded', String(key === kind));
  if (kind) $('toolActivityTitle').textContent = kind === 'browser' ? 'Browser activity' : 'Terminal activity';
  if (!kind && restoreFocus) activityButtons[previous]?.focus();
  renderToolActivity();
}
for (const [kind, button] of Object.entries(activityButtons)) {
  button.onclick = () => showToolActivity(activityMode === kind ? null : kind);
}
$('closeToolActivity').onclick = () => showToolActivity(null, true);
function containsToolActivity(node) {
  return node.nodeType === 1 && (node.hasAttribute('data-tool-category') || node.querySelector('[data-tool-category]'));
}
new MutationObserver((records) => {
  if (records.some((record) => record.type === 'attributes' ||
    [...record.addedNodes, ...record.removedNodes].some(containsToolActivity))) renderToolActivity();
}).observe($('messages'), { childList: true, subtree: true, attributes: true, attributeFilter: ['data-tool-state'] });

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
// Keep Markdown HTML images blocked. Replace plain MEDIA lines after sanitizing,
// never in code samples or links. Reuse requests as streaming text is repainted.
function showReplyImages(node) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const matches = [];
  while (walker.nextNode() && matches.length < 5) {
    const t = walker.currentNode;
    if (t.parentElement.closest('code,pre,a')) continue;
    const match = t.data.trim().match(/^MEDIA:(?:\/(?:home|Users)\/[\w.-]+\/work\/pxd-media\/([\w.-]+)|data:image\/(?:png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/]+=*)$/);
    if (match) matches.push([t, match[1], match[0].slice(6)]);
  }
  for (const [t, name, source] of matches) {
    if (source.length > 7000000 || (name && backend !== 'hermes')) continue;
    const scope = node._mediaScope ||= (runVisible(activeRun) ? activeRun.mediaScope : cfg.mediaScope);
    if (name && (!scope || scope !== cfg.mediaScope)) continue;
    const cache = node._replyImages ||= new Map();
    if (!cache.has(source)) cache.set(source, name ? H.call('replyImage', name, scope) : Promise.resolve(source));
    const slot = el('span', 'reply-image', 'Loading image…'); t.replaceWith(slot);
    const fail = () => { slot.textContent = name ? `Image unavailable: ${name}` : 'Invalid image'; };
    cache.get(source).then(url => {
      if (!node.contains(slot)) return;
      const img = imagePreview(url, name || 'Reply image');
      img.onerror = fail; img.onload = () => { if (node.isConnected && runVisible(activeRun)) scroll(); };
      slot.replaceChildren(img);
    }).catch(fail);
  }
}
function renderMarkdown(node, text) {
  node._raw = String(text || '');
  node.innerHTML = DOMPurify.sanitize(marked.parse(node._raw), { FORBID_TAGS: ['style', 'form', 'input', 'img'] });
  if (node._raw.includes('MEDIA:')) showReplyImages(node);
  node.querySelectorAll('pre > code').forEach((code) => {
    const lang = ((code.className.match(/language-([\w+#-]+)/) || [])[1] || '').toLowerCase();
    if (lang && hljs.getLanguage(lang)) { try { hljs.highlightElement(code); } catch { /* plain */ } }
    else if (code.textContent.length < 20000) { const r = hljs.highlightAuto(code.textContent); code.innerHTML = r.value; code.classList.add('hljs'); }
    const pre = code.parentElement;
    const box = el('div', 'code-block');
    const head = el('div', 'code-head');
    head.append(el('span', null, lang || 'code'));
    const btn = el('button', 'code-copy', 'Copy');
    btn.onclick = () => copyText(code.textContent, btn);
    head.append(btn);
    pre.replaceWith(box); box.append(head, pre);
  });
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
const ACCENTS = [
  ['Terracotta', '#d97757'], ['Blue', '#65a5fa'], ['Teal', '#35bfb4'],
  ['Green', '#75bc56'], ['Purple', '#a587f5'], ['Rose', '#ea78a8'],
];
const ACCENT_KEY = 'pxdh.accentColor';
const validAccent = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

function applyAccent(value) {
  const color = validAccent(value) ? value.toLowerCase() : ACCENTS[0][1];
  // Choose whichever foreground has greater contrast against the exact chosen color.
  const channels = color.slice(1).match(/../g).map((hex) => parseInt(hex, 16));
  const [r, g, b] = channels.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const root = document.documentElement.style;
  root.setProperty('--accent', color);
  root.setProperty('--accent-rgb', channels.join(', '));
  root.setProperty('--on-accent', luminance > (Math.sqrt(21) - 1) / 20 ? '#000' : '#fff');
  for (const preset of $('accentPresets').children) {
    preset.setAttribute('aria-pressed', String(preset.dataset.color === color));
  }
  $('accentPicker').value = color;
  $('accentHex').textContent = color.toUpperCase();
}

function chooseAccent(color) {
  applyAccent(color);
  try { localStorage.setItem(ACCENT_KEY, color); } catch { /* preview remains available without storage */ }
}

for (const [name, color] of ACCENTS) {
  const button = el('button', 'accent-preset', name);
  button.type = 'button';
  button.dataset.color = color;
  button.style.setProperty('--swatch', color);
  button.addEventListener('click', () => chooseAccent(color));
  $('accentPresets').append(button);
}
$('accentPicker').addEventListener('change', (e) => chooseAccent(e.currentTarget.value));
let savedAccent;
try { savedAccent = localStorage.getItem(ACCENT_KEY); } catch { /* use the default */ }
applyAccent(savedAccent);

const CHAT_WALLPAPER_KEY = 'pxdh.chatWallpaper.';
const RANDOM_BACKGROUNDS = BACKGROUNDS.filter((b) => b.file && !b.own);
let draftWallpaper = null;
let openChatWallpaper = null;

function chatWallpaper(id) {
  try {
    const saved = localStorage.getItem(CHAT_WALLPAPER_KEY + id);
    return RANDOM_BACKGROUNDS.some((b) => b.id === saved) ? saved : null;
  } catch { return null; }
}

function effectiveBackground() {
  if (backend === 'claude') return 'claude-contours';
  return (cfg.bgRandom === true && (current ? openChatWallpaper : draftWallpaper)) || cfg.bg;
}

function randomBackground(previous) {
  const choices = RANDOM_BACKGROUNDS.filter((b) => b.id !== previous);
  return choices[Math.floor(Math.random() * choices.length)].id;
}

async function applyBackground() {
  const layer = $('bgLayer');
  const id = effectiveBackground();
  const b = BACKGROUNDS.find((x) => x.id === id);
  let url = null;
  if (id === 'custom') {
    url = await H.customBg();
    if (effectiveBackground() !== id) return;
  } else if (b?.file && !b.animated) url = b.file;
  layer.dataset.scene = b?.animated ? b.id : '';
  layer.classList.toggle('still', cfg.bgMotion === false);
  if (b?.animated) layer.style.setProperty('--scene', `url("${b.file}")`);
  else layer.style.removeProperty('--scene');
  layer.style.backgroundImage = url ? `url("${url}")` : 'none';
  layer.style.opacity = (cfg.bgOpacity ?? 55) / 100;
  document.documentElement.style.setProperty('--glass', ((cfg.glass ?? 82) / 100).toFixed(2));
}

async function buildBgGrid() {
  const grid = $('bgGrid');
  const custom = await H.customBg();
  grid.replaceChildren();
  const opts = [...BACKGROUNDS, ...(custom ? [{ id: 'custom', name: 'Your image', url: custom }] : [])];
  for (const b of opts) {
    const o = el('button', `bg-opt${b.id === 'none' ? ' none' : ''}${(cfg.bg || 'neural') === b.id ? ' sel' : ''}`);
    o.type = 'button';
    o.setAttribute('aria-pressed', String((cfg.bg || 'neural') === b.id));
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

$('bgMotion').addEventListener('change', () => saveAppearance({ bgMotion: $('bgMotion').checked }));
$('bgRandom').addEventListener('change', () => {
  const enabled = $('bgRandom').checked;
  if (!current) draftWallpaper = enabled ? randomBackground(effectiveBackground()) : null;
  void saveAppearance({ bgRandom: enabled });
});

function applyChatPrefs() {
  document.documentElement.style.setProperty('--chat-size', `${cfg.fontSize ?? 15}px`);
  document.body.classList.toggle('show-times', !!cfg.showTimes);
}
$('fontSize').addEventListener('input', () => { cfg.fontSize = Number($('fontSize').value); $('fontSizeVal').textContent = `${cfg.fontSize}px`; applyChatPrefs(); });
$('fontSize').addEventListener('change', () => H.setCfg({ fontSize: cfg.fontSize }));
$('showTimes').addEventListener('change', () => { cfg.showTimes = $('showTimes').checked; applyChatPrefs(); H.setCfg({ showTimes: cfg.showTimes }); });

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
  try { await H.call('health'); c.className = 'conn ok'; c.querySelector('.txt').textContent = backend === 'claude' ? 'Local Claude' : 'Connected'; c.title = (backend === 'claude' ? cfg.claudeHost : cfg.baseUrl) || ''; return true; }
  catch (e) { c.className = 'conn bad'; c.querySelector('.txt').textContent = 'Not connected'; c.title = String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); return false; }
}

// ---------- sessions ----------
let chatListRevision = 0;
async function loadSessions() {
  const revision = ++chatListRevision;
  const list = $('sessionList');
  const agent = backend;
  try {
    const res = await H.call('listSessions');
    if (revision !== chatListRevision || backend !== agent || !list?.ownerDocument?.defaultView?.document) return;
    const focusId = focusedChatRow(list)?.dataset.sessionId;
    closeChatMenu();
    list.replaceChildren();
    for (const s of res.data || []) {
      if (s.hidden) continue;
      const project = projectStore.projectFor(agent, s.id);
      const name = s.title || s.preview || s.id;
      const li = el('li', s.id === current ? 'sel' : '', name);
      li.dataset.projectId = project?.id || '';
      sessionModels[s.id] = s.model || ''; sessionNames[s.id] = { name, source: s.source };
      if (readOnly(s.source)) li.append(el('span', 'src', sourceName(s.source)));
      if (activeRun?.sessionId === s.id && s.id !== current) li.append(el('span', 'badge on run-badge', activeRun.pendingApproval ? 'needs approval' : 'working'));
      li.dataset.sessionId = s.id;
      li.dataset.search = `${name} ${s.preview || ''}`.toLowerCase();
      li.title = `${name}\n${s.source || ''} · ${s.message_count ?? 0} messages`;
      const chat = { id: s.id, name, agent };
      li.tabIndex = 0;
      li.setAttribute('aria-haspopup', 'menu');
      li.onclick = () => { showTab('chat'); openSession(s.id, name, s.source); };
      li.oncontextmenu = (e) => { e.preventDefault(); openChatMenu(chat, li, e.clientX, e.clientY); };
      li.onkeydown = (e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          const rect = li.getBoundingClientRect();
          openChatMenu(chat, li, rect.left, rect.bottom);
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault(); li.click();
        }
      };
      list.append(li);
    }
    filterChats();
    if (focusId) {
      const rows = [...list.querySelectorAll('li[data-session-id]:not([hidden])')];
      (rows.find(row => row.dataset.sessionId === focusId) || $('chatSearch')).focus();
    }
  } catch (e) {
    if (revision !== chatListRevision || backend !== agent || !list?.ownerDocument?.defaultView?.document) return;
    const restoreFocus = focusedChatRow(list);
    closeChatMenu();
    list.replaceChildren(el('li', 'note', 'Could not load chats'));
    if (restoreFocus) $('chatSearch').focus();
  }
}
function focusedChatRow(list) {
  const focused = document.activeElement;
  const row = chatMenu.contains(focused) ? chatMenuTarget?.row : focused?.closest('li[data-session-id]');
  return row && list.contains(row) ? row : null;
}
function filterChats() {
  const q = $('chatSearch').value.trim().toLowerCase();
  document.querySelectorAll('#sessionList li[data-search]').forEach((li) => {
    const projectMatch = !activeProjectId || li.dataset.projectId === activeProjectId;
    li.hidden = !projectMatch || (!!q && !li.dataset.search.includes(q));
  });
}
$('chatSearch').oninput = filterChats;
$('chatSearch').onkeydown = (e) => {
  if (e.key === 'Escape') { e.target.value = ''; filterChats(); e.target.blur(); }
  if (e.key === 'Enter') { const li = [...document.querySelectorAll('#sessionList li[data-search]')].find((x) => !x.hidden); if (li) li.click(); }
};

// Sidebar actions always use the row that opened the menu, not the visible transcript.
const chatMenu = $('chatMenu');
const chatRename = $('chatRename');
let chatMenuTarget = null;
let renameTarget = null;
const deletingChats = new Set();
const chatKey = (agent, id) => JSON.stringify([agent, id]);
const chatIsBusy = ({ id, agent }) => deletingChats.has(chatKey(agent, id)) || activeRun?.sessionId === id || (current === id && sending);

function closeChatMenu() {
  if (chatMenu.hidePopover && chatMenu.matches(':popover-open')) chatMenu.hidePopover();
}
function openChatMenu(chat, row, x, y) {
  closeChatMenu();
  chatMenuTarget = { ...chat, row };
  $('chatMenuTitle').textContent = chat.name;
  $('chatMenuTitle').title = chat.name;
  chatMenu.querySelector('[data-action=delete]').disabled = chatIsBusy(chat);
  const projectAction = chatMenu.querySelector('[data-action=project]');
  projectAction.disabled = chat.agent !== 'hermes';
  projectAction.title = chat.agent === 'hermes' ? 'Associate or remove this chat from a project' : 'Projects apply only to Hermes chats';
  row.focus({ preventScroll: true });
  chatMenu.showPopover();
  const { width, height } = chatMenu.getBoundingClientRect();
  chatMenu.style.left = `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`;
  chatMenu.style.top = `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`;
  chatMenu.querySelector('button').focus({ preventScroll: true });
}
chatMenu.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' || e.key === 'Tab') {
    const row = chatMenuTarget?.row;
    closeChatMenu(); row?.focus({ preventScroll: true });
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
  } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
    e.preventDefault();
    const items = [...chatMenu.querySelectorAll('button:not(:disabled)')];
    const index = items.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    items[next].focus();
  }
});
window.addEventListener('resize', closeChatMenu);
window.addEventListener('blur', closeChatMenu);
document.addEventListener('pointerdown', (e) => { if (!chatMenu.contains(e.target)) closeChatMenu(); });
chatMenu.addEventListener('click', async (e) => {
  const action = e.target.closest('button')?.dataset.action;
  const chat = chatMenuTarget;
  if (!action || !chatMenu.matches(':popover-open') || !chat || chat.agent !== backend) return;
  closeChatMenu();
  chat.row.focus({ preventScroll: true });
  try {
    if (action === 'export') await exportChat(chat);
    if (action === 'project' && chat.agent === 'hermes') {
      projectChatTarget = { id: chat.id, agent: chat.agent };
      const select = $('chatProjectSelect'); select.replaceChildren();
      select.append(new Option('No project', ''));
      for (const p of projectStore.list()) select.append(new Option(p.name, p.id));
      select.value = projectStore.projectFor(chat.agent, chat.id)?.id || '';
      $('chatProjectDialog').returnValue = '';
      $('chatProjectDialog').showModal();
    }
    if (action === 'rename') {
      renameTarget = chat;
      chatRename.returnValue = '';
      $('chatRenameInput').value = chat.name;
      chatRename.showModal(); $('chatRenameInput').select();
    }
    if (action === 'delete' && !chatIsBusy(chat) && confirm(`Delete “${chat.name}”? This cannot be undone.`)) {
      const key = chatKey(chat.agent, chat.id);
      deletingChats.add(key);
      try { await H.call('deleteSession', chat.id); }
      finally { deletingChats.delete(key); }
      projectStore.associate(chat.agent, chat.id, null);
      if (chat.agent !== backend) return;
      if (lastChat()?.id === chat.id) rememberChat(null);
      if (current === chat.id) resetChat($('chat').classList.contains('active'));
      else loadSessions();
    }
  } catch (e) { alert(e.message); }
});
$('cancelChatRename').onclick = () => chatRename.close();
chatRename.addEventListener('close', async () => {
  const chat = renameTarget;
  renameTarget = null;
  if (chat?.agent === backend && (document.activeElement === document.body || document.activeElement === chat.row)) {
    const row = [...$('sessionList').children].find(row => !row.hidden && row.dataset.sessionId === chat.id);
    (row || $('chatSearch')).focus({ preventScroll: true });
  }
  const title = $('chatRenameInput').value.trim();
  if (chatRename.returnValue !== 'save' || !chat || chat.agent !== backend || !title || title === chat.name) return;
  try {
    await H.call('renameSession', chat.id, title);
    if (chat.agent !== backend) return;
    if (current === chat.id) currentTitle = title;
    if (lastChat()?.id === chat.id) rememberChat({ title });
    loadSessions();
  } catch (e) { alert(e.message); }
});

async function exportChat({ id, name, agent }) {
  const res = await H.call('messages', id);
  const parts = [`# ${name}\n`];
  for (const m of res.data || []) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const text = textOf(m.content);
    if (text) parts.push(`**${m.role === 'user' ? 'You' : BACKEND_TEXT[agent].name}:**\n\n${text}\n`);
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([parts.join('\n')], { type: 'text/markdown' }));
  a.download = `${name.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80).trim() || 'chat'}.md`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// Scroll-to-bottom button.
$('scroller').addEventListener('scroll', () => {
  const s = $('scroller'); $('toBottom').hidden = s.scrollHeight - s.scrollTop - s.clientHeight < 200;
});
$('toBottom').onclick = () => { const s = $('scroller'); s.scrollTo({ top: s.scrollHeight, behavior: 'smooth' }); };

// Keyboard shortcuts.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || $('chatRename').open || (chatMenu.hidePopover && chatMenu.matches(':popover-open'))) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); }
  else if (ctrl && e.key.toLowerCase() === 'k') { e.preventDefault(); setSidebar(false); $('chatSearch').focus(); $('chatSearch').select(); }
  else if (ctrl && e.key === ',') { e.preventDefault(); showTab('settings'); }
  else if (ctrl && e.key.toLowerCase() === 'l') { e.preventDefault(); showTab('chat'); $('input').focus(); }
  else if (e.key === 'Escape' && voiceRec) { e.preventDefault(); cancelVoice(); }
  else if (e.key === 'Escape' && activityMode) { e.preventDefault(); showToolActivity(null, true); }
  else if (e.key === 'Escape' && activeRun && $('modelMenu').hidden) { $('stopBtn').click(); }
});

function newChat() {
  if (sending) return;
  resetChat();
}
function resetChat(reveal = true) {
  clearImageDraft();
  $('input').value = ''; $('input').style.height = 'auto';
  sessionLoadRevision += 1;
  draftWallpaper = cfg.bgRandom === true ? randomBackground(effectiveBackground()) : null;
  current = null; currentSource = null; $('roNote').hidden = true; rememberChat(null);
  draftAllowAll = false; syncAllowAll();
  void applyBackground();
  currentTitle = 'New chat';
  $('messages').replaceChildren(); setWelcome();
  loadSessions();
  if (reveal) { showTab('chat'); $('input').focus(); }
}

let sessionModels = {};
const sessionNames = {};
let histGroup = null;
let sessionLoadRevision = 0;
// ---------- reopen the last chat after a restart (Hermes restarts the app to load a new build) ----------
const LAST_CHAT_KEY = 'pxd.lastChat';
const lastChatKey = () => (backend === 'claude' ? `${LAST_CHAT_KEY}.claude` : LAST_CHAT_KEY);
function lastChat() { try { const v = JSON.parse(localStorage.getItem(lastChatKey()) || 'null'); return v && typeof v.id === 'string' ? v : null; } catch { return null; } }
function rememberChat(patch) {
  try {
    if (patch === null) { localStorage.removeItem(lastChatKey()); return; }
    localStorage.setItem(lastChatKey(), JSON.stringify({ ...(lastChat() || {}), ...patch }));
  } catch { /* storage can be unavailable */ }
}
const RUN_DONE = /^(completed|complete|succeeded|success|failed|error|cancelled|canceled|stopped|interrupted|expired)$/i;
// A reply that was still being written when the app closed: show that Hermes is working, then reload the chat.
async function followOrphanRun(id, title, source, runId) {
  const status = makeStatus(); status._text.textContent = `${agentName()} is still working on this…`;
  $('messages').append(status); scroll();
  const until = Date.now() + 45 * 60 * 1000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 3000));
    if (current !== id || activeRun) { stopStatus(status); return; }
    let st = '';
    try { st = String((await H.call('getRun', runId))?.status || ''); } catch { st = 'gone'; }
    if (st === 'gone' || RUN_DONE.test(st)) break;
  }
  stopStatus(status); rememberChat({ runId: null });
  if (current === id && !activeRun) openSession(id, title, source);
}
async function reopenLastChat() {
  const last = lastChat();
  if (!last || current) return;
  if (backend === 'claude') claudeIds.add(last.id);
  await openSession(last.id, last.title, last.source);
  if (last.runId) followOrphanRun(last.id, last.title, last.source, last.runId);
}

async function openSession(id, title, source) {
  if (sending) return;
  if (id !== current) clearImageDraft();
  const historyScope = cfg.mediaScope;
  const revision = ++sessionLoadRevision;
  histGroup = null;
  rememberChat({ id, title: title || id, source: source || null, runId: lastChat()?.id === id ? lastChat().runId || null : null });
  const sessionModel = sessionModels[id] || '';
  current = id; currentSource = source || null;
  const associatedProject = projectStore.projectFor(backend, id);
  activeProjectId = associatedProject?.id || null;
  renderProjects();
  syncAllowAll();
  openChatWallpaper = chatWallpaper(id);
  draftWallpaper = null;
  void applyBackground();
  void pollSubagents();
  $('roNote').hidden = !readOnly(currentSource);
  $('roNote').textContent = readOnly(currentSource) ? `This chat came from ${sourceName(currentSource)}, so Hermes keeps it read-only here. Sending a message starts a new chat.` : '';
  currentTitle = title || id;
  const box = $('messages'); box.replaceChildren();
  loadSessions();
  try {
    const res = await H.call('messages', id);
    if (revision !== sessionLoadRevision || current !== id || historyScope !== cfg.mediaScope) return;
    let histPlan = null;
    const awaitingReply = [];
    let anchor = null, position = 0;
    const historicalPlans = [];
    for (const m of res.data || []) {
      const follow = m.role === 'user' && backend === 'hermes' && confirmedFollow(textOf(m.content), id, anchor, position);
      if (m.role === 'user' && !follow) { histPlan = null; anchor = null; }
      if (m.role === 'tool' && m.tool_call_id) { anchor = m.tool_call_id; position = 0; }
      if (m.role === 'tool' && TODO_TOOLS.has(m.tool_name)) {
        const snapshot = planSnapshot(m);
        if (snapshot) {
          if (!histPlan) { histPlan = makePlan(); historicalPlans.push(histPlan); box.append(histPlan); }
          histPlan._snapshots.push(snapshot);
        }
        continue;
      }
      if (m.role !== 'user' && m.role !== 'assistant') continue;
      const t = textOf(m.content);
      const images = m.role === 'user' ? messageImages(m.content) : [];
      if (assistantWork(m)) for (const node of awaitingReply.splice(0)) receipt(node, true);
      if (m.role === 'user') {
        if (follow) position++;
        if (!follow) awaitingReply.length = 0;
        if (t || images.length) {
          const node = addMsg('user', follow || t, m.timestamp, undefined, images);
          if (!follow) awaitingReply.push(node);
          else receipt(node, true);
        }
      } else if (t) addMsg('assistant', t, m.timestamp, m.model || sessionModel, images);
      if ((m.tool_calls || []).some((tc) => !TODO_TOOLS.has(tc.function?.name || tc.name))) {
        const g = histGroup && histGroup.isConnected && histGroup === $('messages').lastElementChild ? histGroup : (histGroup = activityGroup(null));
        g._parts.history = true; g._parts.done = true;
        for (const tc of m.tool_calls) {
          const name = tc.function?.name || tc.name || 'tool';
          if (TODO_TOOLS.has(name)) continue;
          let args = ''; try { const a = JSON.parse(tc.function?.arguments || '{}'); args = a.name || a.command || a.path || a.query || a.url || a.goal || ''; } catch { /* plain */ }
          const row = addStep(g, name, typeof args === 'string' ? args : ''); finishStep(g, row, false);
        }
      }
    }
    const models = readPlanModels(id);
    for (const p of historicalPlans) renderPlan(p, p._snapshots, false, models);
  } catch (e) { if (revision === sessionLoadRevision && current === id) box.append(el('div', 'error', e.message)); }
  if (revision !== sessionLoadRevision || current !== id) return;
  reattachRun(id);
  if (!activeRun && lastRun?.plan?.isConnected) placePlan(lastRun);
  setWelcome(); scroll();
}

// A run keeps going when its chat is left; its events render only while that chat is shown.
function runVisible(r) { return !!r && r.sessionId === current; }
function reattachRun(id) {
  const r = activeRun;
  if (!r || r.sessionId !== id) return;
  r.bubble = null; r.text = ''; r.group = null; r.tools = new Map(); r.subs = new Map();
  if (r.pendingApproval) showApproval(r.runId, r.pendingApproval);
  placePlan(r);
  if (r.thinking && !r.thinking.hidden) $('messages').append(r.thinking);
}

function copyText(text, btn) {
  navigator.clipboard.writeText(text).then(() => {
    if (!btn) return;
    const old = btn.textContent; btn.textContent = 'Copied'; btn.classList.add('done');
    setTimeout(() => { btn.textContent = old; btn.classList.remove('done'); }, 1400);
  });
}

function replyModelPill(model, usage) {
  const total = usage?.total_tokens;
  const count = Number.isSafeInteger(total) && total > 0 ? `${total.toLocaleString()} tokens` : '';
  const confirmed = typeof model === 'string' && !!model.trim();
  if (!confirmed && !count) return null;
  const name = confirmed ? modelName(model) : 'Model unconfirmed';
  const pill = el('span', 'model-pill', count ? `${name} · ${count}` : name);
  pill.title = confirmed ? model : 'The gateway did not report the serving model';
  const label = confirmed ? `Model: ${name}` : name;
  pill.setAttribute('aria-label', count ? `${label}; run usage: ${count}` : label);
  return pill;
}

function addMsg(role, text, when, model, images = []) {
  const turn = el('div', `turn ${role}`);
  const d = el('div', `msg ${role}`);
  if (role === 'assistant') renderMarkdown(d, text); else { renderText(d, text); d._raw = String(text || ''); }
  if (images.length) {
    d._images = images;
    const strip = el('div', 'message-images');
    images.forEach((url, i) => strip.append(imagePreview(url, `Attached image ${i + 1}`)));
    d.append(strip);
  }
  const bar = el('div', 'msg-bar');
  const t = when ? new Date(typeof when === 'number' ? when * 1000 : when) : new Date();
  bar.append(el('span', 'msg-time', t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
  const pill = role === 'assistant' ? replyModelPill(model) : null;
  if (pill) bar.append(pill);
  const copy = el('button', 'mini', 'Copy'); copy.title = 'Copy this message';
  copy.onclick = () => copyText(d._raw, copy); bar.append(copy);
  if (role === 'user') {
    const edit = el('button', 'mini', 'Edit'); edit.title = 'Put this message back in the input box';
    edit.onclick = () => { if (!sending) loadMessageDraft(d); };
    bar.append(edit);
  } else {
    const retry = el('button', 'mini', 'Retry'); retry.title = `Ask ${agentName()} again with the message before this reply`;
    retry.onclick = () => retryFrom(turn); bar.append(retry);
  }
  turn.append(d, bar);
  $('messages').append(turn); setWelcome(); return d;
}

// A successful steer only means queued. Look for the injected user turn
// after a tool from this run, followed by actual assistant work.
function receipt(node, read) {
  if (!node?.isConnected) return;
  const bar = node.closest('.turn').querySelector('.msg-bar');
  const mark = bar.querySelector('.receipt') || el('span', 'receipt');
  mark.classList.toggle('read', read);
  mark.title = read ? 'Acknowledged by assistant' : 'Waiting for assistant acknowledgment';
  mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', mark.title);
  mark.textContent = read ? '✓' : '◷';
  if (!mark.parentElement) bar.prepend(mark);
}
// Never reconstruct a steer acknowledgment from wrapper-shaped user text.
// Keep only a bounded, in-memory record of live confirmations for reopening.
const confirmedReceipts = new Map();
const receiptKey = (session, call, index) => JSON.stringify([projectScope(), session, call, index]);
function confirmedFollow(raw, session, call, index) {
  const text = injectedText(raw);
  if (text && call && confirmedReceipts.get(receiptKey(session, call, index)) === text) return text;
}
function injectedText(text) {
  return /^\[OUT-OF-BAND USER MESSAGE — [^\n]*\]\n([\s\S]+)\n\[\/OUT-OF-BAND USER MESSAGE\]$/.exec(text)?.[1]?.trim();
}
function assistantWork(m) {
  return m.role === 'assistant' && (m.tool_calls?.length || textOf(m.content).trim());
}
async function checkReceipts(r, attempt = 0) {
  const valid = () => runVisible(r) && backend === 'hermes' && r.scope === projectScope() && r.queue.some(q => q.node.isConnected && !q.read);
  if (!valid() || !r.callIds.size) return;
  if (r.checking) { r.recheck = true; return; }
  r.lastCheck = Date.now();
  clearTimeout(r.receiptTimer);
  r.checking = true;
  const batch = r.queue.slice();
  try {
    const rows = (await H.call('messages', r.sessionId)).data || [];
    if (!valid() || r.steering) return;
    const start = rows.findIndex(m => m.role === 'tool' && r.callIds.has(m.tool_call_id));
    if (start < 0) return;
    let anchor = null, position = 0;
    const waiting = [], seen = new Map();
    for (const m of rows.slice(start)) {
      if (m.role === 'tool' && m.tool_call_id) { anchor = m.tool_call_id; position = 0; }
      if (m.role === 'user') {
        const text = injectedText(textOf(m.content));
        if (!text || !batch.some(q => q.text === text) || !r.callIds.has(anchor)) break;
        waiting.push({ text, key: receiptKey(r.sessionId, anchor, position) });
        position++;
      } else if (waiting.length && assistantWork(m)) {
        for (const { text, key } of waiting.splice(0)) {
          if (!seen.has(text)) seen.set(text, []);
          seen.get(text).push(key);
        }
      }
    }
    for (const [text, keys] of seen) {
      const matches = r.queue.filter(q => q.text === text);
      if (matches.length !== keys.length || matches.some(q => !batch.includes(q))) continue;
      matches.forEach((q, i) => {
        q.read = true; receipt(q.node, true);
        confirmedReceipts.set(keys[i], text);
        if (confirmedReceipts.size > 256) confirmedReceipts.delete(confirmedReceipts.keys().next().value);
      });
    }
  } catch { /* Never infer acknowledgment from a missing transcript. */ }
  finally {
    r.checking = false;
    if (r.recheck) { r.recheck = false; void checkReceipts(r); }
    else if (valid() && attempt < 4) r.receiptTimer = setTimeout(() => checkReceipts(r, attempt + 1), 600 * (attempt + 1));
  }
}

function retryFrom(turn) {
  if (activeRun || sending) return;
  let p = turn.previousElementSibling;
  while (p && !p.classList.contains('user')) p = p.previousElementSibling;
  const message = p?.querySelector('.msg');
  if (!message?._raw && !message?._images?.length) return;
  loadMessageDraft(message); $('composer').requestSubmit();
}

// ---------- plan: Hermes's todo_list shown as a live checklist ----------
// Sent with every run (Hermes's /v1/runs "instructions", an extra system prompt for the turn): without it the
// model rarely keeps a list, and the checklist is what this app shows to follow the work.
const RUN_INSTRUCTIONS = `For an image reply, save a copy of the intended raster image (up to 5 MiB) in ~/work/pxd-media with a unique simple alphanumeric filename and extension. Put MEDIA: followed by its absolute path alone on a line. Only files explicitly shared there are viewable.

REQUIRED in this chat: keep a live todo_list. pxdHermes displays it as a live checklist for the user.

Rule: if the request will take more than one tool call or has 3+ parts, your VERY FIRST response must call todo_list with the full plan before or together with any other tool call. Example first response for "clone X, install, test, report":
  todo_list({"todos":[{"id":"1","content":"Clone X","status":"in_progress"},{"id":"2","content":"Install dependencies","status":"pending"},{"id":"3","content":"Run tests","status":"pending"},{"id":"4","content":"Report results","status":"pending"}]})  + terminal(git clone ...)
Then, in each later response, when a step is done, call todo_list({"merge":true,"todos":[{"id":"1","content":"Clone X","status":"completed"},{"id":"2","content":"Install dependencies","status":"in_progress"}]}) alongside the next tool call. Before the final answer, mark all items completed (or cancelled). One item in_progress at a time.
Only skip this for a plain question you can answer without tools, or a single tool call.`;
const TODO_TOOLS = new Set(['todo_list', 'todo']);
function parseTodos(content) {
  try {
    const d = typeof content === 'string' ? JSON.parse(content) : content;
    const list = Array.isArray(d) ? d : d?.todos;
    if (!Array.isArray(list)) return null;
    return list.filter((t) => t && typeof t.content === 'string')
      .map((t) => ({ id: String(t.id ?? ''), content: t.content, status: String(t.status || 'pending'), parent: t.parent ? String(t.parent) : '' }));
  } catch { return null; }
}
function planSnapshot(m) {
  const todos = parseTodos(m.content);
  return todos && { todos, time: m.timestamp, call: m.tool_call_id };
}
// Each todo result is a full snapshot. Replay the turn so fast updates and reopened chats
// use server timestamps, not when the desktop happened to observe each transition.
function planFromMessages(msgs, calls) {
  const snapshots = [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'user' && !injectedText(textOf(m.content))) break;
    if (m.role === 'tool' && calls.has(m.tool_call_id) && TODO_TOOLS.has(m.tool_name)) {
      const snapshot = planSnapshot(m);
      if (snapshot) snapshots.push(snapshot);
    }
  }
  return snapshots.reverse();
}
const PLAN_MODELS_KEY = 'pxdh.planModels.';
function readPlanModels(id) {
  try { return new Map(JSON.parse(localStorage.getItem(PLAN_MODELS_KEY + id) || '[]')); } catch { return new Map(); }
}
function rememberPlanModels(r) {
  const models = readPlanModels(r.sessionId);
  if (!r.planModel) return models;
  for (const call of r.planCalls || []) models.set(call, [r.planModel, true]);
  try { localStorage.setItem(PLAN_MODELS_KEY + r.sessionId, JSON.stringify([...models].slice(-256))); } catch { /* storage unavailable */ }
  return models;
}
function checklistRows(snapshots) {
  let previous = new Map();
  for (const { todos, time, call } of snapshots) {
    previous = new Map(todos.map((t) => {
      const before = t.id ? previous.get(t.id) : null;
      const state = before?.status === t.status ? { start: before.start, elapsed: before.elapsed, call: before.call } : {};
      if (t.status === 'in_progress' && before?.status !== 'in_progress') state.start = time;
      if (t.status === 'completed' && before?.status !== 'completed') {
        if (before?.status === 'in_progress' && Number.isFinite(before.start) && Number.isFinite(time) && time >= before.start) state.elapsed = time - before.start;
        state.call = call;
      }
      return [t.id || t, { ...t, ...state }];
    }));
  }
  return [...previous.values()];
}
function planDuration(seconds) {
  if (!Number.isFinite(seconds)) return 'Time unavailable';
  if (seconds < 1) return '<1s';
  const s = Math.floor(seconds);
  return [s >= 3600 ? `${Math.floor(s / 3600)}h` : '', s >= 60 ? `${Math.floor(s / 60) % 60}m` : '', `${s % 60}s`].filter(Boolean).join(' ');
}
function makePlan() {
  const p = el('div', 'plan'); p.setAttribute('role', 'group'); p.setAttribute('aria-label', 'Hermes’s plan');
  p._snapshots = [];
  const head = el('div', 'plan-head'); p._count = el('span', 'plan-n', '');
  head.append(el('span', 'plan-title', 'Plan'), p._count);
  p._list = el('ul', 'plan-list'); p.append(head, p._list);
  return p;
}
const PLAN_MARK = { completed: '✓', cancelled: '–', in_progress: '', pending: '' };
function renderPlan(p, snapshots, live, models) {
  p._snapshots = snapshots;
  const todos = checklistRows(snapshots);
  p.classList.toggle('live', !!live);
  const done = todos.filter((t) => t.status === 'completed').length;
  const total = todos.filter((t) => t.status !== 'cancelled').length;
  p._count.textContent = `${done} of ${total} done`;
  p._list.replaceChildren(...todos.map((t) => {
    const status = ['pending', 'in_progress', 'completed', 'cancelled'].includes(t.status) ? t.status : 'pending';
    const li = el('li', `plan-item ${status}${t.parent ? ' sub' : ''}`);
    const mark = el('span', 'plan-mark', PLAN_MARK[status]); mark.setAttribute('aria-hidden', 'true');
    const text = el('div', 'plan-step');
    text.append(el('span', 'plan-text', t.content));
    const [model, confirmed] = models.get(t.call) || [];
    const meta = status === 'completed' ? planDuration(t.elapsed) + (confirmed === true && model ? ` · Run model: ${model}` : '') : '';
    if (meta) text.append(el('span', 'plan-meta', meta));
    li.append(mark, text);
    li.setAttribute('aria-label', `${t.content}: ${status.replace('_', ' ')}${meta ? `; ${meta}` : ''}`);
    return li;
  }));
}
// After a todo_list call, read the full list Hermes stored (the run stream carries no result for chat runs).
async function refreshPlan(r, call) {
  const revision = r.planRevision = (r.planRevision || 0) + 1;
  for (let i = 0; i < 4; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 600));
    if (revision !== r.planRevision) return;
    let snapshots;
    try { snapshots = planFromMessages((await H.call('messages', r.sessionId)).data || [], r.planCalls); } catch { /* try again */ }
    if (revision !== r.planRevision) return;
    if (!snapshots?.some((s) => s.call === call)) continue;
    if (!r.plan) r.plan = makePlan();
    renderPlan(r.plan, snapshots, activeRun === r, r.planModels);
    if (runVisible(r) && (!activeRun || activeRun === r)) { placePlan(r); scroll(); }
    // A newer result can appear while an earlier one is still missing from the projection.
    const seen = new Set(snapshots.map((s) => s.call));
    if ([...r.planCalls].every((id) => seen.has(id))) return;
  }
}
// The plan stays pinned just above the live status line while the run works.
function placePlan(r) {
  if (!r.plan || !runVisible(r)) return;
  const box = $('messages');
  const previous = [...box.querySelectorAll('.plan')].find((p) => p !== r.plan && p._snapshots.some((s) => r.planCalls.has(s.call)));
  if (previous) previous.replaceWith(r.plan);
  if (r.thinking && r.thinking.isConnected) { if (r.plan.nextElementSibling !== r.thinking) box.insertBefore(r.plan, r.thinking); }
  else if (!r.plan.isConnected) box.append(r.plan);
}

// ---------- live status: what the run is doing right now ----------
const ACTIVE_LABELS = {
  skill_view: 'Reading a skill', skills_list: 'Looking through skills', skill_manage: 'Updating a skill',
  terminal: 'Running a command', process: 'Checking a process', execute_code: 'Running code',
  read_file: 'Reading a file', write_file: 'Writing a file', patch: 'Editing a file', search_files: 'Searching files',
  web_search: 'Searching the web', web_extract: 'Reading a web page', browser_navigate: 'Opening a page',
  browser_snapshot: 'Looking at the page', browser_click: 'Clicking on the page', browser_type: 'Typing on the page',
  browser_vision: 'Looking at the page', vision_analyze: 'Looking at an image', image_generate: 'Making an image',
  memory: 'Updating memory', session_search: 'Searching past chats', todo: 'Updating its plan', todo_list: 'Updating its plan',
  clarify: 'Asking a question', delegate_task: 'Handing work to subagents', cronjob: 'Managing a routine',
  send_message: 'Sending a message', text_to_speech: 'Making audio',
};
function makeStatus() {
  const s = el('div', 'thinking'); s.setAttribute('role', 'status'); s.setAttribute('aria-live', 'polite');
  s._text = el('span', 'status-text', 'Thinking'); s._time = el('span', 'status-time', '');
  s.append(el('span', 'status-dot'), s._text, s._time);
  s._started = Date.now();
  s._timer = setInterval(() => {
    const sec = Math.floor((Date.now() - s._started) / 1000);
    s._time.textContent = sec >= 2 ? (sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`) : '';
  }, 1000);
  return s;
}
function setStatus(s, label) { if (!s) return; s.hidden = false; s._text.textContent = label; s.title = label; }
function stopStatus(s) { if (!s) return; clearInterval(s._timer); s.remove(); }
// The label each run event puts on the status line; null hides it (the reply itself is streaming).
function statusFor(ev) {
  switch (ev.event) {
    case 'message.delta': case 'message.interim': return null;
    case 'tool.started': {
      const d = shortDetail(ev.preview);
      return `${ACTIVE_LABELS[ev.tool] || 'Working'}${d ? ` · ${d}` : ''}`;
    }
    case 'subagent.start': return `Subagent: ${shortDetail(ev.goal || ev.preview || '') || 'working'}`;
    case 'approval.request': return 'Waiting for your approval';
    case 'tool.completed': case 'subagent.complete': case 'approval.responded': case 'reasoning.available': return 'Thinking';
    default: return undefined; // no change
  }
}

// ---------- sidebar: active subagents from every chat ----------
const subGoals = new Map(); // child session id -> goal, from this app's own subagent.start events
const SUBAGENT_STALE_S = 30 * 60; // an unfinished row this quiet is treated as abandoned
function subagentGoal(r) {
  if (subGoals.has(r.id)) return subGoals.get(r.id);
  const text = String(r.preview || r.title || '');
  const task = text.match(/(?:^|\n)TASK:\s*\n?\s*([^\n]+)/);
  return shortDetail((task ? task[1] : text.replace(/^Subagent:\s*/, '').replace(/^CONTEXT:\s*/, '')) || 'Subagent task');
}
// What a subagent is doing now, from its newest message: the tool it called, or thinking.
function subagentDoing(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'tool') return 'Thinking';
    if (m.role === 'assistant' && (m.tool_calls || []).length) {
      const tc = m.tool_calls[m.tool_calls.length - 1]; const name = tc.function?.name || tc.name || '';
      let det = ''; try { const a = JSON.parse(tc.function?.arguments || '{}'); det = a.command || a.path || a.name || a.query || a.url || a.goal || ''; } catch { /* plain */ }
      det = typeof det === 'string' ? shortDetail(det) : '';
      return `${ACTIVE_LABELS[name] || 'Working'}${det ? ` · ${det}` : ''}`;
    }
    if (m.role === 'assistant') return 'Writing its answer';
    if (m.role === 'user') return 'Starting';
  }
  return 'Starting';
}
function ago(sec) { sec = Math.max(0, Math.round(sec)); return sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${Math.floor(sec / 3600)}h ${Math.floor(sec % 3600 / 60)}m`; }
let subPolling = false;
// A subagent whose run failed still ends with end_reason "agent_close"; Hermes marks it by closing the
// transcript with a notice row whose display_kind is "failed_turn" (agent/turn_failure_copy.py).
const FAILED_NOTICES = [/^Your request was not processed\b/, /^This turn did not complete\b/];
function subagentFailed(msgs) {
  const last = [...msgs].reverse().find((m) => m.role === 'assistant');
  return !!last && (last.display_kind === 'failed_turn' || FAILED_NOTICES.some((re) => re.test(String(last.content || ''))));
}
const subVerdicts = new Map(); // ended subagent id -> 'failed' | 'ok'
async function subagentVerdict(row) {
  if (!subVerdicts.has(row.id)) {
    try { subVerdicts.set(row.id, subagentFailed((await H.call('messages', row.id)).data || []) ? 'failed' : 'ok'); } catch { return 'ok'; }
  }
  return subVerdicts.get(row.id);
}
const SUBAGENT_FAILED_SHOW_S = 10 * 60; // a failed subagent stays in the sidebar this long
const subCards = new Map(); // subagent id -> its card in a chat; kept up to date after the run's reply ends
async function pollSubagents() {
  if (subPolling) return; subPolling = true;
  try {
    const res = await H.call('listSubagents');
    const now = Date.now() / 1000;
    const rows = (res.data || []).filter((r) => r.source === 'subagent');
    const live = rows.filter((r) => !r.ended_at && now - Number(r.last_active || r.started_at || 0) < SUBAGENT_STALE_S).slice(0, 8);
    const doing = await Promise.all(live.map((r) => H.call('messages', r.id).then((m) => subagentDoing(m.data || [])).catch(() => 'Working')));
    const recent = rows.filter((r) => r.ended_at && now - Number(r.ended_at) < SUBAGENT_FAILED_SHOW_S).slice(0, 8);
    const verdicts = await Promise.all(recent.map(subagentVerdict));
    const failed = recent.filter((r, i) => verdicts[i] === 'failed');
    renderSubagents(live, doing, now, failed);
    const doingMap = new Map(live.map((r, i) => [r.id, doing[i]]));
    syncRunSubagents(rows, doingMap);
    await updateSubCards(rows, doingMap);
  } catch { /* offline: keep the last list */ }
  finally { subPolling = false; }
}
async function updateSubCards(rows, doing) {
  for (const [id, card] of subCards) {
    if (!card.isConnected || card._done) { subCards.delete(id); continue; }
    const row = rows.find((x) => x.id === id);
    if (!row) continue;
    if (row.ended_at) {
      const failed = (await subagentVerdict(row)) === 'failed';
      const reason = failed ? 'failed' : row.end_reason && row.end_reason !== 'agent_close' ? row.end_reason.replace(/_/g, ' ') : 'completed';
      finishSubagent(card, { status: reason, tool_count: row.tool_call_count, duration_seconds: Number(row.ended_at) - Number(row.started_at) });
      if (failed) card._foot.textContent = card._foot.textContent.replace(/^failed(?: · )?/, 'Failed: it stopped before finishing · ').replace(/ · $/, '');
      subCards.delete(id);
      const g = card.closest('.activity');
      if (g?._parts) {
        if (failed) g._parts.errors += 1;
        if (!g._parts.done && !g._parts.list.querySelector('.spin') && activeRun?.group !== g) g._parts.done = true;
        updateGroup(g);
        if (failed) g._parts.last.textContent = `· Subagent failed: ${shortDetail(card.querySelector('.sub-goal')?.textContent || '')}`;
      }
    } else if (doing.has(id)) {
      card._foot.textContent = doing.get(id);
    }
  }
}
function renderSubagents(live, doing, now, failed = []) {
  const list = $('subagentList'); list.replaceChildren();
  $('subagentCount').textContent = live.length ? String(live.length) : '';
  for (const r of failed) {
    const li = el('li', 'sa-item failed');
    li.append(el('span', 'sa-dot'), el('div', 'sa-goal', subagentGoal(r)), el('div', 'sa-doing', 'Failed: it stopped before finishing'));
    li.append(el('div', 'sa-meta', [r.model ? modelName(r.model) : 'Model not reported', `ended ${ago(now - Number(r.ended_at))}`].join(' · ')));
    const parent = sessionNames[r.parent_session_id];
    li.title = `${subagentGoal(r)}\nFailed${r.model ? ` on ${r.model}` : ''}${parent ? `\nFrom: ${parent.name}` : ''}`;
    if (parent) { li.classList.add('link'); li.onclick = () => { showTab('chat'); openSession(r.parent_session_id, parent.name, parent.source); }; }
    list.append(li);
  }
  if (!live.length) { if (!failed.length) list.append(el('li', 'sa-empty', 'None running')); return; }
  live.forEach((r, i) => {
    const li = el('li', 'sa-item');
    const parent = sessionNames[r.parent_session_id];
    li.append(el('span', 'sa-dot'), el('div', 'sa-goal', subagentGoal(r)), el('div', 'sa-doing', doing[i]));
    const meta = [r.model ? modelName(r.model) : 'Model not reported', ago(now - Number(r.started_at || now))];
    if (parent) meta.push(parent.name);
    li.append(el('div', 'sa-meta', meta.join(' · ')));
    li.title = `${subagentGoal(r)}\n${r.model || ''}${parent ? `\nFrom: ${parent.name}` : ''}`;
    if (parent) { li.classList.add('link'); li.onclick = () => { showTab('chat'); openSession(r.parent_session_id, parent.name, parent.source); }; }
    list.append(li);
  });
}
// Cards in the running chat. Hermes's run stream does not carry subagent events for chat runs,
// so the cards come from the run chat's child sessions; a subagent.start event, when one arrives, is used too.
let lastRun = null; // the last finished run: Hermes often hands subagents off in the background, so they outlive the reply
function syncRunSubagents(rows, doing) {
  const r = activeRun || (lastRun && Date.now() / 1000 - lastRun.endedAt < SUBAGENT_STALE_S ? lastRun : null);
  if (!r || !runVisible(r)) return;
  r.subs = r.subs || new Map();
  for (const row of rows) {
    if (row.parent_session_id !== r.sessionId || Number(row.started_at || 0) < r.startedAt - 5) continue;
    let card = r.subs.get(row.id);
    if (!card || !card.isConnected) {
      if (row.ended_at && !card) continue; // finished before this view existed: history shows it
      card = addSubagent(activityGroup(r), { goal: subagentGoal(row), model: row.model });
      r.subs.set(row.id, card);
    }
    if (!card._done) subCards.set(row.id, card); // updateSubCards finishes it, even after the reply ends
  }
}
setInterval(pollSubagents, 4000);

// ---------- activity: tool calls and subagents, grouped and in plain words ----------
const TOOL_LABELS = {
  skill_view: 'Read skill', skills_list: 'Listed skills', skill_manage: 'Updated a skill',
  terminal: 'Ran a command', process: 'Checked a process', execute_code: 'Ran code',
  read_file: 'Read file', write_file: 'Wrote file', patch: 'Edited file', search_files: 'Searched files',
  web_search: 'Searched the web', web_extract: 'Read a web page', browser_navigate: 'Opened a page',
  browser_snapshot: 'Looked at the page', browser_click: 'Clicked on the page', browser_type: 'Typed on the page',
  browser_vision: 'Looked at the page', vision_analyze: 'Looked at an image', image_generate: 'Made an image',
  memory: 'Updated memory', session_search: 'Searched past chats', todo: 'Updated its plan', todo_list: 'Updated its plan',
  clarify: 'Asked a question', delegate_task: 'Handed work to subagents', cronjob: 'Managed a routine',
  send_message: 'Sent a message', text_to_speech: 'Made audio',
};
function toolLabel(name) {
  if (TOOL_LABELS[name]) return TOOL_LABELS[name];
  if (/^mcp_/.test(name)) return `Used ${name.replace(/^mcp_/, '').replace(/_/g, ' ')}`;
  const t = String(name || 'tool').replace(/[_-]+/g, ' ');
  return t[0].toUpperCase() + t.slice(1);
}
function shortDetail(preview) {
  const p = String(preview || '').replace(/\s+/g, ' ').trim();
  return p.length > 90 ? `${p.slice(0, 87)}…` : p;
}

// One collapsible block per run of activity between pieces of reply text.
function activityGroup(r) {
  if (r && r.group && r.group.isConnected) return r.group;
  const g = el('div', 'activity');
  const det = el('details'); const sum = el('summary');
  const icon = el('span', 'spin'); const title = el('span', 'act-title', 'Working…'); const last = el('span', 'act-last');
  sum.append(icon, title, last); det.append(sum);
  const list = el('div', 'act-list'); det.append(list); g.append(det);
  g._parts = { icon, title, last, list, count: 0, errors: 0, started: Date.now(), done: false };
  $('messages').append(g); setWelcome();
  if (r) r.group = g;
  return g;
}
function updateGroup(g) {
  const p = g._parts;
  const steps = `${p.count} step${p.count === 1 ? '' : 's'}`;
  if (p.done) {
    p.icon.className = p.errors ? 'act-err' : 'act-ok'; p.icon.textContent = p.errors ? '!' : '✓';
    const secs = Math.max(1, Math.round((Date.now() - p.started) / 1000));
    p.title.textContent = `Worked through ${steps}${p.errors ? ` · ${p.errors} had problems` : ''}`;
    p.last.textContent = p.history ? '' : `· ${secs}s`;
  } else {
    p.title.textContent = `Working… ${steps}`;
  }
}
function closeGroup(r) {
  const g = r?.group; if (!g || !g._parts) return;
  g._parts.done = true; g.querySelectorAll('.act-step .spin').forEach((x) => { x.className = 'act-ok'; x.textContent = '✓'; });
  updateGroup(g); r.group = null;
}
function addStep(g, name, preview) {
  const p = g._parts;
  const row = el('div', 'act-step');
  const state = el('span', 'spin');
  const label = el('span', 'act-label', toolLabel(name));
  const det = shortDetail(preview);
  row.append(state, label);
  if (det) row.append(el('span', 'act-detail', det));
  row.title = name;
  row._state = state; row._name = name;
  const category = toolCategory(name);
  if (category) { row.dataset.toolCategory = category; row.dataset.toolState = g._parts.history ? 'Recorded' : 'Running'; }
  p.list.append(row); p.count += 1;
  p.last.textContent = det ? `· ${toolLabel(name)}: ${det}` : `· ${toolLabel(name)}`;
  updateGroup(g);
  return row;
}
function finishStep(g, row, isErr, preview, duration) {
  if (!row) return;
  if (row.dataset.toolCategory && !g._parts.history) row.dataset.toolState = isErr ? 'Failed' : 'Finished';
  row._state.className = isErr ? 'act-err' : 'act-ok'; row._state.textContent = isErr ? '✕' : '✓';
  if (isErr) { row.classList.add('err'); g._parts.errors += 1; }
  if (duration) row.append(el('span', 'act-time', `${duration < 1 ? '<1' : Math.round(duration)}s`));
  if (preview && preview.trim()) {
    const more = el('details', 'act-result'); more.append(el('summary', null, 'Result'), el('pre', null, preview)); row.after(more);
  }
  updateGroup(g);
}
function addSubagent(g, ev) {
  const card = el('div', 'subagent');
  const head = el('div', 'sub-head');
  const state = el('span', 'spin');
  head.append(state, el('b', null, `Subagent${ev.task_count > 1 ? ` ${(ev.task_index ?? 0) + 1} of ${ev.task_count}` : ''}`));
  if (ev.model) { const pill = el('span', 'model-pill', modelName(ev.model)); pill.title = ev.model; head.append(pill); }
  card.append(head, el('div', 'sub-goal', ev.goal || ev.preview || 'Working on part of the task'));
  const foot = el('div', 'sub-foot'); card.append(foot);
  card._state = state; card._foot = foot;
  g._parts.list.append(card); g._parts.count += 1;
  g._parts.last.textContent = `· Subagent: ${shortDetail(ev.goal || ev.preview || '')}`;
  updateGroup(g);
  return card;
}
function finishSubagent(card, ev) {
  if (!card) return;
  const ok = !ev.status || /^(ok|success|completed|done)$/i.test(ev.status);
  card._done = true;
  card._state.className = ok ? 'act-ok' : 'act-err'; card._state.textContent = ok ? '✓' : '✕';
  const bits = [];
  if (ev.status && !ok) bits.push(ev.status);
  if (ev.tool_count != null) bits.push(`${ev.tool_count} tool${ev.tool_count === 1 ? '' : 's'}`);
  if (ev.duration_seconds != null) bits.push(`${Math.round(ev.duration_seconds)}s`);
  if (ev.cost_usd) bits.push(`${Number(ev.cost_usd).toFixed(3)}`);
  card._foot.textContent = bits.join(' · ');
  if (ev.summary) { const sm = el('details', 'act-result'); sm.append(el('summary', null, 'What it found'), el('div', 'sub-summary', ev.summary)); card.append(sm); }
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

// ---------- model picker ----------
// Turns ids like "openai/gpt-6.2-sol-900k" into "GPT-6.2 Sol 900K".
const BRANDS = { gpt: 'GPT', claude: 'Claude', gemini: 'Gemini', gemma: 'Gemma', grok: 'Grok', deepseek: 'DeepSeek', qwen: 'Qwen', kimi: 'Kimi',
  glm: 'GLM', minimax: 'MiniMax', mimo: 'MiMo', llama: 'Llama', oss: 'OSS', nemotron: 'Nemotron', nvidia: 'NVIDIA', phi: 'Phi', lfm: 'LFM',
  vl: 'VL', it: 'IT', rl: 'RL', ui: 'UI', tars: 'TARS', hy: 'Hy', r1: 'R1', bf16: 'BF16', fp8: 'FP8', mopd: 'MOPD', tng: 'TNG' };
const VENDORS = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', 'x-ai': 'xAI', deepseek: 'DeepSeek', 'deepseek-ai': 'DeepSeek', qwen: 'Qwen',
  moonshotai: 'Moonshot', minimax: 'MiniMax', minimaxai: 'MiniMax', 'z-ai': 'Zhipu', 'zai-org': 'Zhipu', xiaomi: 'Xiaomi', xiaomimimo: 'Xiaomi', nvidia: 'NVIDIA',
  meta: 'Meta', 'meta-llama': 'Meta', mistralai: 'Mistral', openrouter: 'OpenRouter' };
function prettyModel(id) {
  if (!id) return '';
  let name = String(id); let vendor = '';
  const slash = name.lastIndexOf('/');
  if (slash >= 0) { vendor = name.slice(0, slash); name = name.slice(slash + 1); }
  let free = false;
  if (/:free$/i.test(name)) { free = true; name = name.replace(/:free$/i, ''); }
  const words = [];
  // claude-sonnet-5-5 → "5.5"; claude-haiku-4-5-20251001 → "4.5" (dated snapshot suffix dropped)
  const parts = [];
  for (const part of name.split(/[-_ ]+/).filter(Boolean)) {
    if (/^\d{8}$/.test(part)) continue;
    if (/^\d{1,2}$/.test(part) && parts.length && /^\d{1,2}(\.\d{1,2})?$/.test(parts[parts.length - 1]) && !parts[parts.length - 1].includes('.')) parts[parts.length - 1] += `.${part}`;
    else parts.push(part);
  }
  for (const raw of parts) {
    const low = raw.toLowerCase();
    const m = low.match(/^([a-z]+)(\d[\d.]*)$/); // qwen3.8, k3, v4.1
    if (BRANDS[low]) words.push(BRANDS[low]);
    else if (/^\d[\d.]*$/.test(low)) words.push(low); // version
    else if (/^\d+(\.\d+)?[kmbt]$/.test(low)) words.push(low.toUpperCase()); // 900k, 120b
    else if (/^a\d+b$/.test(low)) words.push(low.toUpperCase()); // a12b
    else if (m && BRANDS[m[1]]) words.push(`${BRANDS[m[1]]} ${m[2]}`);
    else if (m && m[1].length <= 2) words.push(low.toUpperCase()); // k3, v4.1, m3
    else if (m) words.push(m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2]);
    else if (raw !== low) words.push(raw); // already has its own capitals
    else words.push(low[0].toUpperCase() + low.slice(1));
  }
  // GPT reads best as "GPT-6.2"
  let out = words.join(' ').replace(/^GPT (\d)/, 'GPT-$1').replace(/^GPT OSS/, 'GPT-OSS');
  if (free) out += ' (free)';
  return { name: out, vendor: VENDORS[vendor.toLowerCase()] || vendor };
}
const modelName = (id) => prettyModel(id).name || id;
// Models a provider lists but refuses on this account. Hermes lists CommandCode's whole catalog; these were
// tried one by one on 2026-12-19 on the Goat plan (MODEL_NOT_IN_PLAN, a broken model, or no tool calling).
// Any model a run later reports as MODEL_NOT_IN_PLAN is added on this computer.
const NOT_USABLE = {
  commandcode: ['gpt-6-astra', 'gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-5.6-terra',
    'gpt-5.5', 'gpt-5.4', 'gpt-5.3-codex', 'gpt-5.4-mini', 'google/gemini-4-carbon', 'google/gemini-4-neon', 'google/gemini-4-argon',
    'google/gemini-3.6-flash', 'google/gemini-3.5-flash', 'google/gemini-3.5-flash-lite', 'google/gemini-3.1-flash-lite', 'sakana/fugu-ultra',
    'meta/muse-spark-1.1', 'meta/muse-wonder-1.0', 'zai-org/GLM-5.1', 'MiniMaxAI/MiniMax-M2.7', 'Qwen/Qwen3.6-Max-Preview', 'stepfun/Step-3.5-Flash',
    'thinkingmachines/inkling', 'thinkingmachines/inkling-small', 'amazon/ergo-1.0', 'meta/muse-spark-1.3', 'meta/muse-ember'],
  'commandcode-anthropic': ['claude-sonnet-4-6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-haiku-4-5-20251001', 'claude-fable-5-1', 'claude-fable-5',
    'claude-opus-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5'],
};
const LOCKED_KEY = 'pxdHermes.lockedModels.v1';
function learnedLocked() { try { return JSON.parse(localStorage.getItem(LOCKED_KEY) || '{}') || {}; } catch { return {}; } }
// Keep old Plus refusals separate from the upgraded account's catalog.
const lockScope = (provider) => provider === 'openai-codex' ? `${provider}:pro` : provider;
function lockModel(provider, model) {
  if (!provider || !model) return;
  const key = lockScope(provider);
  const l = learnedLocked(); l[key] = [...new Set([...(l[key] || []), model])];
  localStorage.setItem(LOCKED_KEY, JSON.stringify(l));
}
const PROVIDER_NAMES = { 'claude-code': 'Claude Code', 'commandcode-anthropic': 'CommandCode · Claude', commandcode: 'CommandCode · open models', 'openai-codex': 'ChatGPT Pro' };
const provName = (p) => PROVIDER_NAMES[p?.slug] || p?.name || '';
const PROVIDER_ORDER = ['commandcode-anthropic', 'openai-codex', 'commandcode'];
function availableModels() {
  const groups = []; const learned = learnedLocked();
  for (const p of modelOptions?.providers || []) {
    if (!p.authenticated || !(p.models || []).length) continue;
    const bad = new Set([...(p.unavailable_models || []), ...(NOT_USABLE[p.slug] || []), ...(learned[lockScope(p.slug)] || [])]);
    // CommandCode serves Claude only over its Anthropic route, which has its own group.
    const models = p.models.filter((m) => !bad.has(m) && !(p.slug === 'commandcode' && /^claude-/i.test(m)));
    if (models.length) groups.push({ provider: p.slug, name: provName(p), current: p.is_current, models });
  }
  const rank = (g) => (g.current ? -1 : PROVIDER_ORDER.includes(g.provider) ? PROVIDER_ORDER.indexOf(g.provider) : PROVIDER_ORDER.length);
  groups.sort((a, b) => rank(a) - rank(b));
  return groups;
}

function modelLabel() {
  if (cfg.model?.model) return modelName(cfg.model.model);
  const d = modelOptions?.model;
  return d ? `Default · ${modelName(d)}` : 'Default model';
}

async function loadModels() {
  try { modelOptions = await H.call('models'); } catch { modelOptions = null; }
  loadGoatLimit();
  $('modelLabel').textContent = modelLabel();
  renderUsage(); renderModeControls();
}

// ---------- reasoning / speed ----------
// Shown only when /api/model/options reports the capability for the model a run would use.
// Choices are kept per provider:model in memory, so one model's override never reaches another.
const MODE_PREFS_KEY = 'pxdHermes.modeChoices.v1';
const modeChoices = new Map();
try {
  const stored = JSON.parse(localStorage.getItem(MODE_PREFS_KEY) || '{}');
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [key, value] of Object.entries(stored)) {
      if (typeof key === 'string' && value && typeof value === 'object' && !Array.isArray(value)) {
        modeChoices.set(key, { reasoning: typeof value.reasoning === 'string' ? value.reasoning : '', speed: typeof value.speed === 'string' ? value.speed : '' });
      }
    }
  }
} catch { /* unavailable or malformed storage: keep session preferences in memory */ }
function persistModeChoices() {
  try { localStorage.setItem(MODE_PREFS_KEY, JSON.stringify(Object.fromEntries(modeChoices))); } catch { /* storage can be unavailable */ }
}
// Used when a model reports reasoning without declaring its levels; the gateway clamps these per provider.
const DEFAULT_EFFORTS = ['low', 'medium', 'high'];
const EFFORT_LABEL = { none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };
function effectiveModel() {
  if (cfg.model?.model) return { provider: cfg.model.provider, model: cfg.model.model };
  return modelOptions?.model ? { provider: modelOptions.provider, model: modelOptions.model } : null;
}
function modeCaps() {
  const m = effectiveModel(); if (!m) return null;
  const caps = (modelOptions?.providers || []).find((p) => p.slug === m.provider)?.capabilities?.[m.model];
  return caps && typeof caps === 'object' ? caps : null;
}
function modeKey() { const m = effectiveModel(); return m ? `${m.provider}:${m.model}` : ''; }
function modeChoice() { const k = modeKey(); if (!modeChoices.has(k)) modeChoices.set(k, { reasoning: '', speed: '' }); return modeChoices.get(k); }
function effortLevels(caps) {
  if (caps?.reasoning !== true) return [];
  const declared = Array.isArray(caps.reasoning_efforts) ? caps.reasoning_efforts.filter((x) => typeof x === 'string' && x !== 'none') : [];
  return declared.length ? declared : DEFAULT_EFFORTS;
}
function speedLevels(caps) {
  if (caps?.fast !== true) return [];
  return ['normal', 'fast', ...(caps.ultrafast === true ? ['ultrafast'] : [])];
}
function renderModeControls() {
  const caps = modeCaps(); const choice = modeChoice();
  const efforts = effortLevels(caps); const speeds = speedLevels(caps);
  const canOff = caps?.reasoning === true && caps.can_disable_reasoning === true;
  const r = $('reasoningMode'); r.replaceChildren(new Option('Default', ''));
  if (canOff) r.append(new Option('Off', 'none'));
  for (const lv of efforts) r.append(new Option(EFFORT_LABEL[lv] || lv, lv));
  r.value = [...r.options].some((o) => o.value === choice.reasoning) ? choice.reasoning : '';
  const sp = $('speedMode'); sp.replaceChildren(new Option('Default', ''));
  for (const lv of speeds) sp.append(new Option(lv[0].toUpperCase() + lv.slice(1), lv));
  sp.value = [...sp.options].some((o) => o.value === choice.speed) ? choice.speed : '';
  renderModeSummary();
  $('reasoningWrap').hidden = !efforts.length;
  $('speedWrap').hidden = !speeds.length;
  $('modeControls').hidden = !efforts.length && !speeds.length;
}
$('reasoningMode').onchange = (e) => { modeChoice().reasoning = e.target.value; persistModeChoices(); renderModeControls(); };
$('speedMode').onchange = (e) => { modeChoice().speed = e.target.value; persistModeChoices(); renderModeControls(); };
// Non-default choices ride on the model button, e.g. "GPT-6.3 Astra · High · Fast".
function renderModeSummary() {
  const parts = [];
  for (const id of ['reasoningMode', 'speedMode']) {
    const sel = $(id); if (sel.value && sel.selectedOptions[0]) parts.push(id === 'reasoningMode' && sel.value === 'none' ? 'Reasoning off' : sel.selectedOptions[0].text);
  }
  $('modeSummary').textContent = parts.length ? ` · ${parts.join(' · ')}` : '';
}
// The gateway's model_options for this run; empty (nothing sent) when the model lacks the capability.
function runModelOptions() {
  const caps = modeCaps(); const choice = modeChoice(); const out = {};
  if (choice.reasoning === 'none' && caps?.reasoning === true && caps.can_disable_reasoning === true) out.reasoning = { enabled: false };
  else if (choice.reasoning && effortLevels(caps).includes(choice.reasoning)) out.reasoning = { effort: choice.reasoning };
  if (speedLevels(caps).includes(choice.speed)) {
    if (choice.speed === 'ultrafast') out.service_tier = 'ultrafast';
    else out.fast = choice.speed === 'fast';
  }
  return out;
}

// ---------- plan usage (session and weekly limits, e.g. a ChatGPT subscription) ----------
const USAGE_WARN = 80;
function resetText(iso) {
  if (!iso) return '';
  const t = new Date(iso); const mins = Math.round((t - Date.now()) / 60000);
  if (mins <= 0) return 'resets now';
  if (mins < 60) return `resets in ${mins} min`;
  if (mins < 24 * 60) return `resets in ${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `resets ${t.toLocaleDateString([], { weekday: 'short' })} ${t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}
function usageLevel(p) { return p >= 100 ? 'full' : p >= USAGE_WARN ? 'red' : p >= 50 ? 'yellow' : 'green'; }
// The menu shows both plans; the composer ring shows only the serving provider's plan.
let goatLimit = null; // { state: 'ok' | 'limited', resets_at } or null when unknown
let goatResetTimer;
let usageRoute = null; // provider from the latest completed run for this selection
let usageSelectionRevision = 0;
async function loadGoatLimit() {
  try { goatLimit = H.goatLimit ? await H.goatLimit() : null; } catch { goatLimit = null; }
  clearTimeout(goatResetTimer);
  const untilReset = Date.parse(goatLimit?.resets_at) - Date.now();
  if (goatLimit?.state === 'limited' && untilReset > 0 && untilReset <= 0x7fffffff) {
    goatResetTimer = setTimeout(renderUsage, untilReset);
  }
  renderUsage();
}
const pctOf = (w) => Math.max(0, Math.min(100, Math.round(w.used_percent)));
const winLabel = (w) => (/session|\b5[ -]?h(?:ours?)?\b/i.test(w.label) ? '5h' : /week/i.test(w.label) ? 'Week' : w.label);
const isGoatProvider = (provider) => provider === 'commandcode' || provider === 'commandcode-anthropic';
function usageSelection() {
  return JSON.stringify([cfg.model?.provider || '', cfg.model?.model || '']);
}
function planRows() {
  const provs = modelOptions?.providers || [];
  if (backend === 'claude') {
    // Claude Code reports the plan's 5-hour and weekly limits with each run.
    const p = provs.find((x) => x.slug === 'claude-code');
    return p ? [{ plan: 'claude-code', name: 'Claude plan', windows: (p.usage?.windows || []).filter((w) => typeof w.used_percent === 'number' && w.resets_at) }] : [];
  }
  const rows = [];
  const codex = provs.find((p) => p.slug === 'openai-codex');
  const cw = (codex?.usage?.windows || []).filter((w) => typeof w.used_percent === 'number' && w.resets_at);
  if (codex) rows.push({ plan: codex.slug, name: provName(codex), windows: cw });
  const goatLive = goatLimit?.state === 'limited' && goatLimit.resets_at && Date.parse(goatLimit.resets_at) > Date.now();
  if (goatLimit || provs.some((p) => isGoatProvider(p.slug))) rows.push({ plan: 'commandcode', name: 'Goat', goat: goatLimit ? (goatLive ? 'limited' : 'ok') : 'unknown', resets_at: goatLive ? goatLimit.resets_at : null });
  return rows;
}
function renderUsage() {
  const box = $('usage'); const warn = $('usageWarn'); const ring = $('usageRing');
  const rows = planRows();
  const selected = cfg.model?.provider || modelOptions?.provider;
  const served = usageRoute;
  // Before Hermes reports the route, an exhausted Goat plan can suggest ChatGPT
  // as a fallback. Label that as an estimate, not a confirmed route.
  const estimated = !served && isGoatProvider(selected) && rows.some((r) => r.goat === 'limited')
    && modelOptions?.providers?.some((p) => p.slug === 'openai-codex' && p.authenticated);
  const provider = served || (estimated ? 'openai-codex' : selected);
  const plan = isGoatProvider(provider) ? 'commandcode' : provider;
  const planName = rows.find((r) => r.plan === plan)?.name || PROVIDER_NAMES[provider] || provider;
  box.replaceChildren();
  box.hidden = !rows.length;
  const tips = []; const lines = [];
  const levels = { outer: null, inner: null };
  for (const r of rows) {
    const shown = r.plan === plan;
    const row = el('div', 'plan-row');
    row.append(el('span', 'plan-name', r.name));
    if (r.windows) {
      if (!r.windows.length) { row.append(el('span', 'plan-note', 'no usage reported yet')); if (shown) lines.push(`${r.name}: no usage reported yet`); }
      for (const w of r.windows) {
        const pct = pctOf(w);
        if (shown && winLabel(w) === '5h') levels.outer = pct;
        if (shown && winLabel(w) === 'Week') levels.inner = pct;
        const item = el('div', `usage-item ${usageLevel(pct)}`);
        const bar = el('span', 'usage-bar'); const fill = el('span', 'usage-fill'); fill.style.width = `${pct}%`; bar.append(fill);
        item.append(el('span', 'usage-lbl', winLabel(w)), bar, el('span', 'usage-pct', `${pct}%`));
        item.title = `${r.name} · ${w.label}: ${pct}% used, ${resetText(w.resets_at)}`;
        row.append(item); if (shown) lines.push(`${r.name} ${w.label}: ${pct}% used, ${resetText(w.resets_at)}`);
        if (pct >= USAGE_WARN) tips.push({ pct, text: `${pct >= 100 ? 'You have reached' : `You've used ${pct}% of`} your ${w.label.toLowerCase()} limit on ${r.name}. It ${resetText(w.resets_at)}.` });
      }
    } else {
      const txt = r.goat === 'limited' ? `5-hour limit reached · ${resetText(r.resets_at)}` : r.goat === 'ok' ? 'OK, not at its limit' : 'status unknown';
      const chip = el('span', `plan-chip ${r.goat === 'limited' ? 'full' : r.goat === 'ok' ? 'green' : 'none'}`, txt);
      chip.title = 'CommandCode does not report usage percentages, only when its 5-hour limit is hit.';
      row.append(chip); if (shown) lines.push(`Goat: ${txt}`);
      if (shown && r.goat === 'limited') levels.outer = 100;
    }
    box.append(row);
  }
  ring.hidden = !provider && !rows.length;
  for (const [side, pct] of Object.entries(levels)) {
    const arc = ring.querySelector(`.${side}`);
    arc.setAttribute('class', `${side} ${pct === null ? 'none' : usageLevel(pct)}`);
    arc.querySelector('.ring-fill').setAttribute('stroke-dasharray', `${pct ?? 0} 100`);
  }
  const empty = levels.outer === null && levels.inner === null;
  ring.className = empty ? 'usage-ring none' : plan === 'commandcode' ? 'usage-ring full' : 'usage-ring';
  if (!lines.length) lines.push(planName ? `${planName}: no plan usage reported` : 'Plan usage unavailable');
  if (!empty && plan !== 'commandcode') {
    const value = pct => pct === null ? 'unavailable' : `${pct}%`;
    lines.unshift(`${planName}: Outer 5h ${value(levels.outer)}, Inner weekly ${value(levels.inner)}`);
  }
  if (estimated) lines.push('Likely fallback; not yet confirmed by Hermes.');
  ring.title = lines.join('\n');
  const accessibleUsage = lines[0];
  ring.setAttribute('aria-label', estimated ? `Likely fallback: ${accessibleUsage}` : accessibleUsage);
  tips.sort((a, b) => b.pct - a.pct);
  warn.hidden = !tips.length;
  warn.className = `usage-warn${tips[0]?.pct >= 100 ? ' full' : ''}`;
  warn.textContent = tips.map((t) => t.text).join(' ');
}
setInterval(loadGoatLimit, 2 * 60 * 1000);
setInterval(() => { if (!activeRun) loadModels(); }, 5 * 60 * 1000);
setInterval(renderUsage, 60 * 1000);

const expandedGroups = new Set();
function renderModelMenu() {
  const q = $('modelSearch').value.trim().toLowerCase();
  const list = $('modelList'); list.replaceChildren();
  const def = el('div', `opt${!cfg.model?.model ? ' sel' : ''}`);
  def.append(el('span', null, 'Default'), el('small', null, modelOptions?.model ? `${modelName(modelOptions.model)} · ${modelOptions.provider}` : 'server setting'));
  def.onclick = () => chooseModel(null);
  if (!q) list.append(def);
  for (const g of availableModels()) {
    const ms = g.models.filter((m) => !q || m.toLowerCase().includes(q) || modelName(m).toLowerCase().includes(q) || g.name.toLowerCase().includes(q));
    if (!ms.length) continue;
    // The current provider (and the one you picked from) stays open; others fold to one line. Search opens all.
    const open = !!q || expandedGroups.has(g.provider) || g.current || cfg.model?.provider === g.provider;
    const head = el('div', `grp${open ? ' open' : ' folded'}`);
    head.append(el('span', null, `${g.name}${g.current ? ' · current' : ''}`), el('span', 'grp-n', `${ms.length} ${open ? '▾' : '▸'}`));
    head.onclick = () => { if (expandedGroups.has(g.provider)) expandedGroups.delete(g.provider); else expandedGroups.add(g.provider); renderModelMenu(); };
    list.append(head);
    if (!open) continue;
    for (const m of ms) {
      const o = el('div', `opt${cfg.model?.model === m && cfg.model?.provider === g.provider ? ' sel' : ''}`);
      const pm = prettyModel(m);
      o.append(el('span', null, pm.name));
      if (pm.vendor) o.append(el('small', null, pm.vendor));
      o.title = m;
      o.onclick = () => chooseModel({ provider: g.provider, model: m });
      list.append(o);
    }
  }
  if (!list.children.length) list.append(el('div', 'note', modelOptions ? 'No matching models.' : 'Could not load models from Hermes.'));
}

function chooseModel(m) {
  const previous = usageSelection();
  cfg.model = m; H.setCfg(backend === 'claude' ? { claudeModel: m } : { model: m });
  if (usageSelection() !== previous) { usageSelectionRevision++; usageRoute = null; }
  $('modelLabel').textContent = modelLabel(); renderUsage(); renderModeControls();
  if (!$('modelMenu').hidden) renderModelMenu(); // stays open so Reasoning and Speed can be set next
}

$('usageRing').onclick = (e) => { e.stopPropagation(); if ($('modelMenu').hidden) $('modelBtn').click(); };
$('modelBtn').onclick = async (e) => {
  e.stopPropagation();
  const menu = $('modelMenu');
  if (!menu.hidden) { menu.hidden = true; return; }
  $('modelSearch').value = ''; renderModelMenu();
  menu.hidden = false; $('modelSearch').focus();
  // Always refresh from Hermes when the menu opens: a list fetched while its catalogs were warming up can be short.
  const before = JSON.stringify(modelOptions);
  await loadModels();
  if (!menu.hidden && JSON.stringify(modelOptions) !== before) renderModelMenu();
};
$('modelSearch').oninput = renderModelMenu;
$('modelMenu').onclick = (e) => e.stopPropagation();
document.addEventListener('click', () => { $('modelMenu').hidden = true; });
$('modelMenu').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); $('modelMenu').hidden = true; $('input').focus(); } });

// ---------- sending and streaming ----------
const input = $('input');
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_IMAGES = 4;
// Keep the encoded images well below the gateway's 10 MB JSON request limit.
const IMAGE_BUDGET = 7_000_000;
let draftImages = [];
let imageRead = null;
const localImage = (url) => typeof url === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(url);
function messageImages(content) {
  if (!Array.isArray(content)) return [];
  const urls = [];
  let total = 0;
  for (const p of content) {
    const url = p?.type === 'image_url' ? p.image_url?.url : null;
    if (typeof url !== 'string' || total + url.length > IMAGE_BUDGET || !localImage(url)) continue;
    urls.push(url); total += url.length;
    if (urls.length === MAX_IMAGES) break;
  }
  return urls;
}
function imagePreview(url, label) {
  const img = el('img'); img.alt = label; img.src = url; return img;
}
function imageNotice(text = '') {
  const note = $('imageNotice'); note.textContent = text; note.hidden = !text;
}
function renderImageDraft() {
  const strip = $('imageAttachments');
  strip.replaceChildren(); strip.hidden = !draftImages.length;
  draftImages.forEach((url, i) => {
    const item = el('div', 'image-attachment');
    const remove = el('button', 'remove-image', '×'); remove.type = 'button';
    remove.setAttribute('aria-label', `Remove attached image ${i + 1}`);
    remove.onclick = () => {
      if (sending) return;
      draftImages.splice(i, 1); imageNotice(); renderImageDraft(); input.focus();
    };
    item.append(imagePreview(url, `Attached image ${i + 1}`), remove); strip.append(item);
  });
}
function clearImageDraft() {
  imageRead = null; draftImages = []; imageNotice(); renderImageDraft();
}
function loadMessageDraft(message) {
  clearImageDraft(); draftImages = [...(message._images || [])]; renderImageDraft();
  input.value = message._raw; input.dispatchEvent(new Event('input')); input.focus();
}
input.addEventListener('paste', async (e) => {
  const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
  if (!files.length) return; // Native text paste, including copied URLs, is unchanged.
  e.preventDefault();
  if (backend !== 'hermes') return imageNotice('Image paste is available in Hermes chats, not Local Claude.');
  if (sending || imageRead) return imageNotice('Wait for the current message or image to finish.');
  const bytes = files.reduce((sum, f) => sum + 4 * Math.ceil(f.size / 3) + 32, 0);
  if (files.some(f => !IMAGE_TYPES.has(f.type) || !f.size)) return imageNotice('Paste a PNG, JPEG, WebP, or GIF image.');
  if (draftImages.length + files.length > MAX_IMAGES) return imageNotice('Attach up to four images per message.');
  if (bytes + draftImages.reduce((sum, url) => sum + url.length, 0) > IMAGE_BUDGET) return imageNotice('These images are too large. Try a smaller screenshot.');
  const read = {};
  imageRead = read; imageNotice();
  try {
    const urls = await Promise.all(files.map(f => new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject;
      reader.readAsDataURL(f);
    })));
    if (imageRead !== read) return;
    if (!urls.every(localImage)) throw new Error('Invalid image');
    const previews = urls.map(url => imagePreview(url, ''));
    await Promise.all(previews.map(img => img.decode()));
    if (imageRead !== read) return;
    draftImages.push(...urls); renderImageDraft(); imageNotice();
  } catch { if (imageRead === read) imageNotice('Could not read the pasted image.'); }
  finally { if (imageRead === read) imageRead = null; }
});
input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 240)}px`; });
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('composer').requestSubmit(); }
  if (e.key === 'ArrowUp' && !input.value) {
    const last = [...document.querySelectorAll('#messages .turn.user .msg')].pop();
    if (last) { e.preventDefault(); input.value = last._raw; input.dispatchEvent(new Event('input')); }
  }
});

// ---------- voice to text ----------
// The mic button records, and the app turns the audio into text with a Whisper model that runs on this computer
// (voice.js in the main process; Hermes's own API has no speech-to-text). The words are typed into the message box at
// the cursor. Nothing is sent until you press Send.
const MIC_LIMIT_S = 290;
let voiceRec = null;   // the recording in progress
let voiceBusy = false; // audio is being turned into text
function voiceNotice(text = '') { const n = $('voiceNotice'); n.textContent = text; n.hidden = !text; }
function setMic(state) { // 'idle' | 'recording' | 'working'
  const b = $('micBtn');
  b.classList.toggle('rec', state === 'recording'); b.classList.toggle('busy', state === 'working');
  b.disabled = state === 'working'; b.setAttribute('aria-pressed', String(state === 'recording'));
  b.title = state === 'recording' ? 'Stop, and turn what you said into text (Esc cancels)' : state === 'working' ? 'Turning your voice into text…' : 'Dictate: speak, and your words are typed for you';
}
function micError(err) {
  const n = err?.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'The microphone is blocked. Allow it in Windows Settings › Privacy & security › Microphone.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No microphone was found.';
  if (n === 'NotReadableError') return 'The microphone is being used by another app.';
  return `Could not use the microphone: ${err?.message || n || 'unknown error'}`;
}
async function startVoice() {
  if (voiceRec || voiceBusy) return;
  voiceNotice('');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
  catch (err) { voiceNotice(micError(err)); return; }
  let recorder;
  try { recorder = new MediaRecorder(stream); } catch { stream.getTracks().forEach((t) => t.stop()); voiceNotice('This computer cannot record audio here.'); return; }
  const rec = { recorder, stream, chunks: [], startedAt: Date.now(), cancelled: false, tick: null };
  recorder.ondataavailable = (e) => { if (e.data?.size) rec.chunks.push(e.data); };
  recorder.onstop = () => { void finishVoice(rec); };
  voiceRec = rec; recorder.start(); setMic('recording');
  const show = () => {
    const s = Math.floor((Date.now() - rec.startedAt) / 1000);
    voiceNotice(`Listening… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}. Click the mic to finish, or press Esc to cancel.`);
    if (s >= MIC_LIMIT_S) stopVoice();
  };
  show(); rec.tick = setInterval(show, 500);
}
function stopVoice() { if (voiceRec && voiceRec.recorder.state !== 'inactive') voiceRec.recorder.stop(); }
function cancelVoice() { if (!voiceRec) return; voiceRec.cancelled = true; stopVoice(); }
// Whisper wants 16 kHz mono; the audio context resamples while decoding, and the channels are averaged.
async function toSixteenKMono(blob) {
  const ctx = new AudioContext({ sampleRate: 16000 });
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    const out = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) { const d = audio.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += d[i] / audio.numberOfChannels; }
    return out;
  } finally { void ctx.close(); }
}
function insertDictation(text) {
  const start = input.selectionStart ?? input.value.length; const end = input.selectionEnd ?? start;
  const before = input.value.slice(0, start); const after = input.value.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  input.value = before + lead + text + after;
  const caret = (before + lead + text).length;
  input.setSelectionRange(caret, caret); input.focus();
  input.dispatchEvent(new Event('input'));
}
async function finishVoice(rec) {
  clearInterval(rec.tick); rec.stream.getTracks().forEach((t) => t.stop());
  if (voiceRec === rec) voiceRec = null;
  if (rec.cancelled || !rec.chunks.length) { setMic('idle'); voiceNotice(''); return; }
  voiceBusy = true; setMic('working'); voiceNotice('Turning your voice into text…');
  try {
    const samples = await toSixteenKMono(new Blob(rec.chunks, { type: rec.recorder.mimeType }));
    const r = await H.transcribe(samples.buffer);
    if (r?.error) voiceNotice(r.error);
    else if (r?.text) { insertDictation(r.text); voiceNotice(''); }
    else voiceNotice(r?.reason === 'short' ? 'That was too short. Click the mic, speak, then click it again.' : "I didn't hear any words. Check that the right microphone is selected, then try again.");
  } catch (err) { voiceNotice(`Voice to text failed: ${err.message}`); }
  finally { voiceBusy = false; setMic('idle'); }
}
$('micBtn').onclick = () => { if (voiceRec) stopVoice(); else void startVoice(); };
H.onVoiceProgress?.((p) => {
  if (!voiceBusy) return;
  voiceNotice(p.phase === 'download' ? `Downloading the speech model (first use only)… ${p.percent}%` : 'Turning your voice into text…');
});

$('composer').onsubmit = async (e) => {
  e.preventDefault();
  if (voiceRec) cancelVoice();
  const text = input.value.trim();
  const images = draftImages.slice();
  // Snapshot scope and project instructions before any asynchronous boundary.
  const projectSnapshot = backend === 'hermes'
    ? (current ? (readOnly(currentSource) ? null : projectStore.projectFor(backend, current)) : selectedProject())
    : null;
  const notesSnapshot = projectInstructions(projectSnapshot);
  const mediaScope = cfg.mediaScope;
  const scopeSnapshot = cfg.projectScope || cfg.baseUrl || '';
  const backendSnapshot = backend;
  const contextRevision = projectContextRevision;
  if (activeRun) {
    const r = activeRun;
    if (!runVisible(r) || backend !== 'hermes' || isClaudeRun(r.runId)) return imageNotice('Return to the active Hermes chat to send a follow-up.');
    if (images.length || imageRead) return imageNotice('Follow-ups are text only. Send images after this run.');
    if (!text || r.steering) return;
    r.steering = true; imageNotice();
    try {
      await H.call('steerRun', r.runId, text, r.scope);
      if (!runVisible(r) || backend !== 'hermes' || r.scope !== projectScope()) return;
      if (input.value.trim() === text) { input.value = ''; input.style.height = 'auto'; }
      const node = addMsg('user', text);
      receipt(node, false); r.queue.push({ node, text });
      if (r === activeRun && !r.thinking.hidden) $('messages').append(r.thinking);
      scroll();
    } catch {
      if (runVisible(r)) imageNotice('Follow-up not confirmed. Check the chat before retrying.');
    } finally { r.steering = false; void checkReceipts(r); }
    return;
  }
  if ((!text && !images.length) || imageRead || sending || deletingChats.has(chatKey(backend, current))) return;
  if (images.length && backend !== 'hermes') return imageNotice('Image paste is available in Hermes chats, not Local Claude.');
  const payload = images.length ? [{ role: 'user', content: [
    ...(text ? [{ type: 'text', text }] : []),
    ...images.map(url => ({ type: 'image_url', image_url: { url } })),
  ] }] : text;
  sending = true;
  const thinking = makeStatus();
  try {
    if (current && readOnly(currentSource)) { current = null; currentSource = null; draftAllowAll = false; syncAllowAll(); draftWallpaper = null; $('roNote').hidden = true; $('messages').replaceChildren(); }
    if (!current) {
      const s = await H.call('createSession');
      if (contextRevision !== projectContextRevision || backendSnapshot !== backend || scopeSnapshot !== projectScope()) {
        sending = false; stopStatus(thinking); setBusy(false); return;
      }
      const wallpaper = cfg.bgRandom === true ? draftWallpaper || randomBackground(effectiveBackground()) : null;
      current = s.id;
      if (draftAllowAll) { AllowAll.setOn(localStorage, s.id, true); draftAllowAll = false; }
      openChatWallpaper = wallpaper;
      draftWallpaper = null;
      if (wallpaper) {
        try { localStorage.setItem(CHAT_WALLPAPER_KEY + s.id, wallpaper); } catch { /* keep it visible for this visit */ }
      }
      void applyBackground();
      currentTitle = text.slice(0, 60) || 'Image';
      rememberChat({ id: s.id, title: currentTitle, source: null, runId: null });
    }
    let promptNode = images.length ? null : addMsg('user', text);
    $('messages').append(thinking); scroll();
    if (!images.length) { input.value = ''; input.style.height = 'auto'; }
    const sessionId = current;
    if (projectSnapshot) projectStore.associate('hermes', sessionId, projectSnapshot.id);
    const selectionRevision = usageSelectionRevision;
    const requested = cfg.model || null;
    const instructions = notesSnapshot ? `${RUN_INSTRUCTIONS}\n\n${notesSnapshot}` : RUN_INSTRUCTIONS;
    const run = projectSnapshot
      ? await H.call('startRun', sessionId, payload, requested, runModelOptions(), instructions, scopeSnapshot)
      : await H.call('startRun', sessionId, payload, requested, runModelOptions(), instructions);
    if (images.length) {
      promptNode = addMsg('user', text, undefined, undefined, images);
      $('messages').append(thinking);
      if (input.value.trim() === text) { input.value = ''; input.style.height = 'auto'; }
      clearImageDraft();
    }
    rememberChat({ id: sessionId, runId: run.run_id });
    activeRun = { promptNode, queue: [], callIds: new Set(), mediaScope, scope: scopeSnapshot, runId: run.run_id, sessionId, selectionRevision, startedAt: Date.now() / 1000, bubble: null, text: '', tools: new Map(), thinking, model: requested?.model || modelOptions?.model || '' };
    sending = false;
    setBusy(true);
    await H.stream(run.run_id);
    scroll();
  } catch (err) { sending = false; stopStatus(thinking); $('messages').append(el('div', 'error', err.message)); setBusy(false); activeRun = null; }
};

$('stopBtn').onclick = async () => { if (activeRun) { try { await H.call('stopRun', activeRun.runId); } catch { /* already done */ } } };
function setBusy(b) {
  $('sendBtn').hidden = b && isClaudeRun(activeRun?.runId);
  $('sendBtn').title = b ? 'Send a follow-up to this run (Enter)' : 'Send (Enter)';
  $('stopBtn').hidden = !b;
}
// The event stream dropped but the run may still be going on Hermes: stop drawing it live and follow it
// like a run left over from a restart, then reload the chat when it ends.
function lostRun(r) {
  const title = currentTitle; const source = currentSource; const visible = runVisible(r);
  finishRun();
  rememberChat({ id: r.sessionId, runId: r.runId });
  if (visible && current === r.sessionId) followOrphanRun(r.sessionId, title, source, r.runId);
}
function finishRun() {
  setTimeout(loadModels, 1500); // usage moves after each reply
  const done = activeRun;
  if (done && lastChat()?.id === done.sessionId) rememberChat({ runId: null });
  if (done) { done.endedAt = Date.now() / 1000; lastRun = done; setTimeout(pollSubagents, 300); }
  if (done?.plan) renderPlan(done.plan, done.plan._snapshots, false, done.planModels);
  if (done) for (const { row } of done.tools.values()) {
    if (row.dataset.toolState === 'Running') row.dataset.toolState = 'No result reported';
  }
  closeGroup(activeRun);
  stopStatus(activeRun?.thinking);
  if (activeRun?.bubble) activeRun.bubble.classList.remove('streaming');
  activeRun = null; setBusy(false); loadSessions();
}

H.onRunEvent((runId, ev) => {
  const r = activeRun;
  if (!r || r.runId !== runId) return;
  if (r.promptNode && (ev.event === 'tool.started' ||
      (ev.event === 'message.delta' && ev.delta?.trim?.()) ||
      (ev.event === 'run.completed' && ev.output?.trim?.()))) {
    receipt(r.promptNode, true); r.promptNode = null;
  }
  if (ev.event === 'tool.started' && ev.tool_call_id) r.callIds?.add(ev.tool_call_id);
  if (r.queue?.length && (['tool.started', 'message.interim', 'run.completed'].includes(ev.event) ||
      (ev.event === 'message.delta' && Date.now() - (r.lastCheck || 0) > 2500))) void checkReceipts(r);
  if (ev.event === 'run.completed') {
    r.planModel = typeof ev.runtime?.model === 'string' ? ev.runtime.model.trim() : '';
    if (r.planCalls?.size) r.planModels = rememberPlanModels(r);
  }
  if (ev.event === 'tool.completed' && TODO_TOOLS.has(ev.tool) && !ev.error && ev.tool_call_id) {
    (r.planCalls ||= new Set()).add(ev.tool_call_id);
    r.planModels = rememberPlanModels(r);
    void refreshPlan(r, ev.tool_call_id);
  }
  if (ev.event === 'run.completed' && r.selectionRevision === usageSelectionRevision) {
    usageRoute = typeof ev.runtime?.provider === 'string' ? ev.runtime.provider.trim() || null : null;
    renderUsage();
  }
  if (ev.event === 'subagent.start') { if (ev.child_session_id && ev.goal) subGoals.set(ev.child_session_id, shortDetail(ev.goal)); setTimeout(pollSubagents, 300); }
  if (ev.event === 'subagent.complete') setTimeout(pollSubagents, 300);
  if ((ev.event === 'tool.started' || ev.event === 'tool.completed') && ev.tool === 'delegate_task') setTimeout(pollSubagents, 300);
  if (ev.event === 'client.lost') { lostRun(r); return; }
  if (ev.event === 'approval.request') {
    r.pendingApproval = ev;
    // "Allow all" is on for this chat: answer for the person. If Hermes offers no yes we may give, ask as usual.
    if (allowAllOn(r.sessionId)) {
      void autoApprove(r, ev).then((ok) => { if (!ok && activeRun === r && r.pendingApproval === ev && runVisible(r)) showApproval(r.runId, ev); });
      return;
    }
  } else if (ev.event === 'approval.responded') r.pendingApproval = null;
  if (ev.event === 'message.delta' || ev.event === 'message.interim' || ev.event === 'tool.started' || ev.event === 'subagent.start' || ev.event === 'approval.request') { /* status follows below */ }
  const label = statusFor(ev);
  if (label === null && r.thinking) r.thinking.hidden = true;
  else if (label) setStatus(r.thinking, label);
  if (!runVisible(r)) {
    // Its chat is not on screen: keep only run state; nothing is drawn into the chat being shown.
    if (ev.event === 'approval.request') loadSessions();
    if (['run.completed', 'run.failed', 'run.interrupted', 'run.cancelled', 'client.error', 'client.closed'].includes(ev.event)) finishRun();
    return;
  }
  switch (ev.event) {
    case 'message.delta':
      if (!r.bubble) { closeGroup(r); r.bubble = addMsg('assistant', '', null, r.model); r.bubble.classList.add('streaming'); }
      r.text += ev.delta || ''; renderMarkdown(r.bubble, r.text); break;
    case 'message.interim':
      if (!ev.already_streamed && ev.text) addMsg('assistant', ev.text, null, r.model); break;
    case 'tool.started': {
      if (r.bubble) r.bubble.classList.remove('streaming');
      r.bubble = null; r.text = '';
      if (TODO_TOOLS.has(ev.tool)) break; // drawn as the plan checklist instead
      const g = activityGroup(r);
      r.tools.set(ev.tool_call_id || ev.tool, { g, row: addStep(g, ev.tool, ev.preview) });
      scroll(); break;
    }
    case 'tool.completed': {
      if (TODO_TOOLS.has(ev.tool)) break;
      const key = ev.tool_call_id || ev.tool;
      const t = r.tools.get(key) || [...r.tools.entries()].find(([, v]) => v.row._name === ev.tool)?.[1];
      if (t) { finishStep(t.g, t.row, !!ev.error, ev.preview, ev.duration); r.tools.delete(t === r.tools.get(key) ? key : [...r.tools.keys()].find((k) => r.tools.get(k) === t)); }
      break;
    }
    case 'subagent.start': {
      if (!ev.child_session_id) break;
      const g = activityGroup(r);
      r.subs = r.subs || new Map();
      const card = addSubagent(g, ev);
      r.subs.set(ev.subagent_id || ev.delegation_id || ev.task_index || r.subs.size, card);
      if (ev.child_session_id) r.subs.set(ev.child_session_id, card);
      scroll(); break;
    }
    case 'subagent.complete': {
      const k = ev.subagent_id || ev.delegation_id || ev.task_index;
      const card = r.subs?.get(k) || (r.subs ? [...r.subs.values()].find((c) => c._state.className === 'spin') : null);
      finishSubagent(card, ev); break;
    }
    case 'reasoning.available':
      if (ev.text && ev.text.trim()) {
        const g = activityGroup(r);
        const th = el('details', 'act-result act-thought'); th.append(el('summary', null, 'Its reasoning'), el('div', 'sub-summary', ev.text));
        g._parts.list.append(th);
      }
      break;
    case 'approval.request': showApproval(runId, ev); break;
    case 'run.completed': {
      if (!r.bubble && ev.output) r.bubble = addMsg('assistant', ev.output, null, ev.runtime?.model || r.model);
      else if (r.bubble && ev.output && ev.output !== r.text) renderMarkdown(r.bubble, ev.output);
      const pill = replyModelPill(ev.runtime?.model, ev.usage);
      if (r.bubble && pill) {
        const turn = r.bubble.closest('.turn'); const bar = turn?.querySelector('.msg-bar');
        bar?.querySelector('.model-pill')?.remove();
        if (bar) bar.insertBefore(pill, bar.querySelector('.mini'));
      }
      finishRun(); break;
    }
    case 'run.failed': case 'run.interrupted':
      if (/MODEL_NOT_IN_PLAN/.test(ev.error || '')) lockModel(cfg.model?.provider || modelOptions?.provider, r.model);
      $('messages').append(el('div', 'error', ev.error || 'The run failed.')); finishRun(); break;
    case 'run.cancelled': $('messages').append(el('div', 'note', 'Stopped.')); finishRun(); break;
    case 'client.error': $('messages').append(el('div', 'error', ev.error)); finishRun(); break;
    case 'client.closed': if (activeRun === r) finishRun(); break;
    default: break;
  }
  if (activeRun === r && r.thinking && !r.thinking.hidden && $('messages').lastElementChild !== r.thinking) $('messages').append(r.thinking);
  if (activeRun === r) placePlan(r);
  scroll();
});

// ---------- "Allow all commands in this chat" ----------
// A per-chat switch (kept in this app, not in Hermes). While it is on, every approval request in the chat is
// answered for you with the broadest "yes" that is not permanent: this chat, else once. Turn it off to be asked again.
function allowAllOn(sessionId) { return sessionId ? AllowAll.isOn(localStorage, sessionId) : draftAllowAll; }
function syncAllowAll() {
  const on = allowAllOn(current);
  const b = $('allowAllBtn');
  b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'Every command in this chat is allowed without asking. Click to be asked again.' : 'Allow every command in this chat without asking';
}
async function autoApprove(r, ev) {
  const choice = AllowAll.autoChoice(ev.choices);
  if (!choice) return false;
  try {
    await H.call('approve', r.runId, choice, ev.request_id || ev.prompt_id);
  } catch { return false; }
  if (activeRun?.runId === r.runId && activeRun.pendingApproval === ev) activeRun.pendingApproval = null;
  if (runVisible(r)) {
    const what = ev.command || ev.description || 'a command';
    $('messages').append(el('div', 'note', `Allowed automatically: ${what.length > 160 ? what.slice(0, 157) + '…' : what}`));
    scroll();
  }
  return true;
}
$('allowAllBtn').onclick = async () => {
  const on = !allowAllOn(current);
  if (current) AllowAll.setOn(localStorage, current, on); else draftAllowAll = on;
  syncAllowAll();
  // Turning it on also answers a request that is already waiting in this chat.
  const r = activeRun;
  if (on && r && r.sessionId === current && r.pendingApproval && await autoApprove(r, r.pendingApproval)) {
    document.querySelectorAll('#messages .approval').forEach((box) => box.replaceWith(el('div', 'note', 'Allow all is on for this chat.')));
  }
};
syncAllowAll();

const CHOICE_LABEL = { once: 'Allow once', session: 'Allow for this chat', always: 'Always allow', deny: 'Deny' };
function showApproval(runId, ev) {
  const box = el('div', 'approval');
  box.append(el('strong', null, `${agentName()} wants approval`));
  if (ev.description) box.append(el('div', null, ev.description));
  if (ev.command) box.append(el('code', null, ev.command));
  const row = el('div');
  for (const c of ev.choices || ['once', 'deny']) {
    const b = el('button', c === 'deny' ? 'danger' : (c === 'once' ? 'primary' : ''), CHOICE_LABEL[c] || c);
    b.onclick = async () => {
      row.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      try { await H.call('approve', runId, c, ev.request_id || ev.prompt_id); if (activeRun?.runId === runId && activeRun.pendingApproval === ev) activeRun.pendingApproval = null; row.replaceWith(el('div', 'note', `Answered: ${CHOICE_LABEL[c] || c}`)); }
      catch (e) { box.append(el('div', 'error', e.message)); row.querySelectorAll('button').forEach((x) => { x.disabled = false; }); }
    };
    row.append(b);
  }
  box.append(row); $('messages').append(box);
}

// ---------- routines (Hermes's scheduled jobs; /api/jobs) ----------
// The form builds the schedule from plain choices; Hermes takes cron for days and times, "every Nh" style
// intervals and a local date-time for a one-off run, each in the routine's own timezone.
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
let editingJob = null; // the routine being edited, or null for a new one
let pickedDays = new Set([1]);
function tzLabel(tz) {
  try {
    const n = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'long' }).formatToParts(new Date()).find((x) => x.type === 'timeZoneName')?.value;
    return n ? n.replace(/ (Standard|Daylight) Time$/, ' time') : tz;
  } catch { return tz; }
}
function clockText(h, m) { return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
function ordinal(n) { const v = n % 100; return `${n}${['th', 'st', 'nd', 'rd'][(v - 20) % 10] || ['th', 'st', 'nd', 'rd'][v] || 'th'}`; }
function dayList(days) {
  const names = [...days].sort((a, b) => a - b).map((d) => DAY_LONG[d]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '';
}
// {repeat, h, m, days, dom, every, date, cron} -> what Hermes stores and a plain sentence.
function buildSchedule(v) {
  const t = clockText(v.h, v.m);
  switch (v.repeat) {
    case 'daily': return { schedule: `${v.m} ${v.h} * * *`, text: `Every day at ${t}` };
    case 'weekdays': return { schedule: `${v.m} ${v.h} * * 1-5`, text: `Every weekday at ${t}` };
    case 'weekends': return { schedule: `${v.m} ${v.h} * * 0,6`, text: `Every Saturday and Sunday at ${t}` };
    case 'days':
      if (!v.days.size) return { error: 'Pick at least one day.' };
      return { schedule: `${v.m} ${v.h} * * ${[...v.days].sort((a, b) => a - b).join(',')}`, text: `Every ${dayList(v.days)} at ${t}` };
    case 'monthly': return { schedule: `${v.m} ${v.h} ${v.dom} * *`, text: `On the ${ordinal(v.dom)} of every month at ${t}` };
    case 'hours': return { schedule: v.every === 1 ? '0 * * * *' : `0 */${v.every} * * *`, text: v.every === 1 ? 'Every hour, on the hour' : `Every ${v.every} hours, on the hour` };
    case 'once': {
      if (!v.date) return { error: 'Pick a date.' };
      const when = new Date(`${v.date}T${String(v.h).padStart(2, '0')}:${String(v.m).padStart(2, '0')}:00`);
      return { schedule: `${v.date}T${String(v.h).padStart(2, '0')}:${String(v.m).padStart(2, '0')}:00`,
        text: `Once, on ${when.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} at ${t}`, when };
    }
    default: {
      const c = String(v.cron || '').trim();
      if (!c) return { error: 'Enter a cron schedule, e.g. 0 9 * * 1-5.' };
      const known = describeCron(c);
      return { schedule: c, text: known || `Custom schedule: ${c}` };
    }
  }
}
// The schedules this form makes, read back into words (and into the form's choices for editing).
function parseCron(expr) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, hr, dom, mon, dow] = f;
  if (mon !== '*') return null;
  if (mi === '0' && dom === '*' && dow === '*' && (hr === '*' || /^\*\/\d+$/.test(hr))) return { repeat: 'hours', every: hr === '*' ? 1 : Number(hr.slice(2)) };
  if (!/^\d+$/.test(mi) || !/^\d+$/.test(hr)) return null;
  const h = Number(hr); const m = Number(mi);
  if (h > 23 || m > 59) return null;
  if (dom === '*' && dow === '*') return { repeat: 'daily', h, m };
  if (dom === '*' && dow === '1-5') return { repeat: 'weekdays', h, m };
  if (dom === '*' && (dow === '0,6' || dow === '6,0')) return { repeat: 'weekends', h, m };
  if (dom === '*' && /^[0-7](,[0-7])*$/.test(dow)) return { repeat: 'days', h, m, days: new Set(dow.split(',').map((d) => Number(d) % 7)) };
  if (/^\d+$/.test(dom) && Number(dom) >= 1 && Number(dom) <= 31 && dow === '*') return { repeat: 'monthly', h, m, dom: Number(dom) };
  return null;
}
function describeCron(expr) {
  const p = parseCron(expr);
  if (!p) return '';
  return buildSchedule({ h: 0, m: 0, days: new Set(), dom: 1, every: 1, ...p }).text;
}
function describeJob(j) {
  const sc = j.schedule && typeof j.schedule === 'object' ? j.schedule : {};
  let text = '';
  if (sc.kind === 'cron' || (!sc.kind && typeof j.schedule === 'string')) text = describeCron(sc.expr || j.schedule);
  else if (sc.kind === 'interval' && sc.minutes) {
    const mins = Number(sc.minutes);
    text = mins % 60 === 0 ? `Every ${mins === 60 ? 'hour' : `${mins / 60} hours`}` : `Every ${mins} minutes`;
  } else if (sc.kind === 'once' && sc.run_at) {
    text = `Once, on ${new Date(sc.run_at).toLocaleString([], { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
  }
  if (!text) text = j.schedule_display || sc.display || sc.expr || (typeof j.schedule === 'string' ? j.schedule : '');
  const tz = j.timezone || '';
  if (sc.kind !== 'once' && sc.kind !== 'interval') text += tz ? (tz === LOCAL_TZ ? '' : ` (${tzLabel(tz)})`) : ' (server time, UTC)';
  return text;
}
function formValues() {
  const [h, m] = ($('jobTime').value || '08:00').split(':').map(Number);
  return { repeat: $('jobRepeat').value, h, m, days: pickedDays, dom: Number($('jobDom').value || 1), every: Number($('jobEvery').value || 1),
    date: $('jobDate').value, cron: $('jobCron').value };
}
function renderJobForm() {
  const r = $('jobRepeat').value;
  const show = (id, on) => { $(id).hidden = !on; };
  show('jobDateF', r === 'once'); show('jobDomF', r === 'monthly'); show('jobEveryF', r === 'hours');
  show('jobTimeF', !['hours', 'custom'].includes(r)); show('jobCronF', r === 'custom'); show('jobDays', r === 'days');
  $('jobDays').querySelectorAll('button').forEach((b) => { const on = pickedDays.has(Number(b.dataset.day)); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  const b = buildSchedule(formValues());
  const sum = $('jobSummary');
  sum.classList.toggle('bad', !!b.error);
  if (b.error) { sum.textContent = b.error; return b; }
  const past = b.when && b.when < new Date();
  sum.textContent = `${b.text}${r === 'hours' ? '' : `, ${tzLabel(LOCAL_TZ)}`}.${past ? ' That time has already passed.' : ''}`;
  sum.classList.toggle('bad', !!past);
  return b;
}
function resetJobForm() {
  editingJob = null; $('jobForm').reset(); pickedDays = new Set([1]);
  $('jobTime').value = '08:00'; $('jobDom').value = '1'; $('jobDate').value = new Date().toLocaleDateString('en-CA');
  $('jobFormTitle').textContent = 'New routine'; $('jobSubmit').textContent = 'Add routine'; $('jobCancel').hidden = true;
  renderJobForm();
}
function editJob(j) {
  editingJob = j;
  $('jobName').value = j.name || ''; $('jobPrompt').value = j.prompt || '';
  const deliver = j.deliver || 'local';
  if (![...$('jobDeliver').options].some((o) => o.value === deliver)) $('jobDeliver').append(new Option(deliver, deliver));
  $('jobDeliver').value = deliver;
  const sc = j.schedule && typeof j.schedule === 'object' ? j.schedule : { expr: j.schedule };
  const p = sc.kind === 'once' ? null : parseCron(sc.expr);
  const pad = (n) => String(n).padStart(2, '0');
  if (sc.kind === 'once' && sc.run_at) {
    const d = new Date(sc.run_at);
    $('jobRepeat').value = 'once'; $('jobDate').value = d.toLocaleDateString('en-CA'); $('jobTime').value = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } else if (p) {
    $('jobRepeat').value = p.repeat;
    if (p.h != null) $('jobTime').value = `${pad(p.h)}:${pad(p.m)}`;
    if (p.days) pickedDays = p.days;
    if (p.dom) $('jobDom').value = String(Math.min(p.dom, 28));
    if (p.every) $('jobEvery').value = String(p.every);
  } else {
    $('jobRepeat').value = 'custom';
    $('jobCron').value = sc.kind === 'interval' && sc.minutes ? `every ${sc.minutes}m` : (sc.expr || j.schedule_display || '');
  }
  $('jobFormTitle').textContent = `Edit “${j.name || 'routine'}”`; $('jobSubmit').textContent = 'Save changes'; $('jobCancel').hidden = false;
  renderJobForm();
  $('jobForm').scrollIntoView({ block: 'start', behavior: 'smooth' }); $('jobName').focus();
}
(function initJobForm() {
  for (let d = 1; d <= 28; d++) $('jobDom').append(new Option(ordinal(d), String(d)));
  [1, 2, 3, 4, 5, 6, 0].forEach((d) => {
    const b = el('button', 'day', DAY_SHORT[d]); b.type = 'button'; b.dataset.day = String(d); b.title = DAY_LONG[d];
    b.onclick = () => { if (pickedDays.has(d)) pickedDays.delete(d); else pickedDays.add(d); renderJobForm(); };
    $('jobDays').append(b);
  });
  for (const id of ['jobRepeat', 'jobTime', 'jobDom', 'jobEvery', 'jobDate', 'jobCron']) $(id).addEventListener('input', renderJobForm);
  $('jobRepeat').addEventListener('change', renderJobForm);
  $('jobCancel').onclick = resetJobForm;
  resetJobForm();
})();

async function loadJobs() {
  const list = $('jobList');
  try {
    const res = await H.call('listJobs');
    const jobs = res.jobs || res.data || (Array.isArray(res) ? res : []);
    list.replaceChildren();
    if (!jobs.length) list.append(el('p', 'hint', 'No routines yet.'));
    for (const j of jobs) {
      const d = el('div', 'job');
      const paused = j.paused || j.state === 'paused' || j.enabled === false;
      const title = el('strong', null, j.name || j.id);
      title.append(el('span', `badge${paused ? '' : ' on'}`, paused ? 'paused' : 'active'));
      d.append(title);
      const bits = [describeJob(j)];
      if (j.next_run_at && !paused) bits.push(`next ${new Date(typeof j.next_run_at === 'number' ? j.next_run_at * 1000 : j.next_run_at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
      bits.push(j.deliver === 'telegram' ? 'results to Telegram' : j.deliver && j.deliver !== 'local' ? `results to ${j.deliver}` : 'results kept in Hermes');
      if (j.last_status) bits.push(`last run ${j.last_status}`);
      d.append(el('div', 'meta', bits.join(' · ')));
      d.append(el('div', null, j.prompt || ''));
      const acts = el('div', 'acts');
      const btn = (label, fn, cls) => { const b = el('button', cls || 'ghost', label); b.onclick = async () => { try { await fn(); loadJobs(); } catch (e) { alert(e.message); } }; acts.append(b); };
      btn('Run now', () => H.call('jobAction', j.id, 'run'));
      const ed = el('button', 'ghost', 'Edit'); ed.onclick = () => editJob(j); acts.append(ed);
      btn(paused ? 'Resume' : 'Pause', () => H.call('jobAction', j.id, paused ? 'resume' : 'pause'));
      btn('Delete', () => (confirm(`Delete the routine “${j.name || j.id}”?`) ? H.call('deleteJob', j.id) : null), 'ghost danger');
      d.append(acts); list.append(d);
    }
  } catch (e) { list.replaceChildren(el('p', 'error', e.message)); }
}
$('refreshJobs').onclick = loadJobs;
$('jobForm').onsubmit = async (e) => {
  e.preventDefault();
  const b = renderJobForm();
  if (b.error) return;
  const fields = { name: $('jobName').value.trim(), prompt: $('jobPrompt').value.trim(), schedule: b.schedule, deliver: $('jobDeliver').value };
  // A typed cron or interval keeps its zone when edited; everything picked here is in this computer's time.
  if ($('jobRepeat').value !== 'custom' || !editingJob) fields.timezone = LOCAL_TZ;
  try {
    if (editingJob) await H.call('updateJob', editingJob.id, fields);
    else await H.call('createJob', fields);
    resetJobForm(); loadJobs();
  } catch (err) { alert(err.message); }
};

// ---------- updates (GitHub Releases; the work happens in the main process, updater.js) ----------
let updateInfo = null; let updateBusy = false;
const UPDATE_EVERY_MS = 6 * 3600 * 1000;
function showUpdate(info, kind) {
  updateInfo = info;
  const note = $('updateNote');
  const avail = !!info?.available;
  note.hidden = !avail;
  if (avail) { note.textContent = `Update to ${info.version}`; note.title = `pxd Hermes ${info.version} is available (you have ${info.currentVersion}). Click for details.`; }
  $('updateNotes').hidden = !avail || !info.notes;
  $('updateNotes').textContent = avail ? info.notes : '';
  const can = avail && kind?.canInstall && info.appImage && info.sums;
  $('updateInstallBtn').hidden = !can;
  $('updatePageBtn').hidden = !avail || !!can;
  if (!info) return;
  if (avail) {
    const why = can ? '' : kind?.canInstall === false ? ` ${kind.why}` : !info.appImage ? ' This release has no Linux AppImage.' : !info.sums ? ' This release has no checksums, so it cannot be installed from here.' : '';
    $('updateStatus').textContent = `Version ${info.version} is available. You have ${info.currentVersion}.${why}`;
  } else $('updateStatus').textContent = info.reason || `You have the latest version (${info.currentVersion}).`;
}
async function checkUpdates(manual) {
  if (updateBusy) return;
  if (manual) $('updateStatus').textContent = 'Checking…';
  try { const r = await H.updateCheck(); showUpdate(r, r); }
  catch (e) { if (manual) $('updateStatus').textContent = `Could not check: ${e.message}`; }
}
async function initUpdates() {
  if (!H.updateStatus) return;
  const st = await H.updateStatus();
  $('appVersion').textContent = st.currentVersion;
  $('connVersion').textContent = st.currentVersion ? `v${st.currentVersion}` : '';
  $('autoUpdate').checked = st.autoCheck;
  $('updateStatus').textContent = st.canInstall ? 'Not checked yet.' : `Not checked yet. ${st.why}`;
  if (st.autoCheck) { setTimeout(() => checkUpdates(false), 8000); }
  setInterval(() => { if ($('autoUpdate').checked) checkUpdates(false); }, UPDATE_EVERY_MS);
}
$('autoUpdate').onchange = () => H.setCfg({ autoUpdateCheck: $('autoUpdate').checked });
$('updateCheckBtn').onclick = () => checkUpdates(true);
$('updateNote').onclick = () => { showTab('settings'); $('updateCard').scrollIntoView({ block: 'center' }); };
$('updatePageBtn').onclick = () => H.updateOpen();
$('updateInstallBtn').onclick = async () => {
  if (updateBusy || !updateInfo?.available) return;
  if (activeRun && !confirm('Hermes is still working on a reply. Restarting will stop following it here (it keeps running on the server). Update now?')) return;
  updateBusy = true;
  $('updateInstallBtn').disabled = true; $('updateCheckBtn').disabled = true; $('updateBar').hidden = false;
  try {
    await H.updateInstall();
    $('updateStatus').textContent = `Installed ${updateInfo.version}. Restarting…`;
    await H.updateRestart();
  } catch (e) {
    $('updateStatus').textContent = `Update failed: ${e.message} Your current version is unchanged.`;
    $('updateBar').hidden = true;
  } finally { updateBusy = false; $('updateInstallBtn').disabled = false; $('updateCheckBtn').disabled = false; }
};
H.onUpdateProgress?.((p) => {
  if (p.step === 'download') {
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    $('updateFill').style.width = `${pct}%`;
    $('updateStatus').textContent = `Downloading ${updateInfo?.version || 'the update'}… ${p.total ? `${pct}%` : ''}`;
  } else if (p.step === 'install') { $('updateFill').style.width = '100%'; $('updateStatus').textContent = 'Checking and installing…'; }
});
initUpdates();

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
  if (!models.error) { modelOptions = models; renderModeControls(); }
  body.replaceChildren();
  const now = el('div', 'card');
  now.append(el('div', 'label', 'Server default model'), el('b', null, models.error ? models.error : `${modelName(models.model)} · ${models.provider}`));
  now.append(el('div', 'label', `This app sends: ${cfg.model?.model ? `${modelName(cfg.model.model)} · ${cfg.model.provider}` : 'the server default'}`));
  body.append(now);
  for (const g of availableModels()) {
    body.append(refSection(`Models · ${g.name}${g.current ? ' (current)' : ''}`, g.models.map((m) => ({
      name: modelName(m), desc: m, onclick: () => { chooseModel({ provider: g.provider, model: m }); loadReference(); },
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


// ---------- connections (Hermes settings backend over SSH) ----------
let connBusy = false;
function connBadge(status, error) {
  const b = $('connStatus');
  b.textContent = status === 'on' ? 'Connected over SSH' : status === 'starting' ? 'Connecting…' : (error ? 'Not connected' : 'Not connected');
  b.className = `badge${status === 'on' ? ' on' : ''}`;
  $('connBtn').textContent = status === 'on' ? 'Disconnect' : 'Connect';
}

async function loadConnections() {
  const st = await H.connState();
  connBadge(st.status, st.error);
  if (!cfg.sshHost) { $('connBody').replaceChildren(el('p', 'hint', 'Add the SSH host and user in Settings → Connection first.')); return; }
  // Hosted apps only need SSH, so tiles show at once; MCP and messaging join when the backend is up.
  renderConnections();
  if (st.status === 'off' && !connBusy && !connNote) startBackend();
}

async function startBackend() {
  if (connBusy) return; connBusy = true;
  try { connBadge('starting'); await H.connStart(); connBadge('on'); }
  catch (e) { connBadge('off', e.message); connNote = e.message; }
  finally { connBusy = false; }
  renderConnections();
}

$('connBtn').onclick = async () => {
  if (connBusy) return;
  const st = await H.connState();
  if (st.status === 'on') { await H.connStop(); connBadge('off'); connNote = ''; return renderConnections(); }
  connNote = ''; await startBackend();
};

function sectionHead(title, ...buttons) {
  const h = el('h3', 'sec-head', title);
  for (const b of buttons) h.append(b);
  return h;
}
function btn(label, cls, fn) {
  const b = el('button', cls || 'ghost', label);
  b.onclick = async () => {
    b.disabled = true;
    try { await fn(b); } catch (e) { alert(e.message); } finally { b.disabled = false; }
  };
  return b;
}

// ---- tiles ----
let connNote = '';
let connFilter = 'all';
let connQuery = '';
const APP_TITLES = { gmail: 'Gmail', googlecalendar: 'Google Calendar', googledocs: 'Google Docs', googledrive: 'Google Drive', googlesheets: 'Google Sheets', googletasks: 'Google Tasks', googleslides: 'Google Slides', cloudflare_mcp: 'Cloudflare', discordbot: 'Discord bot', posthog_mcp: 'PostHog', stripe_mcp: 'Stripe' };
function prettyName(id) {
  if (APP_TITLES[id]) return APP_TITLES[id];
  return id.replace(/_mcp$/, '').split('_').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}
const TILE_COLORS = ['#d97757', '#6a9fd8', '#7cc49a', '#b78ad8', '#e0b341', '#5fb8b8', '#d8758f', '#8e9bd8'];
function tileColor(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return TILE_COLORS[h % TILE_COLORS.length]; }
// Title/id -> simple-icons slug. Unknown names fall back to a coloured letter.
const LOGO_ALIASES = { 'google calendar': 'googlecalendar', 'google docs': 'googledocs', 'google drive': 'googledrive', 'google sheets': 'googlesheets', 'google tasks': 'googletasks', 'google slides': 'googleslides', 'google maps': 'googlemaps', 'google chat': 'googlechat', 'google meet': 'google', 'twitter': 'x', 'x (twitter)': 'x', 'home assistant': 'homeassistant', 'bluebubbles': 'imessage', 'imessage': 'imessage', 'wechat': 'wechat', 'weixin': 'wechat', 'wecom': 'wechat' };
function logoFor(title) {
  if (typeof LOGOS === 'undefined') return null;
  const k = String(title || '').toLowerCase().replace(/ mcp$| bot$/, '').trim();
  return LOGOS[LOGO_ALIASES[k] || k.replace(/[^a-z0-9]/g, '')] || null;
}
function tileIcon(title) {
  const ic = el('span', 'tile-ic');
  const lg = logoFor(title);
  if (lg) {
    ic.classList.add('logo');
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 24 24');
    const path = document.createElementNS(NS, 'path'); path.setAttribute('d', lg.p); path.setAttribute('fill', lg.c);
    svg.append(path); ic.append(svg);
  } else { ic.textContent = tileLetter(title); ic.style.background = tileColor(title); }
  return ic;
}
const tileLetter = (t) => (t.match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase();

// kind: 'App' | 'MCP' | 'Messaging'; state: 'on' | 'warn' | 'off'
function makeTile(t) {
  const d = el('button', `tile ${t.state}`);
  d.type = 'button';
  const ic = tileIcon(t.title);
  const top = el('div', 'tile-top'); top.append(ic, el('span', `dot ${t.state}`));
  d.append(top, el('b', 'tile-name', t.title), el('span', 'tile-sub', t.sub || ''));
  const f = el('div', 'tile-foot'); f.append(el('span', 'tile-kind', t.kind), el('span', `tile-state ${t.state}`, t.label));
  d.append(f);
  d.onclick = () => openTilePanel(t);
  return d;
}

function closeTilePanel() { const p = document.getElementById('tilePanel'); if (p) p.remove(); }
function openTilePanel(t) {
  closeTilePanel();
  const wrap = el('div', 'tile-panel'); wrap.id = 'tilePanel';
  wrap.onclick = (e) => { if (e.target === wrap) closeTilePanel(); };
  const box = el('div', 'tile-box');
  const head = el('div', 'tile-box-head');
  const ic = tileIcon(t.title);
  const tt = el('div', 'tile-box-title'); tt.append(el('b', null, t.title), el('span', 'tile-sub', `${t.kind} · ${t.label}`));
  const x = el('button', 'ghost', '✕'); x.onclick = closeTilePanel;
  head.append(ic, tt, x);
  box.append(head);
  t.detail(box);
  wrap.append(box); document.body.append(wrap);
}

function hostedDetail(h) {
  return (box) => {
    box.append(el('p', 'hint', `Hosted app connection through Nous Portal. ${h.connected ? 'Hermes can use it now.' : 'Not connected yet.'}`));
    const out = el('div', 'conn-out');
    for (const a of h.accounts) {
      const row = el('div', 'acct');
      row.append(el('span', `dot ${a.status === 'active' ? 'on' : a.status === 'failed' || a.status === 'expired' ? 'warn' : 'off'}`), el('span', 'acct-name', a.name), el('span', 'acct-status', a.status));
      row.append(btn('Remove', 'ghost danger', async () => {
        if (!confirm(`Remove ${prettyName(h.app)} account ${a.name}? This signs Hermes out of it.`)) return;
        await H.hostedDisconnect(h.app, a.name);
        closeTilePanel(); renderConnections();
      }));
      box.append(row);
    }
    const label = h.connected ? 'Add another account' : 'Connect';
    const acts = el('div', 'acts');
    acts.append(btn(label, 'primary', async (b) => {
      b.textContent = 'Waiting for sign-in in your browser…';
      try {
        const r = await H.hostedConnect(h.app, null);
        out.replaceChildren(el('div', 'note ok-text', r));
        setTimeout(() => { closeTilePanel(); renderConnections(); }, 1200);
      } finally { b.textContent = label; }
    }));
    box.append(acts, out);
  };
}

function mcpDetail(s) {
  return (box) => {
    box.append(el('div', 'meta', `${s.transport} · ${s.url || [s.command, ...(s.args || [])].join(' ')}${s.source ? ` · from ${s.source}` : ''}`));
    const out = el('div', 'conn-out');
    const acts = el('div', 'acts');
    acts.append(btn('Test', 'ghost', async (b) => {
      b.textContent = 'Testing…';
      try {
        const r = await H.conn('POST', `/api/mcp/servers/${encodeURIComponent(s.name)}/test`);
        out.replaceChildren(el('div', r.ok ? 'note ok-text' : 'error', r.ok ? `Works · ${(r.tools || []).length} tools: ${(r.tools || []).map((t) => t.name).slice(0, 12).join(', ')}${(r.tools || []).length > 12 ? '…' : ''}` : (r.error || 'Test failed')));
      } finally { b.textContent = 'Test'; }
    }));
    acts.append(btn(s.enabled ? 'Turn off' : 'Turn on', 'ghost', async () => {
      await H.conn('PUT', `/api/mcp/servers/${encodeURIComponent(s.name)}/enabled`, { enabled: !s.enabled });
      closeTilePanel(); renderConnections();
    }));
    acts.append(btn('Remove', 'ghost danger', async () => {
      if (!confirm(`Remove the MCP server "${s.name}" from Hermes?`)) return;
      await H.conn('DELETE', `/api/mcp/servers/${encodeURIComponent(s.name)}`);
      closeTilePanel(); renderConnections();
    }));
    box.append(acts, out);
  };
}

function catalogDetail(c) {
  return (box) => {
    box.append(el('p', 'hint', c.description || ''));
    const need = (c.required_env || c.env || []).map((k) => (typeof k === 'string' ? k : k.key || k.name)).filter(Boolean);
    if (need.length) box.append(el('p', 'hint', `Needs: ${need.join(', ')}. Use “Add MCP server” and fill those in.`));
    else box.append(btn('Install', 'primary', async () => {
      await H.conn('POST', '/api/mcp/catalog/install', { name: c.name, enable: true });
      closeTilePanel(); renderConnections();
    }));
  };
}

function messagingDetail(p) {
  return (box) => {
    const c = platformCard(p);
    const det = c.querySelector('details'); if (det) det.open = true;
    box.append(c);
  };
}

async function renderConnections() {
  const body = $('connBody');
  const gen = (renderConnections.gen = (renderConnections.gen || 0) + 1);
  if (!body.querySelector('.tiles')) body.replaceChildren(el('p', 'hint', 'Loading…'));
  const st = await H.connState();
  const backend = st.status === 'on';
  const [hosted, mcp, catalog, msg] = await Promise.all([
    H.hostedList().catch((e) => ({ error: e.message })),
    backend ? H.conn('GET', '/api/mcp/servers').catch((e) => ({ error: e.message })) : { pending: true },
    backend ? H.conn('GET', '/api/mcp/catalog').catch((e) => ({ error: e.message })) : { pending: true },
    backend ? H.conn('GET', '/api/messaging/platforms').catch((e) => ({ error: e.message })) : { pending: true },
  ]);
  if (gen !== renderConnections.gen) return; // a newer render replaced this one

  const tiles = []; const errors = [];
  if (connNote) errors.push(connNote);
  if (hosted.error) errors.push(`Apps: ${hosted.error}`);
  for (const h of Array.isArray(hosted) ? hosted : []) {
    const active = h.accounts.filter((a) => a.status === 'active').length;
    const bad = h.accounts.some((a) => a.status === 'failed' || a.status === 'expired');
    tiles.push({ title: prettyName(h.app), sub: active ? `${active} account${active > 1 ? 's' : ''}` : (bad ? 'sign-in needs repair' : 'hosted app'), kind: 'App', state: h.connected ? (bad ? 'warn' : 'on') : 'off', label: h.connected ? (bad ? 'Connected · account issue' : 'Connected') : 'Not connected', detail: hostedDetail(h) });
  }
  if (mcp.error) errors.push(`MCP: ${mcp.error}`);
  for (const s of mcp.servers || []) {
    tiles.push({ title: s.name, sub: s.transport, kind: 'MCP', state: s.enabled ? 'on' : 'off', label: s.enabled ? 'On' : 'Off', detail: mcpDetail(s) });
  }
  const installed = new Set((mcp.servers || []).map((s) => s.name));
  for (const c of catalog.entries || []) {
    if (installed.has(c.name)) continue;
    tiles.push({ title: c.title || c.name, sub: (c.description || '').slice(0, 60), kind: 'MCP', state: 'off', label: 'Available', detail: catalogDetail(c) });
  }
  if (msg.error) errors.push(`Messaging: ${msg.error}`);
  for (const p of (msg.platforms || []).filter((x) => x.id !== 'api_server')) {
    const live = p.state === 'connected';
    tiles.push({ title: p.name, sub: p.description ? p.description.slice(0, 60) : 'messaging', kind: 'Messaging', state: live ? 'on' : (p.configured ? 'warn' : 'off'), label: live ? 'Connected' : (p.configured ? (p.state || 'Set up') : 'Not set up'), detail: messagingDetail(p) });
  }
  const order = { on: 0, warn: 1, off: 2 };
  tiles.sort((a, b) => (order[a.state] - order[b.state]) || a.title.localeCompare(b.title));

  body.replaceChildren();
  const bar = el('div', 'tile-bar');
  const search = el('input', 'search'); search.placeholder = 'Search connections…'; search.value = connQuery;
  const chips = el('div', 'chips');
  const grid = el('div', 'tile-groups');
  const match = (t, f) => f === 'all' || (f === 'connected' ? t.state !== 'off' : t.state === 'off');
  const KIND_TITLES = { App: 'Apps', MCP: 'MCP servers', Messaging: 'Messaging' };
  const section = (title, list) => {
    const sec = el('section', 'tile-group');
    sec.append(el('h3', 'tile-group-title', `${title} · ${list.length}`));
    const g = el('div', 'tiles'); for (const t of list) g.append(makeTile(t));
    sec.append(g); return sec;
  };
  const paint = () => {
    grid.replaceChildren();
    const q = connQuery.trim().toLowerCase();
    const shown = tiles.filter((t) => match(t, connFilter) && (!q || `${t.title} ${t.kind} ${t.sub}`.toLowerCase().includes(q)));
    // Connected (incl. needs-repair) first, then everything else by category.
    const live = shown.filter((t) => t.state !== 'off');
    if (live.length) grid.append(section('Connected', live));
    for (const k of ['App', 'MCP', 'Messaging']) {
      const rest = shown.filter((t) => t.state === 'off' && t.kind === k);
      if (rest.length) grid.append(section(live.length || connFilter !== 'connected' ? `${KIND_TITLES[k]} — not connected` : KIND_TITLES[k], rest));
    }
    if (!shown.length) grid.append(el('p', 'hint', 'Nothing matches.'));
    chips.replaceChildren();
    for (const [f, label] of [['all', 'All'], ['connected', 'Connected'], ['available', 'Available']]) {
      const c = el('button', `chip${connFilter === f ? ' active' : ''}`, `${label} ${tiles.filter((t) => match(t, f)).length}`);
      c.onclick = () => { connFilter = f; paint(); };
      chips.append(c);
    }
  };
  search.oninput = () => { connQuery = search.value; paint(); };
  const add = el('button', 'ghost', '＋ Add MCP server');
  add.onclick = () => openTilePanel({ title: 'Add MCP server', kind: 'MCP', label: 'New', detail: (box) => box.append(mcpAddForm()) });
  const gw = el('button', 'ghost', 'Restart gateway');
  gw.onclick = async () => {
    if (!backend) { alert('Connect the backend first.'); return; }
    if (!confirm('Restart the Hermes gateway now? Chats in progress are interrupted, and messaging reconnects in a few seconds.')) return;
    try { await H.conn('POST', '/api/gateway/restart', {}); alert('Restart requested.'); } catch (e) { alert(e.message); }
  };
  const refresh = el('button', 'ghost', '↻'); refresh.title = 'Refresh'; refresh.onclick = () => renderConnections();
  bar.append(search, chips, add, gw, refresh);
  body.append(bar);
  for (const m of errors) body.append(el('div', 'error', m));
  if (!backend) body.append(el('p', 'hint', st.status === 'starting' ? 'Starting the private backend for MCP and messaging…' : 'MCP servers and messaging need the SSH backend. Press Connect.'));
  body.append(grid);
  paint();
}

function mcpAddForm() {
  const f = el('form', 'card');
  f.innerHTML = '';
  const name = el('input'); name.placeholder = 'Name, e.g. github'; name.required = true;
  const kind = el('select'); for (const [v, t] of [['url', 'Remote (URL)'], ['command', 'Local command']]) { const o = el('option', null, t); o.value = v; kind.append(o); }
  const url = el('input'); url.placeholder = 'https://example.com/mcp';
  const cmd = el('input'); cmd.placeholder = 'Command, e.g. npx -y @modelcontextprotocol/server-github'; cmd.hidden = true;
  const env = el('textarea'); env.rows = 2; env.placeholder = 'Environment, one KEY=value per line (optional)';
  const token = el('input'); token.type = 'password'; token.placeholder = 'Bearer token (optional, remote servers)';
  kind.onchange = () => { url.hidden = kind.value !== 'url'; token.hidden = kind.value !== 'url'; cmd.hidden = kind.value === 'url'; };
  const row = el('div', 'row2'); row.append(name, kind);
  const submit = el('button', 'primary', 'Add server'); submit.type = 'submit';
  const out = el('div');
  f.append(row, url, cmd, env, token, submit, out);
  f.onsubmit = async (e) => {
    e.preventDefault();
    const body = { name: name.value.trim(), env: {} };
    for (const line of env.value.split('\n')) { const i = line.indexOf('='); if (i > 0) body.env[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    if (kind.value === 'url') { body.url = url.value.trim(); if (token.value) { body.auth = 'header'; body.bearer_token = token.value; } }
    else { const parts = cmd.value.trim().split(/\s+/); body.command = parts.shift(); body.args = parts; }
    submit.disabled = true;
    try { await H.conn('POST', '/api/mcp/servers', body); renderConnections(); }
    catch (err) { out.replaceChildren(el('div', 'error', err.message)); }
    finally { submit.disabled = false; }
  };
  return f;
}

function platformCard(p) {
  const card = el('div', 'job');
  const title = el('strong', null, p.name);
  const state = p.configured ? (p.state || (p.enabled ? 'enabled' : 'off')) : 'not set up';
  title.append(el('span', `badge${p.state === 'connected' ? ' on' : ''}`, state));
  card.append(title, el('div', 'meta', p.description || ''));
  if (p.error_message) card.append(el('div', 'error', p.error_message));
  const det = el('details', 'plat');
  det.append(el('summary', null, p.configured ? 'Settings' : 'Set up'));
  const form = el('form', 'plat-form');
  const fields = [];
  for (const v of (p.env_vars || []).filter((x) => !x.advanced)) {
    const lab = el('label');
    lab.append(document.createTextNode(`${v.prompt || v.key}${v.required ? ' *' : ''}`));
    const inp = el('input'); inp.type = v.is_password ? 'password' : 'text';
    inp.placeholder = v.is_set ? (v.is_password ? 'Saved (leave blank to keep)' : (v.value || 'Saved')) : (v.description || '');
    if (!v.is_password && v.value) inp.value = v.value;
    lab.append(inp);
    if (v.description && v.is_set) lab.append(el('small', null, v.description));
    fields.push([v, inp]); form.append(lab);
  }
  const en = el('label', 'check'); const enBox = el('input'); enBox.type = 'checkbox'; enBox.checked = !!p.enabled;
  en.append(enBox, document.createTextNode(' Enabled'));
  form.append(en);
  const acts = el('div', 'acts');
  const save = el('button', 'primary', 'Save'); save.type = 'submit';
  acts.append(save, btn('Test', 'ghost', async () => {
    const r = await H.conn('POST', `/api/messaging/platforms/${encodeURIComponent(p.id)}/test`, {});
    out.replaceChildren(el('div', r.ok === false ? 'error' : 'note ok-text', r.message || r.detail || (r.ok === false ? 'Test failed' : 'Test passed')));
  }));
  if (p.docs_url) { const a = el('button', 'ghost', 'Docs'); a.type = 'button'; a.onclick = () => window.open(p.docs_url); acts.append(a); }
  const out = el('div');
  form.append(acts, out);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const env = {};
    for (const [v, inp] of fields) { const val = inp.value.trim(); if (val && !(v.is_set && !v.is_password && val === v.value)) env[v.key] = val; }
    save.disabled = true;
    try {
      await H.conn('PUT', `/api/messaging/platforms/${encodeURIComponent(p.id)}`, { enabled: enBox.checked, env });
      out.replaceChildren(el('div', 'note ok-text', 'Saved. Restart the gateway to apply.'));
    } catch (err) { out.replaceChildren(el('div', 'error', err.message)); }
    finally { save.disabled = false; }
  };
  det.append(form); card.append(det);
  return card;
}

// ---------- settings ----------
async function loadSettings() {
  cfg = await H.getCfg();
  refreshProjectStore();
  if (!cfg.bg) cfg.bg = 'neural';
  for (const k of ['baseUrl', 'apiKey', 'cfClientId', 'cfClientSecret', 'sshHost', 'sshUser', 'sshKey', ...CLAUDE_FIELDS]) $(k).value = cfg[k] || '';
  hermesModel = cfg.model || null;
  $('fontSize').value = cfg.fontSize ?? 15; $('fontSizeVal').textContent = `${$('fontSize').value}px`;
  $('showTimes').checked = !!cfg.showTimes; applyChatPrefs();
  $('bgMotion').checked = cfg.bgMotion !== false;
  $('bgRandom').checked = cfg.bgRandom === true;
  $('bgOpacity').value = cfg.bgOpacity ?? 55; $('bgOpacityVal').textContent = `${$('bgOpacity').value}%`;
  $('glass').value = cfg.glass ?? 82; $('glassVal').textContent = `${$('glass').value}%`;
  await applyBackground(); buildBgGrid();
}
$('cfgForm').onsubmit = async (e) => {
  e.preventDefault();
  const oldProjectScope = projectScope();
  const c = {}; for (const k of ['baseUrl', 'apiKey', 'cfClientId', 'cfClientSecret', 'sshHost', 'sshUser', 'sshKey']) c[k] = $(k).value.trim();
  await H.setCfg(c); Object.assign(cfg, c);
  const ok = await checkConn();
  $('cfgStatus').textContent = ok ? 'Connected.' : `Could not connect: ${$('conn').title}`;
  const fresh = await H.getCfg(); cfg = fresh;
  if (projectScope() !== oldProjectScope) refreshProjectStore(true);
  if (fresh.secretsNotSaved) $('cfgStatus').textContent += ' Your API key and Cloudflare secret are kept only until you close the app: no system keyring (KWallet or GNOME Keyring) is running, and they are never saved unencrypted.';
  if (ok) { loadSessions(); loadModels(); }
};

const CLAUDE_FIELDS = ['claudeHost', 'claudeUser', 'claudeKey', 'claudeDir'];
$('claudeForm').onsubmit = async (e) => {
  e.preventDefault();
  const c = {}; for (const k of CLAUDE_FIELDS) c[k] = $(k).value.trim();
  await H.setCfg(c); Object.assign(cfg, c);
  $('claudeStatus').textContent = 'Testing…';
  try {
    const h = await RAW.claude('health');
    $('claudeStatus').textContent = `Connected: Claude Code ${h.version}${h.plan ? ` (${h.plan} plan)` : ''}.`;
    if (backend === 'claude') { checkConn(); loadSessions(); loadModels(); }
  } catch (err) { $('claudeStatus').textContent = `Could not connect: ${String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`; }
};

(async () => {
  await loadSettings();
  let startOn = 'hermes'; try { startOn = localStorage.getItem(BACKEND_KEY) === 'claude' && cfg.claudeHost ? 'claude' : 'hermes'; } catch { /* storage unavailable */ }
  if (startOn === 'claude') { showTab('claude', true); return; }
  if (cfg.bgRandom === true && !lastChat() && !current && !draftWallpaper) {
    draftWallpaper = randomBackground(effectiveBackground());
    void applyBackground();
  }
  setWelcome();
  if (await checkConn()) { loadSessions(); loadModels(); reopenLastChat(); } else showTab('settings');
})();
