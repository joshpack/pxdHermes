'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

function makeRenderer() {
  const src = path.join(__dirname, '../src');
  const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8').replace(/<script src="[^"]*"><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });
  const w = dom.window; const calls = []; const errors = [];
  w.addEventListener('error', event => errors.push(event.message));
  const style = w.document.createElement('style'); style.textContent = fs.readFileSync(path.join(src, 'style.css'), 'utf8'); w.document.head.append(style);
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function (value = '') { this.returnValue = value; this.open = false; this.dispatchEvent(new w.Event('close')); };
  w.HTMLElement.prototype.showPopover = function () { this._popoverOpen = true; };
  w.HTMLElement.prototype.hidePopover = function () { this._popoverOpen = false; };
  const nativeMatches = w.Element.prototype.matches;
  w.Element.prototype.matches = function (selector) { return selector === ':popover-open' ? !!this._popoverOpen : nativeMatches.call(this, selector); };
  let scope = 'opaque-account-1';
  const cfg = { baseUrl: 'http://local', model: null };
  Object.defineProperty(cfg, 'projectScope', { get: () => scope });
  let resolveCreate;
  w.hermes = {
    getCfg: async () => cfg, setCfg: async patch => { Object.assign(cfg, patch); if (patch.baseUrl === 'http://changed') scope = 'opaque-account-2'; },
    call: async (...args) => {
      calls.push(args);
      if (args[0] === 'createSession') return new Promise(resolve => { resolveCreate = resolve; });
      if (args[0] === 'startRun') return { run_id: 'run-1' };
      if (args[0] === 'health') return {};
      if (args[0] === 'listSessions') return { data: [{ id: 'old-chat', title: 'Old chat' }, { id: 'other-chat', title: 'Other chat' }] };
      if (args[0] === 'messages') return { data: [{ role: 'user', content: 'old history must remain untouched' }] };
      return {};
    },
    connState: async () => ({ status: 'off' }), connStart: async () => {}, connStop: async () => {}, conn: async () => ({}),
    customBg: async () => null, copy: () => {}, onRunEvent: () => {}, stream: async () => true,
  };
  w.marked = { parse: s => s, setOptions() {}, use() {} };
  w.hljs = { highlightElement() {}, highlight: s => ({ value: s }), getLanguage: () => null };
  w.DOMPurify = { sanitize: s => s }; w.confirm = () => true; w.alert = () => {};
  const addScript = file => { const script = w.document.createElement('script'); script.textContent = fs.readFileSync(path.join(src, file), 'utf8'); w.document.body.append(script); };
  addScript('project-store.js'); addScript('allow-all.js'); addScript('app.js');
  return { dom, w, calls, errors, get scope() { return scope; }, set scope(value) { scope = value; }, get resolveCreate() { return resolveCreate; } };
}
const tick = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));

test('classic renderer scripts share no project-store lexical declarations', async () => {
  const app = makeRenderer();
  await tick(40);
  assert.deepEqual(app.errors, []);
  assert.equal(app.w.ProjectStore, undefined);
  assert.equal(typeof app.w.ProjectStoreAPI.ProjectStore, 'function');
  app.dom.window.close();
});

test('renderer creates a scoped Hermes project and snapshots notes before awaits', async () => {
  const app = makeRenderer(); const { w, calls } = app;
  await tick(40);
  assert.deepEqual(app.errors, []);
  w.document.querySelector('#createProject').click();
  w.document.querySelector('#projectName').value = 'Launch';
  w.document.querySelector('#projectNotes').value = 'Use a short, factual tone.';
  w.document.querySelector('#projectForm').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(w.document.querySelector('#projectList .project-row.active .project-name').textContent, 'Launch');
  w.document.querySelector('#sidebar').classList.add('collapsed');
  assert.equal(w.getComputedStyle(w.document.querySelector('#projectList')).display, 'block');
  w.document.querySelector('#sidebar').classList.remove('collapsed');
  w.document.querySelector('#input').value = 'Draft the update';
  w.document.querySelector('#composer').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick(0);
  w.document.querySelector('#projectList .project-edit').click();
  w.document.querySelector('#projectNotes').value = 'Changed while createSession awaits.';
  w.document.querySelector('#projectForm').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  app.resolveCreate({ id: 'new-chat' });
  await tick(50);
  const run = calls.find(c => c[0] === 'startRun');
  assert.ok(run, 'startRun was invoked');
  assert.match(run[5], /Use a short, factual tone/);
  assert.equal(run[6], 'opaque-account-1');
  w.document.querySelector('[data-tab="claude"]').click();
  await tick(40);
  assert.equal(w.document.body.dataset.backend, 'claude');
  assert.equal(w.getComputedStyle(w.document.querySelector('#projectList')).display, 'none');
  app.dom.window.close();
});

test('project switches start fresh chats, preserve old associations, and filter without dropping rows', async () => {
  const app = makeRenderer(); const { dom, w, errors } = app;
  await tick(40);
  assert.deepEqual(errors, []);
  const sessionRows = [...w.document.querySelectorAll('#sessionList li[data-session-id]')];
  assert.equal(sessionRows.length, 2);
  sessionRows[0].click(); await tick();
  assert.match(w.document.querySelector('#messages').textContent, /old history must remain untouched/);
  w.document.querySelector('#input').value = 'draft belongs to the old chat';
  w.document.querySelector('#createProject').click();
  w.document.querySelector('#projectName').value = 'Launch';
  w.document.querySelector('#projectNotes').value = 'Launch notes';
  w.document.querySelector('#projectForm').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  assert.doesNotMatch(w.document.querySelector('#messages').textContent, /old history must remain untouched/);
  assert.equal(w.document.querySelector('#input').value, '');
  assert.equal(w.document.querySelectorAll('#sessionList li[data-session-id]').length, 2, 'filtered rows stay in the list');
  assert.ok([...w.document.querySelectorAll('#sessionList li[data-session-id]')].every(row => row.hidden));
  const launch = new w.ProjectStoreAPI.ProjectStore(w.localStorage, 'opaque-account-1').list().find(project => project.name === 'Launch');
  w.document.querySelector('[aria-label="All chats"]').click();
  assert.equal(w.document.querySelector('#input').value, '');
  await tick();
  let oldRow = [...w.document.querySelectorAll('#sessionList li[data-session-id]')].find(row => row.dataset.sessionId === 'old-chat');
  oldRow.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  w.document.querySelector('#chatMenu [data-action="project"]').click();
  w.document.querySelector('#chatProjectSelect').value = launch.id;
  w.document.querySelector('#chatProjectDialog').close('save');
  await tick();
  oldRow = [...w.document.querySelectorAll('#sessionList li[data-session-id]')].find(row => row.dataset.sessionId === 'old-chat');
  oldRow.click(); await tick();
  w.document.querySelector('#input').value = 'run from associated project';
  w.document.querySelector('#composer').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick(40);
  const associatedRun = app.calls.find(call => call[0] === 'startRun');
  assert.ok(associatedRun);
  assert.match(associatedRun[5], /Launch notes/, 'an existing chat uses its saved association');
  w.document.querySelector('[aria-label="All chats"]').click();
  assert.doesNotMatch(w.document.querySelector('#messages').textContent, /old history must remain untouched/);
  assert.equal(app.calls.some(call => call[0] === 'stopRun'), false, 'project switches do not cancel an active run');
  w.document.querySelector('#createProject').click();
  w.document.querySelector('#projectName').value = 'Other';
  w.document.querySelector('#projectNotes').value = 'Other notes';
  w.document.querySelector('#projectForm').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(new w.ProjectStoreAPI.ProjectStore(w.localStorage, 'opaque-account-1').projectFor('hermes', 'old-chat').id, launch.id, 'switching project does not retarget the saved chat');
  assert.doesNotMatch(w.document.querySelector('#messages').textContent, /old history must remain untouched/);
  dom.window.close();
});

test('a project switch during createSession prevents a stale startRun or association', async () => {
  const app = makeRenderer(); const { dom, w, calls } = app;
  await tick(40);
  w.document.querySelector('#createProject').click();
  w.document.querySelector('#projectName').value = 'One';
  w.document.querySelector('#projectNotes').value = 'One notes';
  w.document.querySelector('#projectForm').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  w.document.querySelector('#input').value = 'please start';
  w.document.querySelector('#composer').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick(0);
  w.document.querySelector('[aria-label="All chats"]').click();
  app.resolveCreate({ id: 'stale-chat' });
  await tick(40);
  assert.equal(calls.filter(call => call[0] === 'startRun').length, 0);
  assert.equal(new w.ProjectStoreAPI.ProjectStore(w.localStorage, app.scope).projectFor('hermes', 'stale-chat'), null);
  await tick(40);
  dom.window.close();
});

test('a changed cfg projectScope during createSession prevents notes crossing accounts', async () => {
  const app = makeRenderer(); const { dom, w, calls } = app;
  await tick(40);
  w.document.querySelector('#createProject').click();
  w.document.querySelector('#projectName').value = 'Private';
  w.document.querySelector('#projectNotes').value = 'This must not reach the new account.';
  w.document.querySelector('#projectForm').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  w.document.querySelector('#input').value = 'request';
  w.document.querySelector('#composer').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick(0);
  w.document.querySelector('#baseUrl').value = 'http://changed';
  w.document.querySelector('#cfgForm').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await tick(40);
  app.resolveCreate({ id: 'stale-account-chat' });
  await tick(40);
  assert.equal(app.scope, 'opaque-account-2');
  assert.equal(calls.filter(call => call[0] === 'startRun').length, 0);
  assert.equal(new w.ProjectStoreAPI.ProjectStore(w.localStorage, app.scope).projectFor('hermes', 'stale-account-chat'), null);
  await tick(40);
  dom.window.close();
});
