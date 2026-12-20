'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installContextMenu } = require('../src/context-menu');

const win = { webContents: new EventEmitter() };
let opened;
const Menu = { buildFromTemplate: (items) => ({ popup: (opts) => { opened = { items, opts }; } }) };
installContextMenu(win, Menu);
const rightClick = (params) => {
  opened = null;
  win.webContents.emit('context-menu', {}, params);
  return opened;
};
const roles = ({ items }) => items.map((item) => [item.role, item.enabled]);
assert.deepEqual(roles(rightClick({ selectionText: 'reply text', editFlags: { canCopy: true } })), [['copy', true]]);
const inputMenu = rightClick({ isEditable: true, editFlags: { canCopy: false, canPaste: true } });
assert.deepEqual(roles(inputMenu), [['copy', false], ['paste', true]]);
assert.equal(inputMenu.opts.window, win);
assert.deepEqual(roles(rightClick({ isEditable: true, editFlags: { canCopy: true, canPaste: false } })), [['copy', true], ['paste', false]]);
assert.equal(rightClick({ selectionText: '', editFlags: {} }), null);
console.log('Context menu: selected chat text and editable input use native clipboard roles');
