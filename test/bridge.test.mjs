import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { WebSocket } from 'ws';
import { Bridge } from '../dist/bridge.js';
import { transcript } from '../dist/protocol.js';

test('only the paired peer can answer; disconnect leaves a dispatched write ambiguous', async (t) => {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const config = { secret: randomBytes(32).toString('hex'), port };
  const bridge = new Bridge();
  await bridge.start(config);
  t.after(() => bridge.close());
  await assert.rejects(new Bridge().start(config), /Cannot listen/);
  const connect = (origin = 'chrome-extension://ejcmcpeohpjbipdfhpmfohpdefgbdfpl') =>
    new WebSocket(`ws://127.0.0.1:${port}`, { origin });
  await once(connect('https://example.org'), 'error');
  let oldProof;
  const handshake = async (wrong = false) => {
    const ws = connect();
    await once(ws, 'open');
    const client = randomBytes(32).toString('hex');
    ws.send(JSON.stringify({ v: 1, type: 'hello', client }));
    const challenge = JSON.parse((await once(ws, 'message'))[0]);
    const proof = (role) =>
      createHmac('sha256', Buffer.from(config.secret, 'hex'))
        .update(transcript(role, client, challenge.server))
        .digest('hex');
    assert.equal(challenge.proof, proof('server'));
    const good = proof('extension');
    ws.send(
      JSON.stringify({
        v: 1,
        type: 'proof',
        proof: wrong ? (oldProof ?? challenge.proof) : good,
        writes: true,
      })
    );
    oldProof = good;
    if (wrong) await once(ws, 'close');
    else assert.equal(JSON.parse((await once(ws, 'message'))[0]).type, 'ready');
    return ws;
  };
  await handshake(true);
  await handshake(true); // Previously valid proof with a fresh server challenge.
  assert.equal(bridge.status.connected, false);
  const ws = await handshake();
  await once(connect(), 'error');
  ws.on('message', (raw) => {
    const f = JSON.parse(raw);
    if (f.method === 'create_folder') return ws.terminate();
    ws.send(JSON.stringify({ v: 1, type: 'result', id: f.id, result: { id: f.params.id } }));
  });
  const results = await Promise.all(['1', '2'].map((id) => bridge.request('get_bookmark', { id })));
  assert.deepEqual(results, [{ id: '1' }, { id: '2' }]);
  await assert.rejects(bridge.request('create_folder', { title: 'test', parentId: '1' }), {
    code: 'OUTCOME_UNKNOWN',
  });
  const next = await handshake();
  next.send('bad frame');
  await once(next, 'close');
  const big = await handshake();
  big.send('x'.repeat(256 * 1024 + 1));
  await once(big, 'close');
});
