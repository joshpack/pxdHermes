const test = require('node:test');
const assert = require('node:assert/strict');
const source = require('node:fs').readFileSync(require.resolve('../src/app.js'), 'utf8');
const ctx = { backend:'hermes', runVisible:()=>true, projectScope:()=>1, textOf:s=>s,
  H:{}, receipt:()=>{}, clearTimeout, setTimeout };
require('node:vm').runInNewContext(source.slice(source.indexOf('const confirmedReceipts'),source.indexOf('function retryFrom')),ctx);
const wrap = '[OUT-OF-BAND USER MESSAGE — test]\nx\n[/OUT-OF-BAND USER MESSAGE]';
test('a quoted wrapper alone is not evidence of a follow-up',()=>{
  assert.equal(ctx.confirmedFollow(wrap, 'chat','call',0), undefined);
});
test('defer confirmation while another steer is in flight',async()=>{
  const q = {text:'x',node:{isConnected:true}};
  const r = {queue:[q],scope:1,sessionId:'chat',callIds:new Set(['call'])};
  ctx.H.call=async()=>{r.steering=true;return {data:[{role:'tool',tool_call_id:'call'}, {role:'user',content:wrap}, {role:'assistant',content:'ok'}]};};
  await ctx.checkReceipts(r,4);
  assert.ok(!q.read);
});
