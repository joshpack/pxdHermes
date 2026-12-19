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

module.exports = { Connections };
