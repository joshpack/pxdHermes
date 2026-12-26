'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));

test('mac build targets Apple Silicon and provides a local unsigned build command', () => {
  assert.equal(pkg.scripts['dist:mac'], 'electron-builder --mac dmg zip --arm64 --publish never');
  assert.deepEqual(pkg.build.mac.target, ['dmg', 'zip']);
  assert.equal(pkg.build.mac.identity, '-');
  assert.equal(pkg.build.mac.hardenedRuntime, false);
  assert.equal(pkg.build.mac.artifactName, 'pxd-Hermes-${version}-${arch}.${ext}');
});

test('main process supports native macOS window controls and close-to-dock lifecycle', () => {
  const source = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  assert.ok(source.includes("frame: process.platform === 'darwin'"));
  assert.ok(source.includes("role: 'editMenu'"));
  const preload = fs.readFileSync(path.join(root, 'src/preload.js'), 'utf8');
  assert.ok(preload.includes('windowClose') && preload.includes('paddingLeft'));
  assert.match(source, /titleBarStyle:\s*'hiddenInset'/);
  assert.match(source, /trafficLightPosition:\s*\{\s*x:\s*12,\s*y:\s*12\s*\}/);
  assert.match(source, /if\s*\(process\.platform\s*===\s*'darwin'\)\s*\{\s*app\.on\('activate'/);
  assert.match(source, /process\.platform\s*!==\s*'darwin'\s*\)\s*app\.quit\(\)/);
});
