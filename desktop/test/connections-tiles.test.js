// DOM-level check of the Connections tiles (jsdom; no Electron/GTK on this host).
// Uses the real Connections.parseHosted on CLI-shaped text and the real app.js + index.html.
'use strict';
const fs = require('fs'); const path = require('path');
const { JSDOM } = require('jsdom');
const { Connections } = require('../src/connections.js');
const src = path.join(__dirname, '../src');
const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8').replace(/<script src="[^"]*"><\/script>/g, '');
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window;
const sidebarStyle = w.document.createElement('style');
sidebarStyle.textContent = fs.readFileSync(path.join(src, 'style.css'), 'utf8');
w.document.head.append(sidebarStyle);
const version = require('../package.json').version;
const LIST = 'gmail  connected\ncloudflare_mcp  connected\ngoogledrive  connected\nslack  not connected\nnotion  not connected\nstripe_mcp  not connected\n';
const ACCTS = 'cloudflare_mcp  cloudflare_mcp_foud-noah (unnamed)      active\ncloudflare_mcp  cloudflare_mcp_rolled-flake (unnamed)   failed\ngmail           gmail_lapon-dome (unnamed)              active\ngoogledrive     googledrive_x-y (unnamed)               active\n1 retired (use --all to list)\n';
const calls = [];
w.hermes = {
  updateStatus: async () => ({ currentVersion: version, autoCheck: false, canInstall: true }),
  getCfg: async () => ({ sshHost: 'fake', sshUser: 'hermes', baseUrl: 'http://x', apiKey: 'k' }), setCfg: async () => {},
  call: async () => ({}), connState: async () => ({ status: 'off' }), connStart: async () => { throw new Error('no backend in test'); }, connStop: async () => {},
  hostedList: async () => Connections.parseHosted(LIST, ACCTS),
  hostedConnect: async (a, al) => { calls.push(['connect', a, al]); return 'Slack is connected.'; },
  hostedDisconnect: async (a, al) => { calls.push(['disconnect', a, al]); },
  conn: async () => ({}), customBg: async () => null, copy: () => {}, onRunEvent: () => {}, stream: async () => true,
};
w.marked = { parse: (s) => s, setOptions() {}, use() {} }; w.hljs = { highlightElement() {}, highlight: (s) => ({ value: s }), getLanguage: () => null }; w.DOMPurify = { sanitize: (s) => s };
w.confirm = () => true; w.alert = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const check = (l, ok) => results.push(`${ok ? 'PASS' : 'FAIL'} ${l}`);
const names = () => [...w.document.querySelectorAll('#connBody .tile-name')].map((n) => n.textContent);
const tile = (n) => [...w.document.querySelectorAll('#connBody .tile')].find((t) => t.querySelector('.tile-name').textContent === n);
(async () => {
  const errs = []; w.addEventListener('error', (e) => errs.push(e.message));
  try { w.eval(fs.readFileSync(path.join(src, 'project-store.js'), 'utf8')); w.eval(fs.readFileSync(path.join(src, 'logos.js'), 'utf8').replace('"use strict";','').replace('const LOGOS','var LOGOS').replace(/if \(typeof module[^\n]*/, '')); w.eval(fs.readFileSync(path.join(src, 'allow-all.js'), 'utf8')); w.eval(fs.readFileSync(path.join(src, 'app.js'), 'utf8')); } catch (e) { errs.push(e.message); }
  await sleep(300);
  const dot = w.document.querySelector('#conn .dot');
  check('sidebar dot has no vertical offset', parseFloat(w.getComputedStyle(dot).marginTop) === 0);
  check('sidebar shows the running app version', w.document.querySelector('#conn > #connVersion')?.textContent === `v${version}`);
  w.document.querySelector('[data-tab=connections]').click();
  await sleep(400);
  check('six app tiles render', names().length === 6);
  check('Gmail tile is connected', tile('Gmail').classList.contains('on'));
  check('Google Drive tile is connected', tile('Google Drive').classList.contains('on'));
  check('Cloudflare shown as needs repair', tile('Cloudflare').classList.contains('warn'));
  check('Slack not connected', tile('Slack').classList.contains('off'));
  check('connected tiles sort first', names().indexOf('Gmail') < names().indexOf('Slack'));
  check('Stripe title cleaned', names().includes('Stripe'));
  check('chips show counts', [...w.document.querySelectorAll('.chip')].map((c) => c.textContent).join('|') === 'All 6|Connected 3|Available 3');
  check('Gmail has a logo svg', !!tile('Gmail').querySelector('.tile-ic.logo svg path'));
  check('Slack falls back to letter', tile('Slack').querySelector('.tile-ic').textContent === 'S');
  const heads = [...w.document.querySelectorAll('.tile-group-title')].map((h) => h.textContent);
  check('Connected section first', /^Connected/.test(heads[0]));
  check('not-connected apps section after', /^Apps/.test(heads[1]));
  tile('Cloudflare').click(); await sleep(50);
  check('panel lists 2 Cloudflare accounts', w.document.querySelectorAll('#tilePanel .acct').length === 2);
  w.document.querySelector('#tilePanel .acct button').click(); await sleep(100);
  check('remove calls disconnect with account name', calls.some((c) => c[0] === 'disconnect' && c[1] === 'cloudflare_mcp'));
  await sleep(300);
  tile('Slack').click(); await sleep(50);
  [...w.document.querySelectorAll('#tilePanel button')].find((b) => b.textContent === 'Connect').click(); await sleep(150);
  check('Connect calls hostedConnect(slack)', calls.some((c) => c[0] === 'connect' && c[1] === 'slack'));
  await sleep(1500);
  check('panel closes after connect', !w.document.getElementById('tilePanel'));
  [...w.document.querySelectorAll('.chip')].find((c) => c.textContent.startsWith('Available')).click();
  check('Available filter hides Gmail', !names().includes('Gmail') && names().includes('Slack'));
  const s = w.document.querySelector('#connBody .search'); s.value = 'slack'; s.dispatchEvent(new w.Event('input'));
  check('search narrows to one', names().length === 1);
  check('backend failure shown, tiles kept', /no backend in test/.test(w.document.getElementById('connBody').textContent));
  check('no script errors', errs.length === 0);
  console.log(results.join('\n')); if (errs.length) console.log(errs);
  console.log(`${results.filter((r) => r.startsWith('FAIL')).length} failed`);
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})();
