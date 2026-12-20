'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const primary = { x: 0, y: 24, width: 1920, height: 1056 };
const left = { x: -1600, y: 0, width: 1600, height: 900 };
const normal = { x: -1450, y: 105, width: 1020, height: 690 };

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxdh-placement-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'window-placement.json');
}

function placement() { return require('../src/window-placement'); }

test('moving or resizing persists normal bounds without waiting for quit', async (t) => {
  const { trackWindow, restoreWindow } = placement();
  const file = profile(t);
  const win = new EventEmitter();
  win.getNormalBounds = () => normal;
  trackWindow(win, file, { delay: 1 });
  win.emit('move');
  win.emit('resize');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(restoreWindow(file, [primary, left]), normal);
});

test('closing during a pending write saves normal bounds immediately', (t) => {
  const { trackWindow, restoreWindow } = placement();
  const file = profile(t);
  const win = new EventEmitter();
  win.getNormalBounds = () => normal;
  trackWindow(win, file);
  win.emit('resize');
  win.emit('close');
  assert.deepEqual(restoreWindow(file, [primary, left]), normal);
});

test('a disconnected monitor falls back to centered startup with the saved size', (t) => {
  const file = profile(t);
  fs.writeFileSync(file, JSON.stringify(normal));
  assert.deepEqual(placement().restoreWindow(file, [primary]), { width: 1020, height: 690 });
});

test('a smaller work area clamps dimensions and keeps a partly visible window reachable', (t) => {
  const file = profile(t);
  fs.writeFileSync(file, JSON.stringify({ x: 650, y: 550, width: 1200, height: 900 }));
  assert.deepEqual(placement().restoreWindow(file, [{ x: 0, y: 24, width: 1024, height: 744 }]),
    { x: 0, y: 24, width: 1024, height: 744 });
});

test('saved bounds fit even when the display is smaller than the usual minimum', (t) => {
  const file = profile(t);
  fs.writeFileSync(file, JSON.stringify({ x: 20, y: 30, width: 1200, height: 900 }));
  assert.deepEqual(placement().restoreWindow(file, [{ x: 0, y: 24, width: 800, height: 450 }]),
    { x: 0, y: 24, width: 800, height: 450 });
});

test('the last Ozone switch before the argument separator wins', () => {
  const { ozoneArguments } = placement();
  assert.deepEqual(ozoneArguments(['app', '--ozone-platform=x11', '-ozone-platform=wayland', '-display=:9', '--', '--ozone-platform=x11']), {
    ozone: 'wayland', display: ':9', x11Args: ['app', '--ozone-platform=x11', '-ozone-platform=wayland', '-display=:9', '--ozone-platform=x11', '--', '--ozone-platform=x11'],
  });
});

test('an explicit display overrides the environment and an empty switch does not', () => {
  const { ozoneArguments } = placement();
  assert.equal(ozoneArguments(['--display=:9'], {}).display, ':9');
  assert.equal(ozoneArguments(['--display='], { DISPLAY: ':0' }).display, ':0');
});

test('missing, corrupt and implausible state falls back to defaults', (t) => {
  const file = profile(t);
  const { restoreWindow, DEFAULT_SIZE } = placement();
  assert.deepEqual(restoreWindow(file, [primary]), DEFAULT_SIZE);
  for (const content of ['{', 'null', '{}', '{"x":0,"y":0,"width":-1,"height":900}', '{"x":0,"y":0,"width":"1020","height":690}']) {
    fs.writeFileSync(file, content);
    assert.deepEqual(restoreWindow(file, [primary]), DEFAULT_SIZE);
  }
});

test('native Wayland uses size without reading or overwriting saved global coordinates', (t) => {
  const { trackWindow, restoreWindow } = placement();
  const file = profile(t);
  fs.writeFileSync(file, JSON.stringify(normal));
  const win = new EventEmitter();
  win.getNormalBounds = () => ({ x: 0, y: 0, width: 1100, height: 700 });
  trackWindow(win, file, { canPosition: false });
  win.emit('close');
  assert.deepEqual(restoreWindow(file, [primary, left], false), { width: 1100, height: 700 });
  assert.deepEqual(restoreWindow(file, [primary, left]), { ...normal, width: 1100, height: 700 });
});

test('choose XWayland only when available and no explicit backend was chosen', () => {
  const { windowBackend } = placement();
  const env = { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' };
  assert.deepEqual(windowBackend('linux', env, ''), { forceX11: true, canPosition: false });
  assert.deepEqual(windowBackend('linux', { WAYLAND_DISPLAY: 'wayland-0' }, ''), { forceX11: false, canPosition: false });
  assert.deepEqual(windowBackend('linux', env, 'wayland'), { forceX11: false, canPosition: false });
  assert.deepEqual(windowBackend('linux', env, 'x11'), { forceX11: false, canPosition: true });
  assert.deepEqual(windowBackend('linux', { XDG_SESSION_TYPE: 'wayland' }, ''), { forceX11: false, canPosition: false });
  assert.deepEqual(windowBackend('win32', env, ''), { forceX11: false, canPosition: true });
});
