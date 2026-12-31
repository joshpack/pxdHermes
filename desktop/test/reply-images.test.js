const { test } = require('node:test');
const assert = require('node:assert/strict');
const { replyImage, mediaScope } = require('../src/reply-image');
test('only shared raster basenames go to the fixed reader', async () => {
  const calls = [];
  const run = async (...a) => { calls.push(a); return 'data:image/png;base64,YQ=='; };
  const cfg = { sshHost: 'example.test' };
  for (const bad of ['../a.png','x.png;id','x.svg','-a.png','x.jpg\n','a/b.jpg','a b.png'])
    await assert.rejects(replyImage(cfg, bad, run, mediaScope(cfg)));
  await assert.rejects(replyImage(cfg, 'qr.png', run, mediaScope({ sshHost: 'other' })), /connection/);
  assert.equal(calls.length, 0);
  assert.equal(await replyImage(cfg, 'qr.png', run, mediaScope(cfg)), 'data:image/png;base64,YQ==');
  assert.equal(calls[0][1], '~/.local/bin/pxd-reply-image qr.png');
  await assert.rejects(replyImage(cfg, 'qr.png', async () => 'file:///private', mediaScope(cfg)));
});
