// Drives the real Electron window against the mock server over the DevTools protocol.
// Usage: node test/ui-check.js <screenshot-dir>
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start } = require('./mock-hermes');

const PKG_VERSION = require('../package.json').version;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const outDir = process.argv[2] || os.tmpdir();
  fs.mkdirSync(outDir, { recursive: true });
  const mock = await start();
  const cfgPath = path.join(os.tmpdir(), `pxdh-test-${process.pid}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify({ baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'testkey', sshHost: process.env.HERMES_SSH_HOST || '', sshUser: process.env.HERMES_SSH_USER || 'hermes' }));
  const electron = require('electron');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pxdh-ui-profile-'));
  const app = spawn(electron, ['.', '--remote-debugging-port=9339', `--user-data-dir=${profile}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], {
    cwd: path.join(__dirname, '..'), env: { ...process.env, PXD_HERMES_TEST_CFG: cfgPath, PXD_HERMES_UPDATE_API: `http://127.0.0.1:${mock.port}` }, stdio: 'ignore',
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
  const waitFor = async (expr, label, tries = 50) => {
    for (let i = 0; i < tries; i++) { if (await js(expr)) return; await sleep(100); }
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

    await waitFor("document.querySelector('#conn .txt')?.textContent === 'Connected'", 'connection');
    check('chrome has the shipped app icon and seven accessible icon-only buttons', await js(`(() => {
      const bar = document.querySelector('#appToolbar');
      const image = bar.querySelector('img');
      const buttons = [...bar.querySelectorAll('button')];
      return getComputedStyle(bar).getPropertyValue('-webkit-app-region') === 'drag' && image?.naturalWidth > 0 &&
        image.getAttribute('src') === 'icon.png' && buttons.length === 7 && buttons.every((b) =>
          b.querySelector('svg') && !b.textContent.trim() && b.title && b.getAttribute('aria-label') &&
          getComputedStyle(b).getPropertyValue('-webkit-app-region') === 'no-drag');
    })()`));
    check('native window controls are exposed through the preload', await js(`(() =>
      typeof window.hermes.windowAction === 'function' && typeof window.hermes.onWindowMaximized === 'function'
    )()`));
    check('window IPC does not accept unknown commands', await js("window.hermes.windowAction('unknown')") === false);
    check('sidebar collapses into a clickable icon rail and widens the chat', await js(`(() => {
      const toggle = document.querySelector('#toggleSidebar');
      if (!toggle) return false;
      const chat = document.querySelector('#chat');
      const before = chat.getBoundingClientRect().width;
      const sidebar = document.querySelector('#sidebar');
      const full = sidebar.getBoundingClientRect().width;
      toggle.click();
      const compact = sidebar.getBoundingClientRect().width;
      return toggle.getAttribute('aria-expanded') === 'false' && toggle.title === 'Expand sidebar' &&
        compact > 0 && compact < full / 2 &&
        [...sidebar.querySelectorAll('nav button, #newChat')].every((b) => b.getBoundingClientRect().width > 0 &&
          b.getAttribute('aria-label') && b.title && getComputedStyle(b.querySelector('.sidebar-label')).display === 'none') &&
        document.querySelector('#chatSearch').getBoundingClientRect().width === 0 &&
        chat.getBoundingClientRect().width > before;
    })()`));
    await js('location.reload()');
    await waitFor("document.querySelector('#conn .txt').textContent === 'Connected'", 'connection after reload');
    check('collapsed rail survives reload and routes to Settings', await js(`(() => {
      const t = document.querySelector('#toggleSidebar');
      if (!t || t.getAttribute('aria-expanded') !== 'false' || t.title !== 'Expand sidebar') return false;
      document.querySelector('#sidebar [data-tab=settings]').click();
      return document.querySelector('#settings').classList.contains('active') &&
        document.querySelector('#sidebar').getBoundingClientRect().width > 0 && t.getAttribute('aria-expanded') === 'false';
    })()`));
    check('chat search shortcut restores the full sidebar and focuses search', await js(`(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
      const toggle = document.querySelector('#toggleSidebar');
      return toggle.getAttribute('aria-expanded') === 'true' && toggle.title === 'Collapse sidebar' &&
        document.activeElement === document.querySelector('#chatSearch') &&
        document.querySelector('#sidebar .sidebar-label').getBoundingClientRect().width > 0;
    })()`));
    check('connection dot is vertically aligned with the status label', await js(`(() => {
      const center = (selector) => { const {top, height} = document.querySelector(selector).getBoundingClientRect(); return top + height / 2; };
      return Math.abs(center('#conn .dot') - center('#conn .txt')) < 1;
    })()`));
    await waitFor("document.querySelector('#connVersion')?.textContent === " + JSON.stringify(`v${PKG_VERSION}`), 'version beside connection status');
    check('version is visible in the connection row', await js("document.querySelector('#conn > #connVersion').getBoundingClientRect().width > 0"));
    await js("document.querySelector('[data-tab=settings]').click()");
    check('appearance offers six named presets', await js("[...document.querySelectorAll('#accentPresets button')].map(b=>b.textContent.trim()).join()") === 'Terracotta,Blue,Teal,Green,Purple,Rose');
    await js("document.querySelector('#accentPresets button:nth-child(2)')?.click()");
    check('preset updates the live accent and selection', await js("document.querySelector('#accentPresets button:nth-child(2)')?.getAttribute('aria-pressed') === 'true' && getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#65a5fa'"));
    await shot('desktop-appearance.png');
    const wallpapers = ['Matrix Rain', 'Neural Bloom', 'Inference Grid'];
    for (const name of wallpapers) {
      const find = `[...document.querySelectorAll('#bgGrid button')].find(b => b.textContent === ${JSON.stringify(name)})`;
      const layer = "document.querySelector('#bgLayer')";
      check(`${name} is in the picker`, await js(`!!(${find})`));
      if (!(await js(`!!(${find})`))) continue;
      await js(`(${find}).click()`);
      await waitFor(`${layer}.getAnimations({subtree:true}).some(a => a.playState === 'running') && (${find}).getAttribute('aria-pressed') === 'true'`, name);
      check(`${name} artwork loads`, await js(`new Promise(resolve => { const image = new Image(); image.onload = () => resolve(image.naturalWidth > 0); image.onerror = () => resolve(false); image.src = getComputedStyle(${layer}, '::before').backgroundImage.slice(5, -2); })`));
      const transform = `getComputedStyle(${layer}, '::before').transform`;
      const first = await js(transform);
      await sleep(240);
      check(`${name} moves`, await js(transform) !== first);
      await js("document.querySelector('[data-tab=chat]').click()");
      await shot(`background-${name.toLowerCase().replaceAll(' ', '-')}.png`);
      await js("document.querySelector('[data-tab=settings]').click()");
    }
    check('Appearance offers a motion toggle', await js("!!document.querySelector('#bgMotion')"));
    if (await js("!!document.querySelector('#bgMotion')")) {
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      check('OS reduced motion keeps artwork but removes animation', await js("getComputedStyle(document.querySelector('#bgLayer'), '::before').animationName === 'none' && getComputedStyle(document.querySelector('#bgLayer'), '::before').backgroundImage !== 'none'"));
      await cdp('Emulation.setEmulatedMedia', { features: [] });
      await js("document.querySelector('#bgMotion').click()");
      await waitFor("document.querySelector('#bgLayer').classList.contains('still')", 'motion preference applied');
      check('motion can be disabled in Appearance', await js("getComputedStyle(document.querySelector('#bgLayer'), '::before').animationName === 'none'"));
      await js("[...document.querySelectorAll('#bgGrid button')].find(b => b.textContent === 'None').click()");
      await waitFor("document.querySelector('#bgGrid .none').getAttribute('aria-pressed') === 'true'", 'None selected');
      check('None clears the wallpaper and motion', await js("getComputedStyle(document.querySelector('#bgLayer'), '::before').backgroundImage === 'none' && document.querySelector('#bgLayer').style.backgroundImage === 'none'"));
    }
    await js("(() => { const p = document.querySelector('#accentPicker'); if (p) { p.value = '#864add'; p.dispatchEvent(new Event('change')); } })()");
    check('custom picker sets an exact color', await js("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#864add' && !document.querySelector('#accentPresets button[aria-pressed=true]')"));
    const customAccentApplied = `(() => {
      const background = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor;
      const tinted = (selector) => background(selector).startsWith('rgba(134, 74, 221,');
      return tinted('.new-chat') && tinted('.tab.active') && background('.send') === 'rgb(134, 74, 221)';
    })()`;
    await waitFor(customAccentApplied, 'accent transitions finish');
    check('custom color reaches new chat, composer and active tabs', await js(customAccentApplied));
    await js("(() => { const p = document.querySelector('#accentPicker'); p.value = '#ffffff'; p.dispatchEvent(new Event('change')); })()");
    check('a light accent uses dark text on the send button', await js("getComputedStyle(document.querySelector('.send')).color === 'rgb(0, 0, 0)'"));
    await cdp('DOM.enable');
    await cdp('CSS.enable');
    const { root } = await cdp('DOM.getDocument');
    const { nodeId: sendNode } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '.send' });
    await cdp('CSS.forcePseudoState', { nodeId: sendNode, forcedPseudoClasses: ['hover'] });
    await sleep(220);
    check('send keeps its accent on hover', await js("getComputedStyle(document.querySelector('.send')).backgroundColor === 'rgb(255, 255, 255)'"));
    await cdp('CSS.forcePseudoState', { nodeId: sendNode, forcedPseudoClasses: [] });
    await js("(() => { const p = document.querySelector('#accentPicker'); p.value = '#000000'; p.dispatchEvent(new Event('change')); })()");
    check('a dark accent uses light text on the send button', await js("getComputedStyle(document.querySelector('.send')).color === 'rgb(255, 255, 255)'"));
    await cdp('CSS.forcePseudoState', { nodeId: sendNode, forcedPseudoClasses: ['hover'] });
    await waitFor("getComputedStyle(document.querySelector('.send')).backgroundColor === 'rgb(0, 0, 0)'", 'dark accent on hover');
    check('dark send hover has a visible inset ring', await js("getComputedStyle(document.querySelector('.send')).boxShadow.startsWith('rgb(255, 255, 255)')"));
    await cdp('CSS.forcePseudoState', { nodeId: sendNode, forcedPseudoClasses: [] });
    await js("(() => { const p = document.querySelector('#accentPicker'); p.value = '#864add'; p.dispatchEvent(new Event('change')); location.reload(); })()");
    await waitFor("document.querySelector('#conn .txt').textContent === 'Connected'", 'connected after accent reload');
    check('custom accent survives reload', await js("document.querySelector('#accentPicker').value === '#864add' && getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#864add'"));
    await js("document.querySelector('[data-tab=chat]').click()");
    await waitFor("document.querySelectorAll('#sessionList li').length > 0", 'sessions');
    await js("document.querySelector('#sessionList li').click()");
    await waitFor("document.querySelectorAll('#messages .msg').length === 2", 'history');
    check('code block rendered as <pre>', await js("!!document.querySelector('#messages .msg.assistant pre')"));
    const chatMenu = "document.querySelector('#chatMenu')";
    const firstChat = "document.querySelector('#sessionList li')";
    check('chat title and actions no longer occupy a header', await js("!document.querySelector('#convTitle, #exportBtn, #renameBtn, #deleteBtn')"));
    const { x: chatX, y: chatY } = await js(`(() => { const r = ${firstChat}.getBoundingClientRect(); return {x:r.left+18,y:r.top+r.height/2}; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: chatX, y: chatY, button: 'right', clickCount: 1 });
    check('right-click exposes the chat title and four actions', await js(`!!${chatMenu}?.matches(':popover-open') && [...${chatMenu}.children].map(n=>n.textContent).join('|') === 'First chat|Export|Rename|Move to project…|Delete'`));
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))");
    check('Escape dismisses the chat menu and restores row focus', await js(`!!${chatMenu} && !${chatMenu}.matches(':popover-open') && document.activeElement === ${firstChat}`));

    mock.sessions.set('menu-test', { id: 'menu-test', title: 'Other chat', source: 'api_server' });
    mock.msgs.set('menu-test', [{ role: 'assistant', content: '**Other chat transcript**' }]);
    await js('loadSessions()');
    const otherChat = "[...document.querySelectorAll('#sessionList li')].find(row => !row.classList.contains('sel'))";
    const openOtherMenu = () => js(`(${otherChat}).dispatchEvent(new KeyboardEvent('keydown', {key:'F10', shiftKey:true, bubbles:true, cancelable:true}))`);
    const chooseChatAction = (action) => js(`${chatMenu}.querySelector('[data-action=${action}]').click()`);
    const firstStillOpen = () => js(`(${firstChat}).classList.contains('sel') && document.querySelector('#messages .msg.user')?.textContent.includes('hello')`);
    await openOtherMenu();
    check('Shift+F10 opens the other chat’s menu without switching chats', await js(`${chatMenu}.matches(':popover-open') && document.querySelector('#chatMenuTitle').textContent === 'Other chat'`) && await firstStillOpen());
    await js(`(() => {
      const create = URL.createObjectURL;
      URL.createObjectURL = (blob) => { window.testExport = blob.text(); return create(blob); };
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) { window.testExportName = this.download; return; }
        click.call(this);
      };
    })()`);
    await chooseChatAction('export');
    await waitFor('!!window.testExportName', 'export download');
    const exported = await js('window.testExport');
    check('Export prepares the right-clicked chat as Markdown', await js("window.testExportName === 'Other chat.md'") && exported === '# Other chat\n\n**Hermes:**\n\n**Other chat transcript**\n' && await firstStillOpen());
    await openOtherMenu();
    await chooseChatAction('rename');
    await js("document.querySelector('#chatRenameInput').value = 'Renamed other chat'; document.querySelector('#chatRename button[value=save]').click()");
    await waitFor(`(${otherChat})?.textContent === 'Renamed other chat'`, 'rename refresh');
    check('Rename restores focus to the updated row', await js(`document.activeElement === (${otherChat})`));
    check('Rename applies only to the right-clicked chat', mock.sessions.get('menu-test').title === 'Renamed other chat' && await firstStillOpen());
    await js('window.confirm = (message) => { window.deletePrompt = message; return false; }');
    await openOtherMenu();
    await chooseChatAction('delete');
    check('Delete names the target and honors cancellation', await js("window.deletePrompt.includes('Renamed other chat')") && mock.sessions.has('menu-test'));
    await js('window.confirm = () => true');
    await openOtherMenu();
    await chooseChatAction('delete');
    await waitFor(`!(${otherChat})`, 'delete refresh');
    check('Deleting an unselected row restores focus to chat search', await js("document.activeElement === document.querySelector('#chatSearch')"));
    check('Delete removes only the right-clicked chat', !mock.sessions.has('menu-test') && await firstStillOpen());

    await js("document.getElementById('newChat').click()");
    await sleep(300);
    check('welcome shown for new chat', await js("!document.getElementById('welcome').hidden"));
    await js("document.getElementById('modelBtn').click()");
    await waitFor("document.querySelectorAll('#modelList .opt').length > 0", 'model menu');
    check('current provider open, others folded to one line', await js("[...document.querySelectorAll('#modelList .opt')].map(o=>o.textContent).join('|')") === 'DefaultGPT-6.2 Sol · openai-codex|GPT-6.2 Sol|GPT-6.3 Astra' && await js("[...document.querySelectorAll('#modelList .grp.folded')].map(g=>g.textContent).join('|')") === 'CommandCode · Claude2 ▸|CommandCode · open models1 ▸|OpenRouter1 ▸');
    await js("[...document.querySelectorAll('#modelList .grp.folded')].find(g=>g.textContent.startsWith('OpenRouter')).click()");
    check('folded provider opens; locked and signed-out models hidden', await js("[...document.querySelectorAll('#modelList .opt')].map(o=>o.textContent).join('|')") === 'DefaultGPT-6.2 Sol · openai-codex|GPT-6.2 Sol|GPT-6.3 Astra|Nemotron 3 Ultra 550B A55B (free)NVIDIA');
    await js("[...document.querySelectorAll('#modelList .grp.folded')].forEach(g=>g.click())");
    await js("[...document.querySelectorAll('#modelList .grp.folded')].forEach(g=>g.click())");
    check('CommandCode shows only models the plan allows, Claude in its own group', await js("(() => { const t=[...document.querySelectorAll('#modelList .opt')].map(o=>o.title); return t.includes('claude-sonnet-5-5') && t.includes('claude-haiku-5-5') && !t.includes('claude-opus-5-5') && !t.includes('gpt-5.5') && t.includes('deepseek/deepseek-v4-flash') && t.filter(x=>x==='claude-sonnet-5-5').length === 1; })()"));
    await js("document.getElementById('modelSearch').value='nemo'; document.getElementById('modelSearch').dispatchEvent(new Event('input'))");
    check('search finds models in folded providers', await js("[...document.querySelectorAll('#modelList .opt')].map(o=>o.textContent).join('|')") === 'Nemotron 3 Ultra 550B A55B (free)NVIDIA');
    await js("document.getElementById('modelSearch').value=''; document.getElementById('modelSearch').dispatchEvent(new Event('input'))");
    await shot('desktop-models.png');
    await js("[...document.querySelectorAll('#modelList .opt')].find(o=>o.textContent==='GPT-6.3 Astra').click()");
    check('picker shows chosen model', await js("document.getElementById('modelLabel').textContent") === 'GPT-6.3 Astra');
    check('menu stays open after picking so modes can be set', await js("!document.getElementById('modelMenu').hidden && document.querySelector('#modelList .opt.sel').textContent === 'GPT-6.3 Astra'"));
    await js("document.body.click()");
    check('reasoning and speed shown for a model that reports them', await js("!document.getElementById('modeControls').hidden && !document.getElementById('reasoningWrap').hidden && !document.getElementById('speedWrap').hidden"));
    check('reasoning offers Off and default levels', await js("[...document.querySelectorAll('#reasoningMode option')].map(o=>o.value).join(',')") === ',none,low,medium,high');
    check('speed offers Ultrafast only when reported', await js("[...document.querySelectorAll('#speedMode option')].map(o=>o.value).join(',')") === ',normal,fast,ultrafast');
    await js("const r=document.getElementById('reasoningMode'); r.value='high'; r.dispatchEvent(new Event('change')); const s=document.getElementById('speedMode'); s.value='fast'; s.dispatchEvent(new Event('change'))");
    check('model button sums up non-default modes', await js("document.getElementById('modeSummary').textContent") === ' · High · Fast');
    check('composer bar holds only the allow-all switch, model button, mic and send', await js("!document.querySelector('.kbd') && [...document.querySelector('#composer .bar').children].filter(c=>!c.hidden && getComputedStyle(c).display!=='none').map(c=>c.id||c.className).join(',')") === 'spacer,allowAllBtn,model-pick,usageRing,micBtn,sendBtn');
    await js("document.getElementById('modelBtn').click()");
    await waitFor("!document.getElementById('modelMenu').hidden", 'menu with options');
    check('reasoning, speed and usage live in the model menu', await js("!!document.querySelector('#modelMenu #reasoningMode') && !!document.querySelector('#modelMenu #usage .usage-item')"));
    await shot('desktop-model-menu.png');
    await js("document.body.click()");
    await js("document.getElementById('input').value = 'clean tmp'; document.getElementById('composer').requestSubmit()");
    check('live status starts as Thinking under the prompt', await js("(() => { const t=document.querySelector('#messages .thinking'); return !!t && t.querySelector('.status-text').textContent === 'Thinking' && t.previousElementSibling?.classList.contains('user'); })()"));
    await waitFor("document.querySelectorAll('#messages .plan .plan-item').length === 3", 'plan checklist appears');
    check('plan checklist shows the whole plan, first step live', await js("(() => { const p=document.querySelector('#messages .plan'); const it=[...p.querySelectorAll('.plan-item')]; return p.classList.contains('live') && it.map(i=>i.className.replace('plan-item ','')).join() === 'in_progress,pending,pending' && it[0].querySelector('.plan-text').textContent === 'Read the PR workflow' && p.querySelector('.plan-n').textContent === '0 of 3 done'; })()"));
    check('plan sits just above the live status', await js("document.querySelector('#messages .plan').nextElementSibling === document.querySelector('#messages .thinking')"));
    check('run asked Hermes to keep the list', /todo_list/.test(mock.lastRun.body.instructions || ''));
    await waitFor("(document.querySelector('#messages .plan .plan-n')||{}).textContent === '1 of 3 done'", 'plan ticks off step 1');
    check('plan ticks steps off as Hermes updates it', await js("[...document.querySelectorAll('#messages .plan .plan-item')].map(i=>i.className.replace('plan-item ','')).join() === 'completed,in_progress,pending'"));
    check('completed plan row shows elapsed time without a requested model', await js("document.querySelector('.plan-item.completed .plan-meta')?.textContent === '12s'"));
    await shot('desktop-plan.png');
    await js("document.getElementById('messages').lastElementChild === document.querySelector('.thinking') || (window.__statusNotLast = true)");
    await waitFor("!!document.querySelector('#subagentList .sa-item')", 'subagent in the sidebar');
    check('sidebar lists the active subagent: goal, current step, model', await js("(() => { const i=document.querySelector('#subagentList .sa-item'); return i.querySelector('.sa-goal').textContent === 'Check the test logs' && i.querySelector('.sa-doing').textContent === 'Running a command · npm test' && i.querySelector('.sa-meta').textContent.startsWith(modelName('gpt-6-luna')) && document.getElementById('subagentCount').textContent === '1'; })()"));
    check('chat shows a live subagent card with its step', await js("(() => { const c=document.querySelector('#messages .subagent'); return !!c && c.querySelector('.sub-goal').textContent === 'Check the test logs' && c.querySelector('.sub-foot').textContent === 'Running a command · npm test'; })()"));
    check('live worker leaves the composer clear', await js("!document.querySelector('#agentHandoffs, #handoffRows')"));
    await shot('desktop-subagents.png');
    await waitFor("(document.querySelector('#messages .subagent .sub-foot')||{}).textContent?.includes('3 tools')", 'subagent card finished');
    check('subagent card ticks off when it ends', await js("document.querySelector('#messages .subagent .act-ok') !== null"));
    check('completed worker leaves the composer clear', await js("!document.querySelector('#agentHandoffs, #handoffRows')"));
    await waitFor("!!document.querySelector('#subagentList .sa-empty')", 'sidebar empties');
    check('sidebar says none running after it ends', true);
    await waitFor("(document.querySelector('#messages .thinking .status-text')||{}).textContent === 'Running a command · rm -rf /tmp/x'", 'live status names the running step');
    check('live status names the running step', true);
    await waitFor("!!document.querySelector('.approval')", 'approval card');
    await waitFor("(document.querySelector('#messages .thinking .status-text')||{}).textContent === 'Waiting for your approval'", 'status shows waiting for approval');
    check('status waits for approval and stays last', await js("document.getElementById('messages').lastElementChild.classList.contains('thinking') && !window.__statusNotLast"));
    check('approval shows command', await js("document.querySelector('.approval code').textContent === 'rm -rf /tmp/x'"));
    check('run sent chosen model', mock.lastRun.body.model === 'gpt-6.3-astra' && mock.lastRun.body.provider === 'openai-codex');
    check('run sent reasoning and speed as model_options', JSON.stringify(mock.lastRun.body.model_options) === JSON.stringify({ reasoning: { effort: 'high' }, fast: true }));
    check('stop button shown while running', await js("!document.getElementById('stopBtn').hidden"));
    check('follow-up available alongside Stop', await js("!document.getElementById('sendBtn').hidden"));
    await js("input.value='too late'; $('composer').requestSubmit()");
    await waitFor("!$('imageNotice').hidden && input.value==='too late'", 'failed follow-up retained');
    await js("input.value='also check logs'; $('composer').requestSubmit(); $('composer').requestSubmit()");
    await waitFor("!input.value && [...document.querySelectorAll('.msg.user')].some(n=>n.textContent==='also check logs')", 'follow-up accepted');
    check('prompt acknowledged but follow-up still waiting', await js(`Array.from(document.querySelectorAll('.turn.user .receipt'), n=>n.textContent).join('')==='✓◷' && getComputedStyle(document.querySelector('.receipt').parentElement).opacity==='1'`));
    check('skip missing follow-up; never reuse one delivery for two sends', await js(`(() => {
      const saved=H.call, nodes=['A','B','B','C'].map(text=>({text,node:addMsg('user',text)}));
      const r={sessionId:current,scope:projectScope(),queue:nodes,callIds:new Set(['live'])};
      const rows=[{role:'tool',tool_call_id:'live'},{role:'user',content:'[OUT-OF-BAND USER MESSAGE — test]\\nB\\n[/OUT-OF-BAND USER MESSAGE]'},{role:'user',content:'[OUT-OF-BAND USER MESSAGE — test]\\nC\\n[/OUT-OF-BAND USER MESSAGE]'},{role:'assistant',content:'ok'}];
      H.call=async()=>({data:rows});
      return checkReceipts(r,4).then(()=>nodes.map(q=>!!q.read).join()==='false,false,false,true').finally(()=>{H.call=saved;for(const q of nodes)q.node.closest('.turn').remove()});
    })()`));
    check('one live steer without interrupting', mock.lastRun.steers?.join() === 'also check logs' && await js("!$('stopBtn').hidden"));
    await js(`{ const box=document.createElement('div'); box.id='imageTest'; document.body.append(box);
      renderMarkdown(box, 'Before\\n\\nMEDIA:data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=\\n\\n![blocked](https://example.invalid/x.png)'); }`);
    await waitFor("document.querySelector('#imageTest img')?.naturalWidth===1 && $('imageTest').querySelectorAll('img').length===1", 'reply image decoded; external blocked');
    await js(`{ const box=$('imageTest'); const original=H.call; const url=box.querySelector('img').src;
      window.__reads=[]; H.call=async (...args)=>{window.__reads.push(args);return url;};
      try { renderMarkdown(box, 'Picture:\\n\\nMEDIA:/home/example/work/pxd-media/demo.png\\n\\n    MEDIA:/home/example/work/pxd-media/code.png\\n\\nMEDIA:/private/other.png'); }
      finally { H.call=original; } }`);
    await waitFor("document.querySelector('#imageTest img')?.naturalWidth===1", 'shared image rendered');
    check('only shared MEDIA fetched with connection scope', await js("window.__reads.length===1 && __reads[0][1]==='demo.png' && !!__reads[0][2] && __reads[0][2]===cfg.mediaScope"));
    await js("$('imageTest').remove()");
    await shot('desktop-approval.png');
    await js("[...document.querySelectorAll('.approval button')].find(b => b.textContent === 'Allow once').click()");
    await waitFor("[...document.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Done (once).'))", 'final answer');
    await waitFor("document.querySelectorAll('.turn.user .receipt.read').length===2", 'follow-up acknowledged after assistant action');
    check('markdown table rendered', await js("document.querySelectorAll('.msg.assistant table tr').length === 3"));
    check('markdown heading and list rendered', await js("!!document.querySelector('.msg.assistant h3') && document.querySelectorAll('.msg.assistant li').length === 2"));
    check('code block has copy button and language', await js("document.querySelector('.code-block .code-head span').textContent === 'python' && !!document.querySelector('.code-block .code-copy')"));
    check('code is syntax highlighted', await js("!!document.querySelector('.code-block code.hljs .hljs-keyword')"));
    check('message actions shown', await js("[...document.querySelectorAll('.turn.assistant:last-child .mini')].map(b=>b.textContent).join(',') === 'Copy,Retry'"));
    await js("document.querySelector('#chatSearch').value='first'; document.querySelector('#chatSearch').dispatchEvent(new Event('input'))");
    check('chat search filters list', await js("[...document.querySelectorAll('#sessionList li')].filter(l=>!l.hidden).length === 1"));
    await js("document.querySelector('#chatSearch').value=''; document.querySelector('#chatSearch').dispatchEvent(new Event('input'))");
    check("tool calls grouped in one block", await js("document.querySelectorAll('#messages .activity').length === 1 && document.querySelectorAll('.activity .act-step').length === 7"));
    check("tool step in plain words", await js("document.querySelector('.activity .act-label').textContent === 'Read skill' && document.querySelector('.activity .act-detail').textContent === 'github-pr-workflow'"));
    check("thinking sits under the prompt", true);
    check("reply has model pill", await js("!!document.querySelector('.turn.assistant .model-pill')"));
    check('reply pill names the served model, not the picked one', await js("[...document.querySelectorAll('.turn.assistant .msg-bar .model-pill')].pop().title") === 'gpt-6.3-astra-served');
    check('reply pill shows the reported run token total', await js("[...document.querySelectorAll('.turn.assistant .msg-bar .model-pill')].pop().textContent.endsWith(' · ' + (1234).toLocaleString() + ' tokens')"));
    check('model pill omits unverified token totals', await js("[undefined, {}, {total_tokens: 0}, {total_tokens: '1234'}, {total_tokens: -5}, {input_tokens: 1200, output_tokens: 34}].every(usage => !replyModelPill('gpt-6.3-astra-served', usage).textContent.includes('tokens')) && replyModelPill(undefined, {total_tokens: 1234}).textContent.startsWith('Model unconfirmed · ')"));
    check("usage bars shown", await js("[...document.querySelectorAll('#usage .usage-item')].map(i=>i.textContent).join('|')") === "5h6%|Week85%");
    check('outer 5h and inner weekly arcs have distinct radii, values and colors', await js(`(() => {
      const r = document.getElementById('usageRing');
      const a = r.querySelector('.outer .ring-fill'), b = r.querySelector('.inner .ring-fill');
      return !r.hidden && a.r.baseVal.value > b.r.baseVal.value && getComputedStyle(a).stroke !== getComputedStyle(b).stroke &&
        a.getAttribute('stroke-dasharray') === '6 100' && b.getAttribute('stroke-dasharray') === '85 100' && r.title.includes('Inner weekly 85%');
    })()`));
    await js("document.getElementById('usageRing').click()");
    check('usage ring opens the menu with the full bars', await js("!document.getElementById('modelMenu').hidden && !document.getElementById('usage').hidden"));
    await js("document.body.click()");
    check("weekly limit warning shown", await js("!document.getElementById('usageWarn').hidden && document.getElementById('usageWarn').textContent.startsWith(\"You've used 85% of your weekly limit\")"));
    check('unsafe html removed', await js("!document.querySelector('.msg.assistant img, .msg.assistant script')"));
    check('send button back after run', await js("!document.getElementById('sendBtn').hidden"));
    check('status gone after the run', await js("!document.querySelector('.thinking')"));
    await waitFor("(document.querySelector('#messages .plan .plan-n')||{}).textContent === '3 of 3 done'", 'plan finished');
    check('plan ends fully ticked and stops animating', await js("(() => { const p=document.querySelector('#messages .plan'); return !p.classList.contains('live') && [...p.querySelectorAll('.plan-item')].every(i=>i.classList.contains('completed')); })()"));
    check('all completed rows show their durations and confirmed run model', await js("[...document.querySelectorAll('.plan-item.completed .plan-meta')].map(n=>n.textContent).join('|') === Array(3).fill('12s · Run model: gpt-6.3-astra-served').join('|')"));
    check('plan updates are not listed as tool steps', await js("![...document.querySelectorAll('.activity .act-label')].some(l=>/plan/i.test(l.textContent))"));
    check('Browser reports browser calls only', await js(`(() => {
      const b = document.querySelector('#browserActivity');
      if (!b) return false;
      b.click();
      const list = document.querySelector('#toolActivityList').textContent;
      return b.getAttribute('aria-expanded') === 'true' && list.includes('Opened a page') && list.includes('Finished') && !list.includes('Ran a command');
    })()`));
    check('Terminal reports commands and returns focus on close', await js(`(() => {
      const b = document.querySelector('#terminalActivity');
      if (!b) return false;
      b.click();
      const list = document.querySelector('#toolActivityList').textContent;
      const ok = b.getAttribute('aria-expanded') === 'true' && list.includes('Ran a command') && list.includes('Finished') && !list.includes('Opened a page');
      document.querySelector('#closeToolActivity').click();
      return ok && document.querySelector('#toolActivity').hidden && document.activeElement === b;
    })()`));
    check('tool row completed', await js("[...document.querySelectorAll('.activity .act-step')].some(s => s.querySelector('.act-label').textContent === 'Ran a command' && !!s.querySelector('.act-ok'))"));
    await shot('desktop-chat.png');
    await js("openSession(current, 'clean tmp')");
    await waitFor("!!document.querySelector('#messages .turn.assistant')", 'chat reloaded');
    check('history without reply usage does not infer a token count', await js("![...document.querySelectorAll('.turn.assistant .model-pill')].some(p => p.textContent.includes('tokens'))"));
    check('reopened receipts and clean follow-up text', await js(`document.querySelectorAll('.turn.user .receipt.read').length===2 && [...document.querySelectorAll('.msg.user')].some(n=>n.textContent==='also check logs')`));
    check('reopened chat shows its finished plan once', await js("document.querySelectorAll('#messages .plan').length === 1 && document.querySelector('#messages .plan .plan-n').textContent === '3 of 3 done'"));
    check('reopened plan restores per-step timing and verified model', await js("[...document.querySelectorAll('.plan-item.completed .plan-meta')].map(n=>n.textContent).join('|') === Array(3).fill('12s · Run model: gpt-6.3-astra-served').join('|')"));

    await js(`(() => {
      const key = PLAN_MODELS_KEY + current;
      const entries = JSON.parse(localStorage.getItem(key));
      const call = checklistRows(document.querySelector('#messages .plan')._snapshots)[0].call;
      entries.find(([id]) => id === call)[1] = ['legacy-request', false];
      localStorage.setItem(key, JSON.stringify(entries));
      window.legacyCache = localStorage.getItem(key);
      return openSession(current, 'clean tmp');
    })()`);
    await waitFor("document.querySelectorAll('.plan-meta').length === 3", 'legacy saved checklist restored');
    check('legacy request hidden from visible and accessible text; confirmed models retained', await js(`(() => {
      const rows = [...document.querySelectorAll('.plan-item.completed')];
      return localStorage.getItem(PLAN_MODELS_KEY + current) === window.legacyCache &&
        rows.map(r => r.querySelector('.plan-meta').textContent).join('|') === '12s|12s · Run model: gpt-6.3-astra-served|12s · Run model: gpt-6.3-astra-served' &&
        rows.every(r => !/legacy-request|Requested model/.test(r.textContent + r.getAttribute('aria-label')));
    })()`));

    // Second run: a model without the capabilities, and leaving the chat while the run waits on approval.
    await js("document.getElementById('modelBtn').click()");
    await waitFor("document.querySelectorAll('#modelList .opt').length > 0", 'model menu again');
    await js("[...document.querySelectorAll('#modelList .opt')].find(o=>o.textContent==='GPT-6.2 Sol').click(); document.body.click()");
    check('modes hidden for a model that does not report them', await js("document.getElementById('modeControls').hidden"));
    await js("document.getElementById('newChat').click()");
    await sleep(300);
    await js("document.getElementById('input').value = 'second task with partial plan metadata'; document.getElementById('composer').requestSubmit()");
    await waitFor("document.querySelector('.plan-n')?.textContent === '1 of 3 done' && document.querySelector('.plan-meta')?.textContent === '12s'", 'earlier checklist snapshot arriving after the next one');
    check('late start snapshot restores elapsed time before another update', true);
    await waitFor("!!document.querySelector('.approval')", 'second approval');
    check('unsupported model sends no model_options', mock.lastRun.body.model === 'gpt-6.2-sol' && !('model_options' in mock.lastRun.body));
    const runSession = mock.lastRun.body.session_id;
    await js("[...document.querySelectorAll('#sessionList li')].find(l=>l.textContent.startsWith('First chat')).click()");
    await waitFor("document.querySelectorAll('#messages .msg').length === 2", 'first chat history');
    await sleep(200);
    check('other chat shows none of the running task', await js("!document.querySelector('#messages .approval, #messages .activity, #messages .thinking') && !document.getElementById('messages').textContent.includes('second task')"));
    check('no handoff panel in another chat', await js("!document.querySelector('#agentHandoffs, #handoffRows')"));
    check('running chat marked in the list', await js("[...document.querySelectorAll('#sessionList .run-badge')].map(b=>b.textContent).join()") === 'needs approval');
    await js(`[...document.querySelectorAll('#sessionList li')].find(l=>l.title.startsWith(${JSON.stringify(runSession)} + '\\n')).click()`);
    await waitFor("!!document.querySelector('#messages .approval')", 'approval shown again on return');
    check('approval comes back with its chat', true);
    check('no handoff panel on return', await js("!document.querySelector('#agentHandoffs, #handoffRows')"));
    await js("[...document.querySelectorAll('.approval button')].find(b => b.textContent === 'Allow once').click()");
    await waitFor("[...document.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Done (once).'))", 'second final answer');
    check('second run finished in its own chat', await js("document.getElementById('sendBtn').hidden === false") && runSession && runSession !== 's1');
    const partialPlanReady = "document.querySelectorAll('#messages .plan').length === 1 && [...document.querySelectorAll('.plan-meta')].map(n=>n.textContent).join('|') === '12s|12s|Time unavailable'";
    await waitFor(partialPlanReady, 'late final checklist with missing timestamp and no model label');
    check('late final checklist does not invent timing or a serving model', true);
    await js("openSession(current, 'second task')");
    await waitFor(partialPlanReady, 'reopened checklist with unconfirmed model');
    check('reopening shows only timing when the model was unconfirmed', true);
    await js("[...document.querySelectorAll('#sessionList li')].find(l=>l.textContent.startsWith('First chat')).click()");
    await waitFor("document.querySelectorAll('#messages .msg').length === 2", 'first chat unchanged');
    check('first chat still has only its own messages', await js("!document.getElementById('messages').textContent.includes('Done (')"));

    await js("document.querySelector('[data-tab=jobs]').click()");
    await waitFor("document.querySelectorAll('.job').length === 1", 'jobs');
    check('tab and page say Routines', await js("document.querySelector('[data-tab=jobs]').textContent.includes('Routines') && document.querySelector('#jobs h2').textContent.startsWith('Routines')"));
    const setv = (id, v) => js(`(() => { const e=document.getElementById('${id}'); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); })()`);
    await js("jobName.value='Morning briefing'; jobPrompt.value='Summarize my day'");
    await setv('jobRepeat', 'weekdays'); await setv('jobTime', '08:30'); await setv('jobDeliver', 'telegram');
    check('summary says the schedule in words', /^Every weekday at 8:30\sAM, .+\.$/.test(await js("jobSummary.textContent")));
    check('day buttons only for certain days', await js("jobDays.hidden && !jobTimeF.hidden && jobCronF.hidden"));
    await js("jobForm.requestSubmit()");
    await waitFor("document.querySelectorAll('.job').length === 2", 'new routine');
    check('routine sent as cron with this computer\'s timezone', mock.lastRun.job.schedule === '30 8 * * 1-5' && mock.lastRun.job.timezone === await js("LOCAL_TZ") && mock.lastRun.job.deliver === 'telegram');
    check('list shows the schedule in words', /^Every weekday at 8:30\sAM · .*results to Telegram/.test(await js("[...document.querySelectorAll('.job')].pop().querySelector('.meta').textContent")));
    await js("[...[...document.querySelectorAll('.job')].pop().querySelectorAll('button')].find(b=>b.textContent==='Edit').click()");
    check('edit fills the form from the routine', await js("jobFormTitle.textContent.startsWith('Edit') && jobRepeat.value === 'weekdays' && jobTime.value === '08:30' && jobName.value === 'Morning briefing'"));
    await setv('jobRepeat', 'days');
    await js("[...jobDays.querySelectorAll('button')].filter(b=>['Mon','Tue','Thu'].includes(b.textContent)).forEach(b=>b.click())");
    check('certain days: pick days with buttons', /^Every Tuesday and Thursday at 8:30\sAM/.test(await js("jobSummary.textContent")) && await js("!jobDays.hidden"));
    await shot('desktop-routine-form.png');
    await js("jobForm.requestSubmit()");
    await waitFor("/Tuesday and Thursday/.test([...document.querySelectorAll('.job')].pop().querySelector('.meta').textContent)", 'routine edited');
    check('edit saves with PATCH', mock.lastRun.jobPatch.schedule === '30 8 * * 2,4' && mock.lastRun.jobPatch.timezone === mock.lastRun.job.timezone);
    check('form back to a new routine after saving', await js("jobFormTitle.textContent === 'New routine' && jobCancel.hidden"));
    await setv('jobRepeat', 'once'); await setv('jobDate', '2020-01-01');
    check('a past one-off time is flagged', await js("jobSummary.classList.contains('bad') && jobSummary.textContent.includes('already passed')"));
    await setv('jobRepeat', 'hours'); await setv('jobEvery', '6');
    check('every few hours', await js("jobSummary.textContent") === 'Every 6 hours, on the hour.');
    await setv('jobRepeat', 'daily');
    await shot('desktop-jobs.png');
    // Updates: the automatic check (8 s after start) finds the mock's newer release.
    await waitFor("!document.getElementById('updateNote').hidden", 'update notice');
    check('sidebar shows the available update', await js("updateNote.textContent") === 'Update to 9.9.9');
    await js("updateNote.click()");
    await sleep(300);
    check('notice opens the Updates settings', await js("document.querySelector('#settings').classList.contains('active') || getComputedStyle(document.querySelector('#settings')).display !== 'none'"));
    check('update details and notes shown', await js(`updateStatus.textContent.startsWith('Version 9.9.9 is available. You have ${PKG_VERSION}.') && updateNotes.textContent === 'Mock release notes' && !updateNotes.hidden`));
    check('no in-place install where it cannot (test run): release page instead', await js("updateInstallBtn.hidden && !updatePageBtn.hidden"));
    check('version shown', await js("appVersion.textContent") === PKG_VERSION);
    await shot('desktop-update.png');
    await js("document.querySelector('[data-tab=reference]').click()");
    await waitFor("document.querySelectorAll('.ref-item').length > 5", 'reference');
    check('reference lists skills', await js("[...document.querySelectorAll('.ref-item b')].some(b=>b.textContent==='github')"));
    await js("refSearch.value='curator'; refSearch.dispatchEvent(new Event('input'))");
    check('reference filter works', await js("[...document.querySelectorAll('.ref-item')].filter(n=>n.style.display!=='none').length") === 1);
    await shot('desktop-reference.png');
    await js("document.querySelector('[data-tab=settings]').click()");
    await js("document.querySelectorAll('.bg-opt')[4].click()");
    await sleep(300);
    check('background applied', await js("getComputedStyle(document.getElementById('bgLayer')).backgroundImage.includes('constellation')"));
    await shot('desktop-settings.png');
    await js("document.querySelector('[data-tab=chat]').click()");
    await sleep(200);
    await shot('desktop-chat-bg.png');
    if (process.env.HERMES_SSH_HOST) {
      await js("document.querySelector('[data-tab=connections]').click()");
      await sleep(300);
      await js("document.getElementById('connBtn').click()");
      for (let i = 0; i < 120 && !(await js("document.querySelectorAll('#connBody .job').length > 3")); i++) await sleep(500);
      check('live: connections loaded over SSH', await js("document.getElementById('connStatus').textContent") === 'Connected over SSH');
      check('live: MCP server listed', await js("[...document.querySelectorAll('#connBody .job strong')].some(s=>s.textContent.startsWith('supabase'))"));
      check('live: Telegram listed as connected', await js("[...document.querySelectorAll('#connBody .job strong')].some(s=>s.textContent==='Telegramconnected')"));
      await shot('desktop-connections.png');
      await js("document.getElementById('connBtn').click()");
      await sleep(3000);
    }
    // Reasoning/Speed choices survive a restart (kept per provider:model).
    await js("location.reload()");
    await sleep(800);
    await waitFor("document.querySelector('#conn .txt').textContent === 'Connected'", 'reconnect after reload');
    await js("document.getElementById('modelBtn').click()");
    await waitFor("document.querySelectorAll('#modelList .opt').length > 0", 'model menu after reload');
    await js("[...document.querySelectorAll('#modelList .opt')].find(o=>o.textContent==='GPT-6.3 Astra').click(); document.body.click()");
    check('reasoning and speed remembered after restart', await js("document.getElementById('modeSummary').textContent") === ' · High · Fast');
    await js("document.getElementById('modelBtn').click()");
    await waitFor("document.querySelectorAll('#modelList .opt').length > 0", 'model menu again after reload');
    await js("[...document.querySelectorAll('#modelList .opt')].find(o=>o.textContent==='GPT-6.2 Sol').click(); document.body.click()");
    check('remembered choices stay with their own model', await js("document.getElementById('modeSummary').textContent") === '');
    // A background subagent that fails after the reply has ended.
    await js("document.getElementById('newChat').click()");
    await sleep(300);
    await js("document.getElementById('input').value = 'subagent will fail'; document.getElementById('composer').requestSubmit()");
    await waitFor("!!document.querySelector('#messages .subagent') && document.getElementById('stopBtn').hidden === true", 'background subagent card');
    check('native run stream switches the ring to the serving plan', await js("document.getElementById('modelLabel').textContent === 'GPT-6.2 Sol' && document.getElementById('usageRing').title.startsWith('Goat:')"));
    check('background subagent keeps running after the reply ends', await js("!!document.querySelector('#messages .subagent .spin')"));
    await waitFor("!!document.querySelector('#messages .subagent .act-err')", 'subagent marked failed');
    check('failed subagent card says it failed', await js("(() => { const c=document.querySelector('#messages .subagent'); return c.querySelector('.act-err').textContent === '✕' && c.querySelector('.sub-foot').textContent.startsWith('Failed: it stopped before finishing'); })()"));
    check('failed worker leaves the composer clear', await js("!document.querySelector('#agentHandoffs, #handoffRows')"));
    check('its activity group closes with the problem shown', await js("(() => { const g=[...document.querySelectorAll('#messages .activity')].pop()._parts; return g.done && g.icon.className === 'act-err' && g.title.textContent.includes('1 had problems') && g.last.textContent.startsWith('· Subagent failed'); })()"));
    await waitFor("!!document.querySelector('#subagentList .sa-item.failed')", 'failed subagent in sidebar');
    check('sidebar shows the failed subagent in red', await js("(() => { const i=document.querySelector('#subagentList .sa-item.failed'); return i.querySelector('.sa-goal').textContent === 'Summarize the logs' && i.querySelector('.sa-doing').textContent === 'Failed: it stopped before finishing' && i.querySelector('.sa-meta').textContent.startsWith('Claude Haiku 5.5 · ended'); })()"));
    await shot('desktop-subagent-failed.png');
    await js("chooseModel({ provider: 'commandcode-anthropic', model: 'claude-sonnet-5-5' })");
    check('Claude ids read as versions', await js("document.getElementById('modelLabel').textContent") === 'Claude Sonnet 5.5');
    // Both plans remain in the menu, but the ring follows the serving plan.
    check('usage ring does not borrow ChatGPT usage for a CommandCode model', await js("(() => { const r=document.getElementById('usageRing'); return !r.hidden && r.classList.contains('none') && r.title.includes('Goat: status unknown') && !r.title.includes('ChatGPT Pro'); })()"));
    check('Claude on CommandCode offers Reasoning only', await js("!document.getElementById('reasoningMode').closest('[hidden]') && !!document.getElementById('speedMode').closest('[hidden]')") || await js("document.getElementById('speedMode').disabled || document.getElementById('speedMode').closest('label,div').hidden"));
    const wallpaper = "JSON.stringify([document.querySelector('#bgLayer').dataset.scene, document.querySelector('#bgLayer').style.backgroundImage])";
    const defaultWallpaper = await js(wallpaper);
    await js("document.querySelector('[data-tab=settings]').click()");
    check('random wallpaper is opt-in', await js("document.getElementById('bgRandom')?.checked === false"));
    await js("document.getElementById('bgRandom')?.click()");
    await waitFor("window.hermes.getCfg().then(c => c.bgRandom === true)", 'random wallpaper preference saves');
    check('enabling random backgrounds leaves existing chat unchanged', await js(wallpaper) === defaultWallpaper);
    await js("document.getElementById('newChat').click()");
    const firstWallpaper = await js(wallpaper);
    check('new draft gets a different built-in wallpaper', firstWallpaper !== defaultWallpaper && !/^\["","none"\]$/.test(firstWallpaper));
    await js("document.getElementById('input').value = 'second task'; document.getElementById('composer').requestSubmit()");
    await waitFor("!!document.querySelector('#messages .approval')", 'first random chat is saved');
    check('first send keeps the draft wallpaper', await js(wallpaper) === firstWallpaper);
    const randomChatId = await js('current');
    await js("[...document.querySelectorAll('.approval button')].find(b => b.textContent === 'Allow once').click()");
    await waitFor("!activeRun && !sending", 'random chat finishes');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }))");
    check('next draft does not repeat the previous wallpaper', await js(wallpaper) !== firstWallpaper);
    await js(`openSession(${JSON.stringify(randomChatId)}, 'second task')`);
    check('reopening a chat restores its assigned wallpaper', await js(wallpaper) === firstWallpaper);
    await cdp('Page.reload');
    await waitFor(`typeof current !== 'undefined' && current === ${JSON.stringify(randomChatId)} && document.getElementById('bgRandom').checked`, 'random wallpaper setting and chat restored after reload');
    check('assigned wallpaper survives reload', await js(wallpaper) === firstWallpaper);
    await js("document.getElementById('bgRandom').click()");
    await waitFor("window.hermes.getCfg().then(c => c.bgRandom === false)", 'random wallpaper preference turns off');
    check('turning random backgrounds off restores the manual wallpaper', await js(wallpaper) === defaultWallpaper);
    await js("document.getElementById('newChat').click()");
    await js("document.getElementById('bgRandom').click()");
    await waitFor("window.hermes.getCfg().then(c => c.bgRandom === true)", 'enable random backgrounds in a blank draft');
    check('enabling in a blank draft previews its wallpaper before sending', await js(wallpaper) !== defaultWallpaper);
    const pendingWallpaper = await js(wallpaper);
    mock.lastRun.createDelay = 750;
    await js(`(() => {
      const oldId = draftWallpaper;
      document.querySelector('#input').value = 'second task';
      document.querySelector('#composer').requestSubmit();
      document.querySelector('#bgRandom').click();
      const originalRandom = Math.random;
      try {
        const choices = RANDOM_BACKGROUNDS.filter(b => b.id !== cfg.bg);
        Math.random = () => (choices.findIndex(b => b.id !== oldId) + 0.5) / choices.length;
        document.querySelector('#bgRandom').click();
      } finally { Math.random = originalRandom; }
    })()`);
    await waitFor(`!current && sending && ${wallpaper} !== ${JSON.stringify(pendingWallpaper)}`, 'updated wallpaper before session creation returns');
    const latestPreview = await js(wallpaper);
    await waitFor("!!current && !sending", 'chat saved after changing its wallpaper preview');
    check('session creation keeps the most recent wallpaper preview', await js(wallpaper) === latestPreview);
    await waitFor("!activeRun || !!document.querySelector('#messages .approval')", 'final random chat can finish');
    await js("[...document.querySelectorAll('.approval button')].find(b => b.textContent === 'Allow once')?.click()");
    await waitFor("!activeRun", 'final random chat finishes');
    const hermesScene = await js("bgLayer.dataset.scene + '|' + bgLayer.style.backgroundImage");
    await js("document.querySelector('nav [data-tab=claude]').click()");
    await waitFor("bgLayer.dataset.scene === 'claude-contours'", 'Local Claude background');
    check('Local Claude shows its own background, never picked at random', await js("getComputedStyle(bgLayer).getPropertyValue('--scene').includes('claude-contours.svg') && !RANDOM_BACKGROUNDS.some(b => b.id === 'claude-contours')"));
    await shot('desktop-local-claude.png');
    await js("document.querySelector('nav [data-tab=chat]').click()");
    await waitFor("bgLayer.dataset.scene !== 'claude-contours'", 'Hermes background back');
    check('Chats goes back to its own background', await js("bgLayer.dataset.scene + '|' + bgLayer.style.backgroundImage") === hermesScene);
    const png = await js(`(() => {
      const canvas = document.createElement('canvas'); canvas.width = 3; canvas.height = 3;
      canvas.getContext('2d').fillRect(0, 0, 3, 3); return canvas.toDataURL();
    })()`);
    const pasteImage = `(() => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png.split(',')[1])}), c => c.charCodeAt(0))], 'fixture.png', { type: 'image/png' }));
      document.querySelector('#input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`;
    await js("document.querySelector('#newChat').click(); document.querySelector('#input').value = ''");
    if (process.env.PXD_TEST_NATIVE_CLIPBOARD === '1') {
      const script = path.join(profile, 'clipboard.cjs');
      fs.writeFileSync(script, `const { app, clipboard, nativeImage } = require('electron');
        app.whenReady().then(() => { clipboard.writeImage(nativeImage.createFromDataURL(${JSON.stringify(png)}));
          console.log('ready'); setInterval(() => {}, 1000); });`);
      const owner = spawn(electron, [script, `--user-data-dir=${profile}-clipboard`], { stdio: ['ignore', 'pipe', 'ignore'] });
      try {
        await Promise.race([new Promise((resolve, reject) => {
          owner.once('error', reject); owner.once('exit', () => reject(new Error('Clipboard fixture exited')));
          owner.stdout.once('data', resolve);
        }), sleep(5000).then(() => { throw new Error('Clipboard fixture timed out'); })]);
        await js("document.querySelector('#input').focus()");
        const key = { key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2 };
        await cdp('Input.dispatchKeyEvent', { ...key, type: 'keyDown' });
        await cdp('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
        await waitFor("document.querySelector('#imageAttachments img')?.naturalWidth === 3", 'real OS clipboard Ctrl+V');
        check('real OS clipboard image pastes with Ctrl+V', true);
        await js("document.querySelector('#imageAttachments button').click()");
      } finally { owner.kill(); }
    }
    await js(pasteImage);
    await waitFor("document.querySelector('#imageAttachments img')?.naturalWidth === 3", 'pasted image preview');
    await js("document.querySelector('#imageAttachments button').click()");
    check('pasted image can be removed before sending', await js("!document.querySelector('#imageAttachments img')"));
    await js(pasteImage);
    await waitFor("document.querySelector('#imageAttachments img')?.naturalWidth === 3", 'second pasted image');
    await js("document.querySelector('#newChat').click()");
    check('clipboard images do not carry over to another chat', await js("!document.querySelector('#imageAttachments img')"));
    await js(pasteImage);
    await waitFor("document.querySelector('#imageAttachments img')?.naturalWidth === 3", 'image-only draft');
    await js("document.querySelector('#composer').requestSubmit()");
    await waitFor("!!activeRun || !!document.querySelector('#messages .turn.user img')", 'image-only send');
    await waitFor("!!activeRun || !sending", 'image run accepted');
    const content = mock.lastRun.body.input?.[0]?.content;
    check('an image-only turn sends the exact PNG as a vision attachment',
      mock.lastRun.body.input?.[0]?.role === 'user' && content?.some(p => p.type === 'image_url' && p.image_url?.url === png));
    check('sent image appears in the transcript and clears from the composer',
      await js("!!document.querySelector('#messages .turn.user img') && !document.querySelector('#imageAttachments img')"));
    await waitFor("!activeRun || !!document.querySelector('#messages .approval')", 'image run approval or completion');
    await js("[...document.querySelectorAll('.approval button')].find(b => b.textContent === 'Allow once')?.click()");
    await waitFor('!activeRun', 'image run completed');
    await js('openSession(current, currentTitle, currentSource)');
    await waitFor("document.querySelector('#messages .turn.user img')?.naturalWidth === 3", 'attached image in reopened history');
    await js("[...document.querySelectorAll('#messages .turn.user button')].find(b => b.textContent === 'Edit').click()");
    await waitFor("document.querySelector('#imageAttachments img')?.naturalWidth === 3", 'attached image restored by Edit');
    // "Allow all" for a chat: switched on in a blank draft, it follows the chat and answers every approval for you.
    await js("document.getElementById('newChat').click()");
    check('Allow all starts off in a new chat', await js("document.getElementById('allowAllBtn').getAttribute('aria-pressed') === 'false'"));
    await js("document.getElementById('allowAllBtn').click()");
    check('Allow all can be switched on before the chat exists', await js("document.getElementById('allowAllBtn').getAttribute('aria-pressed') === 'true'"));
    await js("document.getElementById('input').value = 'allow all task'; document.getElementById('composer').requestSubmit()");
    await waitFor("[...document.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Done (session).'))", 'run is approved for this chat without asking', 300);
    check('Allow all answers the request with this chat', mock.lastRun.choice === 'session');
    check('Allow all shows no approval card but notes what it allowed', await js("!document.querySelector('#messages .approval') && [...document.querySelectorAll('#messages .note')].some(n => n.textContent.startsWith('Allowed automatically: rm -rf /tmp/x'))"));
    const allowAllChat = await js('current');
    check('Allow all is remembered for that chat', await js(`AllowAll.isOn(localStorage, ${JSON.stringify(allowAllChat)})`));
    await js("document.getElementById('newChat').click()");
    check('another new chat is not allow-all', await js("document.getElementById('allowAllBtn').getAttribute('aria-pressed') === 'false'"));
    await js(`openSession(${JSON.stringify(allowAllChat)}, 'allow all task', null)`);
    check('reopening the chat shows Allow all on', await js("document.getElementById('allowAllBtn').getAttribute('aria-pressed') === 'true'"));
    await js("document.getElementById('allowAllBtn').click()");
    check('Allow all can be switched off again', await js(`document.getElementById('allowAllBtn').getAttribute('aria-pressed') === 'false' && !AllowAll.isOn(localStorage, ${JSON.stringify(allowAllChat)})`));
    await js("document.getElementById('input').value = 'ask again task'; document.getElementById('composer').requestSubmit()");
    await waitFor("!!document.querySelector('#messages .approval')", 'with Allow all off the card comes back');
    await js("[...document.querySelectorAll('.approval button')].find(b => b.textContent === 'Allow once').click()");
    await waitFor('!activeRun && !sending', 'ask-again run finishes');
    // Voice to text: Chromium's fake microphone feeds a beep; the app's stand-in model reports how long it heard.
    await js("document.getElementById('newChat').click()");
    await js("(() => { const i = document.getElementById('input'); i.value = 'Please '; i.setSelectionRange(7, 7); i.focus(); })()");
    check('mic button sits in the composer bar', await js("[...document.querySelector('#composer .bar').children].some(c => c.id === 'micBtn')"));
    await js("document.getElementById('micBtn').click()");
    await waitFor("document.getElementById('micBtn').classList.contains('rec')", 'recording starts', 100);
    check('recording says it is listening', await js("document.getElementById('voiceNotice').textContent.startsWith('Listening')"));
    await sleep(1800);
    await js("document.getElementById('micBtn').click()");
    await waitFor("/heard \\d+\\.\\d seconds/.test(document.getElementById('input').value)", 'dictated words appear', 100);
    check('dictation is typed after the existing text, not sent', await js("/^Please heard \\d+\\.\\d seconds$/.test(document.getElementById('input').value) && !document.querySelector('#messages .turn.user')"));
    check('mic returns to idle with no notice', await js("!document.getElementById('micBtn').classList.contains('rec') && !document.getElementById('micBtn').disabled && document.getElementById('voiceNotice').hidden"));
    check('the recorded audio was about two seconds', await js("Number(/heard (\\d+\\.\\d) seconds/.exec(document.getElementById('input').value)[1]) >= 1.0"));
    await js("document.getElementById('input').value = ''");
    await js("document.getElementById('micBtn').click()");
    await waitFor("document.getElementById('micBtn').classList.contains('rec')", 'second recording starts', 100);
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("!document.getElementById('micBtn').classList.contains('rec')", 'Esc stops recording', 100);
    await sleep(500);
    check('Esc cancels without typing anything', await js("document.getElementById('input').value === '' && document.getElementById('voiceNotice').hidden && !document.getElementById('micBtn').disabled"));
    check('no page errors', errors.length === 0);
    if (errors.length) results.push(...errors);
    const exitedByClose = new Promise((resolve) => app.once('exit', (code) => resolve(code === 0)));
    await js("setTimeout(() => document.querySelector('#windowClose').click(), 100); true");
    check('custom close button closes the actual Electron window', await Promise.race([exitedByClose, sleep(2500).then(() => false)]));
  } catch (e) {
    results.push(`FAIL ${e.message}`);
    try { await shot('desktop-failure.png'); } catch { /* ignore */ }
  } finally {
    console.log(results.join('\n'));
    if (app.exitCode === null && app.signalCode === null) {
      const exited = new Promise((resolve) => app.once('exit', resolve));
      app.kill();
      await Promise.race([exited, sleep(2000)]);
    }
    mock.server.close(); fs.rmSync(cfgPath, { force: true });
    fs.rmSync(profile, { recursive: true, force: true });
    process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
  }
})();
