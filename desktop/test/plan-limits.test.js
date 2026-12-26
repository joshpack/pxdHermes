// DOM-level check of the plan limits (ChatGPT Pro + Goat) and reopening the last chat after a restart.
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
  { slug: 'openai-codex', name: 'OpenAI Codex', authenticated: true, models: ['gpt-6.2-sol'], usage: { windows: [
    { label: 'Session', used_percent: 20, resets_at: inH(1) }, { label: 'Weekly', used_percent: 85, resets_at: inH(100) }] } }] };
let goat = { state: 'limited', resets_at: inH(2) };
const calls = [];
let runStatus = 'running';
let onEvent;
let nextRun = 10;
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
    if (name === 'startRun') return { run_id: `run_${nextRun++}` };
    return {};
  },
  goatLimit: async () => goat,
  connState: async () => ({ status: 'off' }), connStart: async () => {}, connStop: async () => {},
  hostedList: async () => [], conn: async () => ({}), customBg: async () => null, copy: () => {}, onRunEvent: (fn) => { onEvent = fn; }, stream: async () => true,
};
w.marked = { parse: (s) => s, setOptions() {}, use() {} }; w.hljs = { highlightElement() {}, highlight: (s) => ({ value: s }), getLanguage: () => null }; w.DOMPurify = { sanitize: (s) => s };
w.confirm = () => true; w.alert = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const check = (l, ok) => results.push(`${ok ? 'PASS' : 'FAIL'} ${l}`);
(async () => {
  const errs = []; w.addEventListener('error', (e) => errs.push(e.message));
  let refreshGoat, pickModel, groups, lock;
  w.localStorage.setItem('pxdHermes.lockedModels.v1', JSON.stringify({ 'openai-codex': ['gpt-6.3-astra-900k'] }));
  try {
    const logos = path.join(src, 'logos.js');
    if (fs.existsSync(logos)) w.eval(fs.readFileSync(logos, 'utf8').replace('"use strict";', '').replace('const LOGOS', 'var LOGOS').replace(/if \(typeof module[^\n]*/, ''));
    w.eval(fs.readFileSync(path.join(src, 'project-store.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(src, 'allow-all.js'), 'utf8'));
    [refreshGoat, pickModel, groups, lock] = w.eval(`${fs.readFileSync(path.join(src, 'app.js'), 'utf8')}\n;[loadGoatLimit, chooseModel, availableModels, lockModel]`);
  } catch (e) { errs.push(e.message); }
  await sleep(400);
  const d = w.document;
  const pro = OPTIONS.providers[1];
  pro.models.push('gpt-6.3-astra-900k', 'blocked');
  pro.unavailable_models = ['blocked'];
  check('Pro picker respects gateway exclusions but not stale Plus locks', groups()[0].name === 'ChatGPT Pro' && groups()[0].models.join() === 'gpt-6.2-sol,gpt-6.3-astra-900k');
  lock(pro.slug, 'gpt-6.3-astra-900k');
  check('new Pro refusal still hides the model', groups()[0].models.join() === 'gpt-6.2-sol');
  const rows = [...d.querySelectorAll('#usage .plan-row')];
  check('two plan rows', rows.length === 2);
  check('ChatGPT Pro row first', rows[0]?.querySelector('.plan-name')?.textContent === 'ChatGPT Pro');
  check('ChatGPT Pro shows 5h 20%', /5h\s*20%/.test(rows[0]?.textContent.replace(/\s+/g, ' ') || '') || rows[0]?.textContent.includes('20%'));
  check('ChatGPT Pro shows Week 85%', rows[0]?.textContent.includes('85%'));
  check('Goat row says limit reached', /5-hour limit reached/.test(rows[1]?.textContent || ''));
  const ring = d.getElementById('usageRing');
  const arc = side => ring.querySelector(`.${side} .ring-fill`)?.getAttribute('stroke-dasharray');
  const label = 'ChatGPT Pro: Outer 5h 20%, Inner weekly 85%';
  check('estimated rings use the correct windows', ring.getAttribute('aria-label') === `Likely fallback: ${label}` && arc('outer') === '20 100' && arc('inner') === '85 100');
  const windows = pro.usage.windows;
  pro.usage.windows = [windows[1]];
  await refreshGoat();
  check('weekly only clears outer', arc('outer') === '0 100' && !!ring.querySelector('.outer.none') && arc('inner') === '85 100' && ring.title.includes('Outer 5h unavailable'));
  pro.usage.windows = [{ ...windows[0], label: '5-hour', used_percent: 0 }];
  await refreshGoat();
  check('zero is not unavailable', arc('outer') === '0 100' && !!ring.querySelector('.outer.green') && !!ring.querySelector('.inner.none') && arc('inner') === '0 100');
  pro.usage.windows = [windows[1], { ...windows[0], used_percent: 100 }];
  await refreshGoat();
  check('order and thresholds independent', !!ring.querySelector('.outer.full') && !!ring.querySelector('.inner.red') && arc('outer') === '100 100' && arc('inner') === '85 100');
  pro.usage.windows = [{ ...windows[0], used_percent: null }, { ...windows[1], used_percent: '85' }];
  await refreshGoat();
  check('invalid readings clear both arcs', ring.querySelectorAll('g.none').length === 2 && arc('outer') === '0 100' && arc('inner') === '0 100');
  pro.usage.windows = windows;
  await refreshGoat();
  check('ring tooltip shows only the displayed plan', /ChatGPT Pro/.test(ring.title) && !/Goat/.test(ring.title));
  const warn = d.getElementById('usageWarn');
  check('Goat limit does not appear in the banner', !/Goat/.test(warn.textContent));
  OPTIONS.providers[1].usage.windows[1].used_percent = 20;
  await refreshGoat();
  check('Goat limit alone leaves the banner hidden', warn.hidden && warn.textContent === '');
  OPTIONS.providers[1].usage.windows[1].used_percent = 85;
  await refreshGoat();
  check('banner also warns about weekly 85%', /85% of your weekly limit on ChatGPT Pro/.test(warn.textContent));
  OPTIONS.providers[1].authenticated = false;
  await refreshGoat();
  check('limited Goat without ChatGPT announces status, not percent', ring.classList.contains('full') && /5-hour limit reached/.test(ring.getAttribute('aria-label')) && !/%/.test(ring.getAttribute('aria-label')));
  check('Goat limit fills only the outer arc', arc('outer') === '100 100' && arc('inner') === '0 100' && !!ring.querySelector('.inner.none'));
  OPTIONS.providers[1].usage.windows[1].used_percent = 20;
  await refreshGoat();
  check('Goat remains visible in the menu and ring without showing a banner',
    /5-hour limit reached/.test(d.querySelectorAll('#usage .plan-row')[1]?.textContent || '') &&
    ring.classList.contains('full') && warn.hidden);
  OPTIONS.providers[1].usage.windows[1].used_percent = 85;
  OPTIONS.providers[1].authenticated = true;
  goat = { state: 'limited', resets_at: new Date(Date.now() + 120).toISOString() };
  await refreshGoat();
  check('Goat is still limited before reset', ring.title.includes('Likely fallback'));
  await sleep(180);
  check('Goat OK after reset', /OK, not at its limit/.test(d.querySelectorAll('#usage .plan-row')[1]?.textContent || ''));
  check('ring returns to Goat when the fallback estimate expires', ring.classList.contains('none') && ring.title.includes('Goat: OK'));
  // reopen last chat
  check('last chat reopened', d.querySelector('#sessionList .sel')?.textContent.startsWith('Logos') && /Working on it/.test(d.getElementById('messages').textContent));
  check('shows Hermes still working', /Hermes is still working/.test(d.getElementById('messages').textContent));
  runStatus = 'completed';
  await sleep(3600);
  check('reloads chat when the run ends', /Done\. Release it\?/.test(d.getElementById('messages').textContent) && !/still working/.test(d.getElementById('messages').textContent));
  check('forgets the finished run', JSON.parse(w.localStorage.getItem('pxd.lastChat')).runId === null);
  const complete = async (provider, runId) => {
    d.getElementById('input').value = 'test routing';
    d.getElementById('composer').requestSubmit();
    await sleep(20);
    onEvent(runId, { event: 'run.completed', output: 'Done', runtime: { provider } });
  };
  await complete('openai-codex', 'run_10');
  check('served ChatGPT wins even if the Goat log has not updated', ring.getAttribute('aria-label') === label);
  await complete('openrouter', 'run_11');
  check('switching provider clears both previous readings', ring.querySelectorAll('g.none').length === 2 && arc('outer') === '0 100' && arc('inner') === '0 100');
  check('unmetered fallback does not borrow either plan', ring.classList.contains('none') && ring.title.includes('openrouter') && !/Goat|ChatGPT/.test(ring.title));
  await complete(undefined, 'run_12');
  check('missing runtime falls back to the selection, not the prior reply', ring.classList.contains('none') && ring.title.includes('Goat: OK'));
  await complete('commandcode-anthropic', 'run_13');
  check('a reply served by Goat switches the ring back', ring.classList.contains('none') && ring.title.includes('Goat: OK'));
  d.getElementById('input').value = 'test stale routing';
  d.getElementById('composer').requestSubmit();
  await sleep(20);
  pickModel({ provider: 'openai-codex', model: 'gpt-6.2-sol' });
  pickModel(null);
  onEvent('run_14', { event: 'run.completed', output: 'Done', runtime: { provider: 'openai-codex' } });
  check('completion cannot overwrite a selection changed away and back', ring.classList.contains('none') && ring.title.includes('Goat: OK'));
  check('parseGoat rejects junk', Connections.parseGoat('nope') === null && Connections.parseGoat('{"state":"weird"}') === null);
  check('parseGoat drops reset time when OK', Connections.parseGoat('{"state":"ok","resets_at":"2026-01-01T00:00:00Z"}').resets_at === null);
  check('no script errors', !errs.length);
  if (errs.length) console.log(errs.join('\n'));
  console.log(results.join('\n'));
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})();
