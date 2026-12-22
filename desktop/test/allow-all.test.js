'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { autoChoice, isOn, setOn, KEY } = require('../src/allow-all');

const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };

test('auto answer prefers this chat, then once, and never always or deny', () => {
  assert.equal(autoChoice(['once', 'session', 'always', 'deny']), 'session');
  assert.equal(autoChoice(['once', 'always', 'deny']), 'once');
  assert.equal(autoChoice(['always', 'deny']), null);
  assert.equal(autoChoice(['deny']), null);
  assert.equal(autoChoice(undefined), 'once');
  assert.equal(autoChoice([]), 'once');
});

test('the switch is remembered per chat', () => {
  const s = memory();
  assert.equal(isOn(s, 'a'), false);
  setOn(s, 'a', true);
  assert.equal(isOn(s, 'a'), true);
  assert.equal(isOn(s, 'b'), false);
  setOn(s, 'a', false);
  assert.equal(isOn(s, 'a'), false);
  assert.equal(s.m.size, 0);
});

test('no chat id means off and nothing is stored', () => {
  const s = memory();
  setOn(s, null, true);
  assert.equal(s.m.size, 0);
  assert.equal(isOn(s, null), false);
  assert.ok(KEY.startsWith('pxdh.'));
});

test('unavailable storage never throws', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.equal(isOn(broken, 'a'), false);
  assert.doesNotThrow(() => setOn(broken, 'a', true));
  assert.doesNotThrow(() => setOn(broken, 'a', false));
});
