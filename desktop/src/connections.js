// Reaches Hermes's fuller backend the way the official Desktop app does: over SSH, with a private
// `hermes serve --isolated` started for this app and a one-time token only this app knows.
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const net = require('net');

const HERMES_BIN = '~/.local/bin/hermes';

function freePort() {
  return new Promise((ok, bad) => {
    const s = net.createServer(); s.unref(); s.on('error', bad);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
}

class Connections {
  constructor() { this.state = { status: 'off' }; this.procs = []; }

  sshArgs(cfg, extra = []) {
    const a = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=20'];
    if (cfg.sshPort) a.push('-p', String(cfg.sshPort));
    if (cfg.sshKey) a.push('-i', cfg.sshKey);
    return [...a, ...extra, `${cfg.sshUser || 'hermes'}@${cfg.sshHost}`];
  }

  run(cfg, command, input, timeoutMs = 30000) {
    return new Promise((ok, bad) => {
      const p = spawn('ssh', [...this.sshArgs(cfg), command], { windowsHide: true });
      let out = ''; let err = '';
      const t = setTimeout(() => { p.kill(); bad(new Error('SSH timed out')); }, timeoutMs);
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', (e) => { clearTimeout(t); bad(e); });
      p.on('close', (code) => { clearTimeout(t); code === 0 ? ok(out) : bad(new Error(err.trim() || `ssh exited with ${code}`)); });
      if (input != null) p.stdin.end(input); else p.stdin.end();
    });
  }

  // ---- Goat (CommandCode) plan limit: CommandCode has no usage API, so a script on the server reads the
  // gateway log for the last 5-hour-limit refusal. Returns { state: 'ok' | 'limited', resets_at }.
  async goatLimit(cfg) {
    if (!cfg.sshHost) return null;
    return Connections.parseGoat(await this.run(cfg, '~/.hermes/bin/goat-limit', null, 15000));
  }

  static parseGoat(text) {
    let d; try { d = JSON.parse(String(text).trim().split('\n').pop()); } catch { return null; }
    if (!d || (d.state !== 'ok' && d.state !== 'limited')) return null;
    const t = typeof d.resets_at === 'string' && !Number.isNaN(Date.parse(d.resets_at)) ? d.resets_at : null;
    return { state: d.state, resets_at: d.state === 'limited' ? t : null };
  }

  // ---- hosted app connectors (Gmail, Cloudflare, ...) through the `hermes connectors` CLI over SSH ----
  // Names reach a remote shell, so they are checked hard before use.
  static okApp(s) { return typeof s === 'string' && /^[a-z0-9_]{1,64}$/.test(s); }
  static okAlias(s) { return s == null || s === '' || (typeof s === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(s)); }

  async hostedList(cfg) {
    if (!cfg.sshHost) throw new Error('Set the SSH host in Settings first.');
    const [list, accts] = await Promise.all([this.run(cfg, `${HERMES_BIN} connectors list`), this.run(cfg, `${HERMES_BIN} connectors accounts`)]);
    return Connections.parseHosted(list, accts);
  }

  static parseHosted(list, accts) {
    const apps = new Map();
    for (const line of String(list).split('\n')) {
      const m = line.match(/^(\S+)\s+(connected|not connected)\s*$/);
      if (m) apps.set(m[1], { app: m[1], connected: m[2] === 'connected', accounts: [] });
    }
    for (const line of String(accts).split('\n')) {
      const m = line.match(/^(\S+)\s+(.+?)\s{2,}(\S+)\s*$/);
      if (!m) continue;
      const row = apps.get(m[1]) || { app: m[1], connected: false, accounts: [] };
      const unnamed = / \(unnamed\)$/.test(m[2]);
      row.accounts.push({ name: m[2].replace(/ \(unnamed\)$/, ''), unnamed, status: m[3] });
      apps.set(m[1], row);
    }
    return [...apps.values()];
  }

  // Starts the browser sign-in; `onUrl` receives the link the CLI prints. Resolves with the CLI's final line.
  hostedConnect(cfg, app, alias, onUrl) {
    if (!Connections.okApp(app) || !Connections.okAlias(alias)) return Promise.reject(new Error('Invalid app or account name'));
    const cmd = `${HERMES_BIN} connectors connect ${app}${alias ? ` --alias ${alias}` : ''}`;
    return new Promise((ok, bad) => {
      const p = spawn('ssh', [...this.sshArgs(cfg), cmd], { windowsHide: true });
      let out = ''; let err = ''; let opened = false;
      const t = setTimeout(() => { p.kill(); bad(new Error('Timed out waiting for the sign-in to finish')); }, 6 * 60 * 1000);
      p.stdout.on('data', (d) => {
        out += d;
        const m = !opened && out.match(/^https:\/\/[^\s]+(?=\r?\n)/m);
        if (m) { opened = true; onUrl(m[0]); }
      });
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', (e) => { clearTimeout(t); bad(e); });
      p.on('close', (code) => {
        clearTimeout(t);
        const last = out.trim().split('\n').filter((l) => !/^https?:/.test(l) && !/^Open this link/.test(l)).pop();
        code === 0 ? ok(last || 'Done') : bad(new Error(err.trim() || last || `connect exited with ${code}`));
      });
      p.stdin.end();
    });
  }

  hostedDisconnect(cfg, app, alias) {
    if (!Connections.okApp(app) || !Connections.okAlias(alias)) return Promise.reject(new Error('Invalid app or account name'));
    return this.run(cfg, `${HERMES_BIN} connectors disconnect ${app}${alias ? ` --alias ${alias}` : ''} --yes`);
  }

  async start(cfg) {
    if (!cfg.sshHost) throw new Error('Set the SSH host in Settings first.');
    if (this.state.status === 'on') return this.state;
    await this.stop();
    this.state = { status: 'starting' };
    const owner = crypto.randomBytes(16).toString('hex');
    const nonce = crypto.randomBytes(8).toString('hex');
    const token = crypto.randomBytes(32).toString('hex');
    const dir = `~/.hermes/desktop-ssh/${owner}`;
    // 1. Write the token file through stdin, so it never appears in a command line.
    await this.run(cfg, `umask 077; mkdir -p ~/.hermes/desktop-ssh ${dir} && chmod 700 ~/.hermes/desktop-ssh ${dir} && cat > ${dir}/${nonce}.token`, token);
    // 2. Start the private backend. -tt gives it a terminal, so it stops if the connection drops.
    const serve = spawn('ssh', [...this.sshArgs(cfg, ['-tt']),
      `exec ${HERMES_BIN} serve --isolated --skip-build --port 0 --ssh-session-token-file ${dir}/${nonce}.token --ssh-owner-nonce ${nonce}`],
    { windowsHide: true });
    this.procs.push(serve);
    const remotePort = await new Promise((ok, bad) => {
      let buf = '';
      const t = setTimeout(() => bad(new Error('Hermes backend did not start in time')), 60000);
      const onData = (d) => {
        buf += d;
        const m = buf.match(/HERMES_BACKEND_READY port=(\d+)/);
        if (m) { clearTimeout(t); ok(Number(m[1])); }
      };
      serve.stdout.on('data', onData); serve.stderr.on('data', onData);
      serve.on('close', () => { clearTimeout(t); bad(new Error(buf.trim().split('\n').slice(-3).join(' ') || 'Hermes backend stopped')); });
    });
    // 3. Forward a local port to it.
    const localPort = await freePort();
    const fwd = spawn('ssh', [...this.sshArgs(cfg, ['-N', '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`])], { windowsHide: true });
    this.procs.push(fwd);
    for (const p of [serve, fwd]) p.on('close', () => { if (this.state.nonce === nonce) this.state = { status: 'off', error: 'Connection to Hermes closed' }; });
    this.state = { status: 'starting', nonce, dir, cfg, base: `http://127.0.0.1:${localPort}`, token };
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(`${this.state.base}/api/health`); if (r.ok) break; } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    this.state.status = 'on';
    return { status: 'on' };
  }

  async call(method, path, body) {
    if (this.state.status !== 'on') throw new Error('Not connected to the Hermes backend');
    const res = await fetch(this.state.base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Hermes-Session-Token': this.state.token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) throw new Error(`${res.status}: ${data?.detail?.message || data?.detail || data?.error || text}`.slice(0, 400));
    return data;
  }

  async stop() {
    const { nonce, cfg, dir } = this.state;
    for (const p of this.procs) { try { p.kill(); } catch { /* gone */ } }
    this.procs = [];
    this.state = { status: 'off' };
    if (nonce && cfg) {
      try { await this.run(cfg, `rm -rf ${dir} ; pkill -f "[s]sh-owner-nonce ${nonce}" ; true`, null, 10000); } catch { /* best effort */ }
    }
  }
}

// Fills in SSH settings nobody typed: host from the server address, user "hermes", and the app's own
// key if one exists. Explicit settings always win. Never saved back, so a changed server address follows.
function withSshDefaults(cfg, exists = require('fs').existsSync, home = require('os').homedir()) {
  const out = { ...cfg };
  if (!out.sshHost && out.baseUrl) { try { out.sshHost = new URL(out.baseUrl).hostname; } catch { /* bad URL */ } }
  if (!out.sshUser) out.sshUser = 'hermes';
  if (!out.sshKey) {
    const k = require('path').join(home, '.ssh', 'id_ed25519_pxdhermes');
    if (exists(k)) out.sshKey = k;
  }
  return out;
}

module.exports = { Connections, withSshDefaults };
