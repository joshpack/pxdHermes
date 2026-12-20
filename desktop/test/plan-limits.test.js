// DOM-level check of the plan limits (ChatGPT Plus + Goat) and reopening the last chat after a restart.
'use strict';
const fs = require('fs'); const path = require('path');
const { JSDOM } = require('jsdom');
const { Connections } = require('../src/connections.js');
const src = path.join(__dirname, '../src');
const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8').replace(/<script src="[^"]*"><\/script>/g, '');
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window;
const inH = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const OPTIONS = { provider: 'commandcode-anthropic', model: 'claude-sonnet-5-5', providers: [
  { slug: 'commandcode-anthropic', name: 'CommandCode', models: ['claude-sonnet-5-5'], usage: null },
  { slug: 'openai-codex', name: 'OpenAI Codex', models: ['gpt-6.2-sol'], usage: { windows: [
    { label: 'Session', used_percent: 20, resets_at: inH(1) }, { label: 'Weekly', used_percent: 85, resets_at: inH(100) }] } }] };
let goat = { state: 'limited', resets_at: inH(2) };
const calls = [];
let runStatus = 'running';
w.localStorage.setItem('pxd.lastChat', JSON.stringify({ id: 'sess_1', title: 'Logos', source: null, runId: 'run_9' }));
w.hermes = {
  updateStatus: async () => ({ currentVersion: '0.0.0', autoCheck: false }),
  getCfg: async () => ({ sshHost: 'fake', baseUrl: 'http://x', apiKey: 'k' }), setCfg: async () => {},
  call: async (name, ...a) => {
    calls.push(name);
    if (name === 'health') return { status: 'ok' };
    if (name === 'models') return OPTIONS;
    if (name === 'listSessions') return { data: [{ id: 'sess_1', title: 'Logos', message_count: 2 }] };
    if (name === 'messages') return { data: [{ role: 'user', content: 'add logos' }, { role: 'assistant', content: calls.filter((c) => c === 'messages').length > 1 ? 'Done. Release it?' : 'Working on it' }] };
    if (name === 'getRun') return { run_id: a[0], status: runStatus };
    return {};
  },
  goatLimit: async () => goat,
  connState: async () => ({ status: 'off' }), connStart: async () => {}, connStop: async () => {},
  hostedList: async () => [], conn: async () => ({}), customBg: async () => null, copy: () => {}, onRunEvent: () => {}, stream: async () => true,
};
w.marked = { parse: (s) => s, setOptions() {}, use() {} }; w.hljs = { highlightElement() {}, highlight: (s) => ({ value: s }), getLanguage: () => null }; w.DOMPurify = { sanitize: (s) => s };
w.confirm = () => true; w.alert = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const check = (l, ok) => results.push(`${ok ? 'PASS' : 'FAIL'} ${l}`);
(async () => {
  const errs = []; w.addEventListener('error', (e) => errs.push(e.message));
  try {
    const logos = path.join(src, 'logos.js');
    if (fs.existsSync(logos)) w.eval(fs.readFileSync(logos, 'utf8').replace('"use strict";', '').replace('const LOGOS', 'var LOGOS').replace(/if \(typeof module[^\n]*/, ''));
    w.eval(fs.readFileSync(path.join(src, 'app.js'), 'utf8'));
  } catch (e) { errs.push(e.message); }
  await sleep(400);
  const d = w.document;
  const rows = [...d.querySelectorAll('#usage .plan-row')];
  check('two plan rows', rows.length === 2);
  check('ChatGPT Plus row first', rows[0]?.querySelector('.plan-name')?.textContent === 'ChatGPT Plus');
  check('ChatGPT Plus shows 5h 20%', /5h\s*20%/.test(rows[0]?.textContent.replace(/\s+/g, ' ') || '') || rows[0]?.textContent.includes('20%'));
  check('ChatGPT Plus shows Week 85%', rows[0]?.textContent.includes('85%'));
  check('Goat row says limit reached', /5-hour limit reached/.test(rows[1]?.textContent || ''));
  check('ring is full when Goat is limited', d.getElementById('usageRing').classList.contains('full'));
  check('ring tooltip names both plans', /ChatGPT Plus/.test(d.getElementById('usageRing').title) && /Goat/.test(d.getElementById('usageRing').title));
  const warn = d.getElementById('usageWarn');
  check('banner explains Goat fallback', !warn.hidden && /Goat has reached its 5-hour limit, so Hermes is using ChatGPT Plus until/.test(warn.textContent));
  check('banner also warns about weekly 85%', /85% of your weekly limit on ChatGPT Plus/.test(warn.textContent));
  goat = { state: 'ok', resets_at: null };
  d.getElementById('modelBtn').click(); await sleep(300);
  check('Goat OK after reset', /OK, not at its limit/.test(d.querySelectorAll('#usage .plan-row')[1]?.textContent || ''));
  check('ring follows ChatGPT weekly (red)', d.getElementById('usageRing').classList.contains('red'));
  // reopen last chat
  check('last chat reopened', d.getElementById('convTitle').textContent === 'Logos' && /Working on it/.test(d.getElementById('messages').textContent));
  check('shows Hermes still working', /Hermes is still working/.test(d.getElementById('messages').textContent));
  runStatus = 'completed';
  await sleep(3600);
  check('reloads chat when the run ends', /Done\. Release it\?/.test(d.getElementById('messages').textContent) && !/still working/.test(d.getElementById('messages').textContent));
  check('forgets the finished run', JSON.parse(w.localStorage.getItem('pxd.lastChat')).runId === null);
  check('parseGoat rejects junk', Connections.parseGoat('nope') === null && Connections.parseGoat('{"state":"weird"}') === null);
  check('parseGoat drops reset time when OK', Connections.parseGoat('{"state":"ok","resets_at":"2026-01-01T00:00:00Z"}').resets_at === null);
  check('no script errors', !errs.length);
  if (errs.length) console.log(errs.join('\n'));
  console.log(results.join('\n'));
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})();
