// Drives the real Electron window against the mock server over the DevTools protocol.
// Usage: node test/ui-check.js <screenshot-dir>
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start } = require('./mock-hermes');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const outDir = process.argv[2] || os.tmpdir();
  const mock = await start();
  const cfgPath = path.join(os.tmpdir(), `pxdh-test-${process.pid}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify({ baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'testkey' }));
  const electron = require('electron');
  const app = spawn(electron, ['.', '--remote-debugging-port=9339'], {
    cwd: path.join(__dirname, '..'), env: { ...process.env, PXD_HERMES_TEST_CFG: cfgPath }, stdio: 'ignore',
  });
  let ws; let id = 0; const pending = new Map();
  const cdp = (method, params = {}) => new Promise((ok, bad) => {
    const n = ++id; pending.set(n, { ok, bad }); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const js = async (expr) => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
    return r.result.value;
  };
  const shot = async (name) => {
    const r = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(outDir, name), Buffer.from(r.data, 'base64'));
  };
  const waitFor = async (expr, label) => {
    for (let i = 0; i < 50; i++) { if (await js(expr)) return; await sleep(100); }
    throw new Error(`timed out waiting for ${label}`);
  };
  const results = [];
  const check = (label, ok) => { console.error('step', label); results.push(`${ok ? 'PASS' : 'FAIL'} ${label}`); };
  try {
    let target;
    for (let i = 0; i < 60 && !target; i++) {
      try { target = (await (await fetch('http://127.0.0.1:9339/json')).json()).find((t) => t.type === 'page'); } catch { /* starting */ }
      if (!target) await sleep(250);
    }
    if (!target) throw new Error('Electron window never appeared');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    ws.onmessage = (m) => { const d = JSON.parse(m.data); const p = pending.get(d.id); if (p) { pending.delete(d.id); (d.error ? p.bad(new Error(d.error.message)) : p.ok(d.result)); } };
    const errors = [];
    await cdp('Runtime.enable');
    ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.text); });

    await waitFor("document.getElementById('conn').textContent === 'Connected'", 'connection');
    check('shows Connected', true);
    await waitFor("document.querySelectorAll('#sessionList li').length > 0", 'sessions');
    await js("document.querySelector('#sessionList li').click()");
    await waitFor("document.querySelectorAll('#messages .msg').length === 2", 'history');
    check('code block rendered as <pre>', await js("!!document.querySelector('#messages .msg.assistant pre')"));

    await js("document.getElementById('newChat').click()");
    await sleep(300);
    await js("document.getElementById('input').value = 'clean tmp'; document.getElementById('composer').requestSubmit()");
    await waitFor("!!document.querySelector('.approval')", 'approval card');
    check('approval shows command', await js("document.querySelector('.approval code').textContent === 'rm -rf /tmp/x'"));
    check('stop button shown while running', await js("!document.getElementById('stopBtn').hidden"));
    await shot('desktop-approval.png');
    await js("[...document.querySelectorAll('.approval button')].find(b => b.textContent === 'Allow once').click()");
    await waitFor("[...document.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Done (once).'))", 'final answer');
    check('send button back after run', await js("!document.getElementById('sendBtn').hidden"));
    check('tool row completed', await js("[...document.querySelectorAll('.tool summary')].some(s => s.textContent.startsWith('✓ terminal'))"));
    await shot('desktop-chat.png');

    await js("document.querySelector('[data-tab=jobs]').click()");
    await waitFor("document.querySelectorAll('.job').length === 1", 'jobs');
    await js("jobName.value='Nightly'; jobSchedule.value='every 1d'; jobPrompt.value='backup'; jobForm.requestSubmit()");
    await waitFor("document.querySelectorAll('.job').length === 2", 'new job');
    check('job created', true);
    await shot('desktop-jobs.png');
    await js("document.querySelector('[data-tab=skills]').click()");
    await waitFor("document.querySelectorAll('.skill').length === 2", 'skills');
    check('skills listed', true);
    check('no page errors', errors.length === 0);
    if (errors.length) results.push(...errors);
  } catch (e) {
    results.push(`FAIL ${e.message}`);
    try { await shot('desktop-failure.png'); } catch { /* ignore */ }
  } finally {
    console.log(results.join('\n'));
    app.kill(); mock.server.close(); fs.rmSync(cfgPath, { force: true });
    process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
  }
})();
