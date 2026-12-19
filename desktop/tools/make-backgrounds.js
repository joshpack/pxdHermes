// Generates the built-in AI-themed backgrounds as SVG files in src/backgrounds/.
// Run: node tools/make-backgrounds.js
'use strict';
const fs = require('fs');
const path = require('path');

const W = 1920; const H = 1080;
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const r = (a, b) => a + rnd() * (b - a);
const f = (n) => n.toFixed(1);
const svg = (defs, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><defs>${defs}</defs>${body}</svg>`;

// 1. Neural network: layered nodes with glowing links.
function neural() {
  seed = 11;
  const layers = 7; const nodes = [];
  for (let l = 0; l < layers; l++) {
    const n = 5 + Math.floor(rnd() * 5); const col = [];
    for (let i = 0; i < n; i++) col.push([160 + l * (W - 320) / (layers - 1) + r(-30, 30), (i + 1) * H / (n + 1) + r(-40, 40)]);
    nodes.push(col);
  }
  let lines = ''; let dots = '';
  for (let l = 0; l < layers - 1; l++) for (const a of nodes[l]) for (const b of nodes[l + 1]) {
    if (rnd() < 0.55) lines += `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke="url(#lg)" stroke-width="${f(r(0.6, 2))}" opacity="${f(r(0.2, 0.7))}"/>`;
  }
  for (const col of nodes) for (const [x, y] of col) {
    const s = r(5, 11);
    dots += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(s * 3)}" fill="#f0b45a" opacity="0.12"/><circle cx="${f(x)}" cy="${f(y)}" r="${f(s)}" fill="#ffd9a0"/>`;
  }
  return svg(`<radialGradient id="bg" cx="50%" cy="40%" r="80%"><stop offset="0" stop-color="#2a1d14"/><stop offset="1" stop-color="#0b0a0d"/></radialGradient>
    <linearGradient id="lg" x1="0" x2="1"><stop offset="0" stop-color="#d97757"/><stop offset="1" stop-color="#f0c27a"/></linearGradient>`,
  `<rect width="${W}" height="${H}" fill="url(#bg)"/>${lines}${dots}`);
}

// 2. Circuit board traces.
function circuit() {
  seed = 23;
  let p = '';
  for (let i = 0; i < 140; i++) {
    let x = Math.round(r(0, W) / 40) * 40; let y = Math.round(r(0, H) / 40) * 40;
    let d = `M${x} ${y}`;
    for (let s = 0; s < 4; s++) {
      const len = Math.round(r(2, 8)) * 40; const dir = Math.floor(rnd() * 4);
      if (dir === 0) x += len; else if (dir === 1) x -= len; else if (dir === 2) { x += len; y += len; } else y += len;
      d += ` L${x} ${y}`;
    }
    const c = rnd() < 0.2 ? '#5ad1c8' : '#2f6f8a';
    p += `<path d="${d}" fill="none" stroke="${c}" stroke-width="2" opacity="${f(r(0.35, 0.9))}"/><circle cx="${x}" cy="${y}" r="5" fill="none" stroke="${c}" stroke-width="2"/>`;
  }
  return svg(`<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#06141c"/><stop offset="1" stop-color="#0d2230"/></linearGradient>
    <radialGradient id="glow" cx="70%" cy="30%" r="50%"><stop offset="0" stop-color="#5ad1c8" stop-opacity="0.25"/><stop offset="1" stop-color="#5ad1c8" stop-opacity="0"/></radialGradient>`,
  `<rect width="${W}" height="${H}" fill="url(#bg)"/>${p}<rect width="${W}" height="${H}" fill="url(#glow)"/>`);
}

// 3. Data waves: flowing sine ribbons.
function waves() {
  seed = 37;
  let p = '';
  for (let i = 0; i < 60; i++) {
    const amp = r(40, 160); const freq = r(0.0015, 0.004); const ph = r(0, 6.28); const base = H * 0.55 + r(-120, 120);
    let d = '';
    for (let x = 0; x <= W; x += 24) d += `${x === 0 ? 'M' : 'L'}${x} ${f(base + Math.sin(x * freq + ph) * amp + Math.sin(x * freq * 2.7) * amp * 0.25)}`;
    p += `<path d="${d}" fill="none" stroke="url(#wg)" stroke-width="${f(r(0.6, 1.8))}" opacity="${f(r(0.15, 0.6))}"/>`;
  }
  return svg(`<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#120c24"/><stop offset="1" stop-color="#05040c"/></linearGradient>
    <linearGradient id="wg" x1="0" x2="1"><stop offset="0" stop-color="#7b5cff"/><stop offset="0.5" stop-color="#d97757"/><stop offset="1" stop-color="#4fc3f7"/></linearGradient>`,
  `<rect width="${W}" height="${H}" fill="url(#bg)"/>${p}`);
}

// 4. Constellation: particles connected by proximity.
function constellation() {
  seed = 51;
  const pts = Array.from({ length: 170 }, () => [r(0, W), r(0, H), r(0.8, 2.6)]);
  let l = ''; let c = '';
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const dx = pts[i][0] - pts[j][0]; const dy = pts[i][1] - pts[j][1]; const d = Math.hypot(dx, dy);
    if (d < 140) l += `<line x1="${f(pts[i][0])}" y1="${f(pts[i][1])}" x2="${f(pts[j][0])}" y2="${f(pts[j][1])}" stroke="#a9c7ff" stroke-width="0.7" opacity="${f((1 - d / 140) * 0.5)}"/>`;
  }
  for (const [x, y, s] of pts) c += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(s)}" fill="#e8f0ff" opacity="${f(r(0.5, 1))}"/>`;
  return svg(`<radialGradient id="bg" cx="30%" cy="70%" r="90%"><stop offset="0" stop-color="#16213e"/><stop offset="1" stop-color="#05070f"/></radialGradient>
    <radialGradient id="neb" cx="75%" cy="25%" r="45%"><stop offset="0" stop-color="#8a5cf6" stop-opacity="0.3"/><stop offset="1" stop-color="#8a5cf6" stop-opacity="0"/></radialGradient>`,
  `<rect width="${W}" height="${H}" fill="url(#bg)"/><rect width="${W}" height="${H}" fill="url(#neb)"/>${l}${c}`);
}

// 5. Token grid: a field of glyphs fading into a glowing core.
function tokens() {
  seed = 73;
  const glyphs = '01<>{}[]/=+*#λΣ∂∇π';
  let t = '';
  for (let y = 30; y < H; y += 34) for (let x = 14; x < W; x += 30) {
    const d = Math.hypot(x - W * 0.62, y - H * 0.45) / (W * 0.6);
    const o = Math.max(0.04, 0.75 - d) * r(0.3, 1);
    if (o < 0.06 && rnd() < 0.7) continue;
    const hot = rnd() < 0.04;
    t += `<text x="${x}" y="${y}" fill="${hot ? '#ffcf8a' : '#d97757'}" opacity="${f(hot ? 0.95 : o)}">${glyphs[Math.floor(rnd() * glyphs.length)].replace('<', '&lt;').replace('>', '&gt;')}</text>`;
  }
  return svg(`<radialGradient id="bg" cx="62%" cy="45%" r="70%"><stop offset="0" stop-color="#2b1610"/><stop offset="1" stop-color="#0a0807"/></radialGradient>`,
  `<rect width="${W}" height="${H}" fill="url(#bg)"/><g font-family="Consolas, monospace" font-size="18">${t}</g>`);
}

const out = path.join(__dirname, '..', 'src', 'backgrounds');
fs.mkdirSync(out, { recursive: true });
const all = { 'neural.svg': neural, 'circuit.svg': circuit, 'waves.svg': waves, 'constellation.svg': constellation, 'tokens.svg': tokens };
for (const [name, fn] of Object.entries(all)) {
  const s = fn(); fs.writeFileSync(path.join(out, name), s);
  console.log(name, `${(s.length / 1024).toFixed(0)} KB`);
}
