import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { endianness, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const origin = 'chrome-extension://ejcmcpeohpjbipdfhpmfohpdefgbdfpl';
const header = (size) => {
  const b = Buffer.alloc(4);
  if (endianness() === 'LE') b.writeUInt32LE(size); else b.writeUInt32BE(size);
  return b;
};
const frame = (obj) => {
  const b = Buffer.from(JSON.stringify(obj));
  return Buffer.concat([header(b.length),b]);
};

test('registered host only answers one bounded pair request from the selected extension', {
  skip: process.platform === 'win32' && 'Avoid writing real HKCU registrations in automated tests',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),"koa pairing '"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const profile = join(dir,'browser');
  const env = {...process.env, NODE_ENV:'test', KEEPORGANIZEDAI_CONFIG_DIR:dir, KEEPORGANIZEDAI_BROWSER_DATA_DIR:profile};
  const cli = fileURLToPath(new URL('../dist/index.js',import.meta.url));
  const setup = spawnSync(process.execPath,[cli,'setup'],{env});
  assert.equal(setup.status,0);
  const manifest = JSON.parse(await readFile(join(profile,'NativeMessagingHosts','com.keeporganizedai.pairing.json')));
  assert.deepEqual(manifest.allowed_origins,[`${origin}/`]);
  const run = (from,input) => spawnSync(manifest.path,[from],{env:{},input,timeout:5000});
  const valid = frame({v:1,type:'pair'});
  for (const [from,request] of [
    ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/',valid],
    [origin,frame({v:1,type:'pair',writes:true})], [origin,header(65536)], [origin,valid.subarray(0,8)],
  ]) {
    const denied = run(from,request);
    assert.notEqual(denied.status,0); assert.equal(denied.stdout.length,0);
  }
  const read = () => {
    const response = run(`${origin}/`,valid);
    assert.equal(response.status,0);
    const body = response.stdout.subarray(4);
    assert.ok(response.stdout.subarray(0,4).equals(header(body.length)));
    return JSON.parse(body);
  };
  const first = read();
  assert.equal(first.type,'paired'); assert.equal(first.port,43127);
  assert.ok(first.secret === JSON.parse(await readFile(join(dir,'mcp.json'))).secret);
  assert.equal(spawnSync(process.execPath,[cli,'rotate'],{env}).status,0);
  assert.ok(first.secret !== read().secret);
});
