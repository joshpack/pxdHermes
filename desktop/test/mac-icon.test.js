const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
test('Mac logo has a solid black tile and preserves the white mark', () => {
  const file = require('../package.json').build.mac.icon || 'build/icon.png';
  const {data,width,height} = require('pngjs').PNG.sync.read(fs.readFileSync(path.join(__dirname,'..',file)));
  assert.equal(width,1024); assert.equal(height,width);
  assert.deepEqual([...data.subarray(0,4)],[0,0,0,255]);
  let white=0;
  for(let i=0;i<data.length;i+=4){assert.equal(data[i+3],255); if(data[i]>245 && data[i+1]>245 && data[i+2]>245) white++;}
  assert.ok(white>10000);
});
