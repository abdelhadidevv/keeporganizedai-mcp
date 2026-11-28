import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Config } from './config.js';
import { extensionOrigin } from './identity.js';
import {
  decode,
  Fault,
  hex,
  MAX_BYTES,
  methods,
  mayRequestApproval,
  readOnly,
  transcript,
  type Method,
} from './protocol.js';

export interface ApprovalTicket {
  approvalId: string;
  hash: string;
  summary: string;
  method: Method;
  expiresAt: number;
}
interface Pending {
  method: Method;
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Fault) => void;
  timer: NodeJS.Timeout;
  promise: Promise<Record<string, unknown>>;
  notify?: (ticket: ApprovalTicket) => void;
}
interface Approval extends ApprovalTicket {
  operation: Promise<Record<string, unknown>>;
  timer: NodeJS.Timeout;
}
export class Bridge {
  private listener?: WebSocketServer;
  private peer?: WebSocket;
  private writes = false;
  private pending = new Map<string, Pending>();
  private approvals = new Map<string, Approval>();
  get status() {
    return {
      connected: !!this.peer,
      protocolVersion: this.peer ? 1 : null,
      capabilities: this.peer ? methods.filter((m) => this.writes || readOnly.has(m)) : [],
    };
  }
  async start(config: Config): Promise<void> {
    const origin = extensionOrigin();
    let attempts: number[] = [];
    const listener = new WebSocketServer({
      host: '127.0.0.1',
      port: config.port,
      maxPayload: MAX_BYTES,
      perMessageDeflate: false,
      verifyClient: (info: { origin: string; req: IncomingMessage }) => {
        attempts = attempts.filter((t) => Date.now() - t < 60_000);
        if (
          info.origin !== origin ||
          info.req.url !== '/' ||
          this.peer ||
          attempts.length >= 30 ||
          listener.clients.size >= 4
        )
          return false;
        attempts.push(Date.now());
        return true;
      },
    });
    this.listener = listener;
    listener.on('connection', (socket) => {
      let stage: 'hello' | 'proof' | 'ready' = 'hello';
      let expected = Buffer.alloc(0);
      let last = Date.now();
      let count = 0;
      let windowStart = last;
      const authTimeout = setTimeout(() => socket.terminate(), 5000);
      const idle = setInterval(() => {
        if (Date.now() - last > 50_000) socket.terminate();
      }, 10_000);
      socket.on('error', () => socket.terminate());
      socket.on('close', () => {
        clearTimeout(authTimeout);
        clearInterval(idle);
        if (this.peer !== socket) return;
        this.peer = undefined;
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          this.clearApproval(id);
          this.pending.delete(id);
          p.reject(new Fault(readOnly.has(p.method) ? 'NOT_CONNECTED' : 'OUTCOME_UNKNOWN'));
        }
      });
      socket.on('message', (raw, binary) => {
        try {
          if (binary) throw Error();
          if (Date.now() - windowStart > 1000) {
            count = 0;
            windowStart = Date.now();
          }
          if (++count > 60) throw Error();
          const f = decode(raw.toString());
          last = Date.now();
          if (stage === 'hello' && f.type === 'hello') {
            const server = randomBytes(32).toString('hex');
            const proof = (role: 'server' | 'extension') =>
              createHmac('sha256', Buffer.from(config.secret, 'hex'))
                .update(transcript(role, f.client, server))
                .digest('hex');
            expected = Buffer.from(proof('extension'), 'hex');
            stage = 'proof';
            socket.send(
              JSON.stringify({ v: 1, type: 'challenge', server, proof: proof('server') })
            );
          } else if (
            stage === 'proof' &&
            f.type === 'proof' &&
            !this.peer &&
            timingSafeEqual(expected, Buffer.from(f.proof, 'hex'))
          ) {
            stage = 'ready';
            this.peer = socket;
            this.writes = f.writes;
            clearTimeout(authTimeout);
            socket.send('{"v":1,"type":"ready"}');
          } else if (stage === 'ready' && f.type === 'heartbeat') {
            socket.send('{"v":1,"type":"heartbeat"}');
          } else if (stage === 'ready' && f.type === 'approval_request') {
            const p = this.pending.get(f.id);
            if (
              !p ||
              !mayRequestApproval.has(p.method) ||
              !hex.safeParse(f.hash).success ||
              !f.summary.trim() ||
              this.approvals.has(f.id)
            ) throw Error();
            const expiresAt = Date.now() + 60_000;
            const timer = setTimeout(() => this.approvals.delete(f.id), 60_000);
            const ticket: ApprovalTicket = {
              approvalId: f.id,
              hash: f.hash,
              summary: f.summary,
              method: p.method,
              expiresAt,
            };
            this.approvals.set(f.id, { ...ticket, operation: p.promise, timer });
            p.notify?.(ticket);
          } else if (stage === 'ready' && (f.type === 'result' || f.type === 'error')) {
            const p = this.pending.get(f.id);
            if (!p) return; // Late reply to an expired request.
            clearTimeout(p.timer);
            this.clearApproval(f.id);
            this.pending.delete(f.id);
            if (f.type === 'error') p.reject(new Fault(f.code, f.message));
            else p.resolve(f.result);
          } else throw Error();
        } catch {
          socket.terminate();
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      listener.once('listening', resolve);
      listener.on('error', () =>
        reject(
          Error(
            `Cannot listen on 127.0.0.1:${config.port}. Stop the other MCP process or configure a different port.`
          )
        )
      );
    });
  }
  request(method: Method, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.dispatch(method, params).promise;
  }
  requestWithApproval(
    method: Method,
    params: Record<string, unknown>
  ): { approval: Promise<ApprovalTicket>; result: Promise<Record<string, unknown>> } {
    let notify: ((ticket: ApprovalTicket) => void) | undefined;
    let fail: ((error: Fault) => void) | undefined;
    const approval = new Promise<ApprovalTicket>((resolve, reject) => {
      notify = resolve;
      fail = reject;
    });
    const result = this.dispatch(method, params, notify).promise;
    result.then(
      () => fail?.(new Fault('CONFLICT', 'Operation finished without an approval request.')),
      (error) => fail?.(error instanceof Fault ? error : new Fault('INTERNAL_ERROR'))
    );
    return { approval, result };
  }
  async decide(
    approvalId: string,
    hash: string,
    approved: boolean
  ): Promise<Record<string, unknown>> {
    const ticket = this.approvals.get(approvalId);
    if (!ticket || ticket.hash !== hash)
      throw new Fault('CONFLICT', 'Approval expired or does not match this operation.');
    clearTimeout(ticket.timer);
    this.approvals.delete(approvalId);
    const socket = this.peer;
    if (!socket || socket.readyState !== WebSocket.OPEN) throw new Fault('NOT_CONNECTED');
    try {
      await new Promise<void>((resolve, reject) => {
        socket.send(
          JSON.stringify({ v: 1, type: 'approval_decision', id: approvalId, hash, approved }),
          (error) => (error ? reject(new Fault('NOT_CONNECTED')) : resolve())
        );
      });
    } catch (error) {
      this.pending.get(approvalId)?.reject(
        error instanceof Fault ? error : new Fault('NOT_CONNECTED')
      );
      throw error;
    }
    return ticket.operation;
  }
  private dispatch(
    method: Method,
    params: Record<string, unknown>,
    notify?: (ticket: ApprovalTicket) => void
  ): { id: string; promise: Promise<Record<string, unknown>> } {
    const socket = this.peer;
    if (!socket || socket.readyState !== WebSocket.OPEN) throw new Fault('NOT_CONNECTED');
    if (this.pending.size >= 16) throw new Fault('CONFLICT', 'Too many pending requests.');
    const id = randomUUID();
    let resolve!: (result: Record<string, unknown>) => void;
    let reject!: (error: Fault) => void;
    const promise = new Promise<Record<string, unknown>>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const timer = setTimeout(() => {
      this.pending.delete(id);
      this.clearApproval(id);
      reject(new Fault(readOnly.has(method) ? 'TIMEOUT' : 'OUTCOME_UNKNOWN'));
    }, mayRequestApproval.has(method) ? 90_000 : 15_000);
    this.pending.set(id, { method, resolve, reject, timer, promise, notify });
    socket.send(JSON.stringify({ v: 1, type: 'request', id, method, params }), (error) => {
      if (error) socket.terminate();
    });
    return { id, promise };
  }
  private clearApproval(id: string): void {
    const approval = this.approvals.get(id);
    if (!approval) return;
    clearTimeout(approval.timer);
    this.approvals.delete(id);
  }
  close(): void {
    for (const approval of this.approvals.values()) clearTimeout(approval.timer);
    this.approvals.clear();
    for (const socket of this.listener?.clients ?? []) socket.terminate();
    this.listener?.close();
  }
}
