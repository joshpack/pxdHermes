'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SIZE = { width: 1280, height: 840 };
const MIN_SIZE = { width: 820, height: 500 };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function canPositionWindow(platform, env, args) {
  if (platform !== 'linux') return true;
  const separator = args.indexOf('--');
  const switches = separator === -1 ? args : args.slice(0, separator);
  const pattern = /^--?ozone-platform(?:=(.*))?$/;
  const ozone = switches.findLast((arg) => pattern.test(arg))?.match(pattern)?.[1];
  const wayland = env.XDG_SESSION_TYPE === 'wayland' || !!env.WAYLAND_DISPLAY || !!env.WAYLAND_SOCKET;
  return ozone === 'x11' || (!wayland && ozone !== 'wayland');
}

function readPlacement(file) {
  try {
    const { x, y, width, height } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 32768)) return null;
    const position = [x, y].every((n) => Number.isSafeInteger(n) && Math.abs(n) <= 32768) ? { x, y } : {};
    return { ...position, width, height };
  } catch { return null; }
}

function restoreWindow(file, workAreas, canPosition = true) {
  const saved = readPlacement(file) || DEFAULT_SIZE;
  if (!workAreas.length) return DEFAULT_SIZE;
  let area;
  let bestOverlap = 0;
  if (canPosition && saved.x !== undefined) {
    for (const a of workAreas) {
      const w = Math.min(saved.x + saved.width, a.x + a.width) - Math.max(saved.x, a.x);
      const h = Math.min(saved.y + saved.height, a.y + a.height) - Math.max(saved.y, a.y);
      if (w > 0 && h > 0 && w * h > bestOverlap) { area = a; bestOverlap = w * h; }
    }
  }
  const target = area || workAreas[0]; // primary first; let the window manager place an off-screen window
  const width = Math.min(target.width, Math.max(saved.width, MIN_SIZE.width));
  const height = Math.min(target.height, Math.max(saved.height, MIN_SIZE.height));
  if (!area) return { width, height };
  return { x: clamp(saved.x, area.x, area.x + area.width - width),
    y: clamp(saved.y, area.y, area.y + area.height - height), width, height };
}

function trackWindow(win, file, { canPosition = true, delay = 150 } = {}) {
  let timer;
  const flush = () => {
    clearTimeout(timer);
    const { x, y, width, height } = win.getNormalBounds();
    const previous = canPosition ? { x, y } : readPlacement(file);
    const state = JSON.stringify({ ...previous, width, height });
    const temp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, state, { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch (e) { console.warn('pxd Hermes: could not save window placement:', e.message); }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  };
  for (const event of ['move', 'resize', 'restore', 'unmaximize', 'leave-full-screen']) win.on(event, schedule);
  win.on('close', flush);
  win.on('closed', () => clearTimeout(timer));
  return flush;
}

module.exports = { DEFAULT_SIZE, MIN_SIZE, restoreWindow, trackWindow, canPositionWindow };
