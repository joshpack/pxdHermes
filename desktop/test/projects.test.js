'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ProjectStore } = require('../src/project-store');

function storage() {
  const values = new Map();
  return { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k) };
}

test('projects and chat associations persist within a server scope only', () => {
  const local = storage();
  const a = new ProjectStore(local, 'opaque-a');
  const project = a.create('Planning', 'Keep the launch plan focused.');
  a.associate('hermes', 'chat-1', project.id);
  assert.equal(a.projectFor('hermes', 'chat-1').id, project.id);
  assert.equal(new ProjectStore(local, 'opaque-b').list().length, 0);
  assert.equal(new ProjectStore(local, 'opaque-b').projectFor('hermes', 'chat-1'), null);
  assert.equal(new ProjectStore(local, 'opaque-a').projectFor('claude', 'chat-1'), null);
});

test('editing notes and deleting or ungrouping associations does not alter chat history', () => {
  const store = new ProjectStore(storage(), 'scope');
  const p = store.create('Research', 'Initial note');
  store.update(p.id, { name: 'Research 2', notes: 'Edited note' });
  store.associate('hermes', 'chat-1', p.id);
  assert.equal(store.projectFor('hermes', 'chat-1').notes, 'Edited note');
  store.associate('hermes', 'chat-1', null);
  assert.equal(store.projectFor('hermes', 'chat-1'), null);
  assert.equal(store.list()[0].notes, 'Edited note');
});

test('request note builder snapshots only the selected Hermes project instructions', () => {
  const { projectInstructions } = require('../src/project-store');
  const project = { id: 'p1', name: 'Writing', notes: 'Use concise, friendly language.' };
  assert.match(projectInstructions(project), /Use concise, friendly language/);
  assert.equal(projectInstructions(null), '');
});
