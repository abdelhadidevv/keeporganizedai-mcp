import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { WebSocket } from 'ws';
import { Bridge } from '../dist/bridge.js';
import { transcript } from '../dist/protocol.js';

const origin = 'chrome-extension://ejcmcpeohpjbipdfhpmfohpdefgbdfpl';
async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}
async function pairedExtension(config, port, onFrame) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin });
  await once(ws, 'open');
  const client = randomBytes(32).toString('hex');
  ws.send(JSON.stringify({ v: 1, type: 'hello', client }));
  const challenge = JSON.parse((await once(ws, 'message'))[0]);
  const proof = (role) =>
    createHmac('sha256', Buffer.from(config.secret, 'hex'))
      .update(transcript(role, client, challenge.server))
      .digest('hex');
  ws.send(JSON.stringify({ v: 1, type: 'proof', proof: proof('extension'), writes: true }));
  assert.equal(JSON.parse((await once(ws, 'message'))[0]).type, 'ready');
  ws.on('message', (raw) => onFrame(ws, JSON.parse(raw)));
  return ws;
}

test(
  'approval tickets are hash-bound, single-use and reach the paired extension',
  { timeout: 10000 },
  async (t) => {
    const port = await freePort();
    const config = { secret: randomBytes(32).toString('hex'), port };
    const bridge = new Bridge();
    await bridge.start(config);
    t.after(() => bridge.close());
    const responders = new Map();
    let seen;
    const ws = await pairedExtension(config, port, (socket, f) => {
      if (f.type === 'request' && f.method === 'delete_bookmark') {
        socket.send(JSON.stringify({
          v: 1,
          type: 'approval_request',
          id: f.id,
          hash: 'a'.repeat(64),
          summary: 'Delete one bookmark.',
        }));
        responders.set(f.id, (approved) => socket.send(JSON.stringify(approved
          ? { v: 1, type: 'result', id: f.id, result: { completed: 1 } }
          : { v: 1, type: 'error', id: f.id, code: 'USER_DENIED', message: 'USER_DENIED' })));
      } else if (f.type === 'approval_decision') {
        seen = { hash: f.hash, approved: f.approved };
        responders.get(f.id)?.(f.approved);
        responders.delete(f.id);
      }
    });
    t.after(() => ws.terminate());

    const first = bridge.requestWithApproval('delete_bookmark', { id: '11' });
    const ticket = await first.approval;
    assert.equal(ticket.hash, 'a'.repeat(64));
    assert.equal(ticket.summary, 'Delete one bookmark.');
    await assert.rejects(bridge.decide(ticket.approvalId, 'b'.repeat(64), true), {
      code: 'CONFLICT',
    });
    assert.equal(seen, undefined);
    await assert.rejects(bridge.decide(ticket.approvalId, ticket.hash, false), {
      code: 'USER_DENIED',
    });
    assert.deepEqual(seen, { hash: 'a'.repeat(64), approved: false });

    const second = bridge.requestWithApproval('delete_bookmark', { id: '12' });
    const next = await second.approval;
    assert.deepEqual(await bridge.decide(next.approvalId, next.hash, true), { completed: 1 });
    assert.deepEqual(seen, { hash: 'a'.repeat(64), approved: true });
    await assert.rejects(bridge.decide(next.approvalId, next.hash, true), { code: 'CONFLICT' });
  }
);
