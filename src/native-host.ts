// Chrome starts one short-lived process per sendNativeMessage. Never use the MCP transport here.
import { endianness } from 'node:os';
import { loadConfig } from './config.js';

async function pair(): Promise<void> {
  const [path, allowed, caller] = process.argv.slice(2);
  if (!path || !/^chrome-extension:\/\/[a-p]{32}$/.test(allowed ?? '') ||
      (caller !== allowed && caller !== `${allowed}/`) || process.stdout.isTTY) throw Error();
  const le = endianness() === 'LE';
  let input = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    if (input.length + chunk.length > 1028) throw Error();
    input = Buffer.concat([input, chunk]);
    if (input.length < 4) continue;
    const size = le ? input.readUInt32LE() : input.readUInt32BE();
    if (!size || size > 1024 || input.length > size + 4) throw Error();
    if (input.length < size + 4) continue;
    const request: unknown = JSON.parse(input.subarray(4).toString('utf8'));
    if (!request || typeof request !== 'object' || Object.keys(request).length !== 2 ||
      !('v' in request) || request.v !== 1 || !('type' in request) || request.type !== 'pair') throw Error();
    const config = await loadConfig(path);
    if (!config) throw Error();
    const body = Buffer.from(JSON.stringify({ v: 1, type: 'paired', ...config }));
    const header = Buffer.alloc(4);
    if (le) header.writeUInt32LE(body.length); else header.writeUInt32BE(body.length);
    process.stdout.write(Buffer.concat([header,body]));
    return;
  }
  throw Error();
}

const deadline = setTimeout(() => process.exit(1), 5000);
try { await pair(); }
catch { process.exitCode = 1; }
finally { clearTimeout(deadline); }
