const test = require('node:test'); const assert = require('node:assert');
const { withSshDefaults } = require('../src/connections');
test('host comes from the server address, user defaults, own key used when present', () => {
  const c = withSshDefaults({ baseUrl: 'http://10.0.0.61:8642' }, () => true, '/h');
  assert.equal(c.sshHost, '10.0.0.61'); assert.equal(c.sshUser, 'hermes'); assert.match(c.sshKey, /id_ed25519_pxdhermes$/);
});
test('explicit settings win; no key file means no key', () => {
  const c = withSshDefaults({ baseUrl: 'http://a:1', sshHost: 'x', sshUser: 'u', sshKey: 'k' }, () => false, '/h');
  assert.deepEqual([c.sshHost, c.sshUser, c.sshKey], ['x', 'u', 'k']);
  assert.equal(withSshDefaults({ baseUrl: 'http://a:1' }, () => false, '/h').sshKey, undefined);
});
test('bad or empty URL leaves host empty', () => {
  assert.equal(withSshDefaults({ baseUrl: 'nonsense' }, () => false).sshHost, undefined);
  assert.equal(withSshDefaults({}, () => false).sshHost, undefined);
});
