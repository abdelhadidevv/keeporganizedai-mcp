import { constants } from 'node:fs';
import { open, mkdir, rename, lstat } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { z } from 'zod';
import { hex, portSchema } from './protocol.js';

export const configPath = resolve(
  process.env.KEEPORGANIZEDAI_CONFIG_DIR || join(homedir(), '.keeporganizedai'),
  'mcp.json'
);
const schema = z.strictObject({ secret: hex, port: portSchema });
export type Config = z.infer<typeof schema>;
export async function loadConfig(path = configPath): Promise<Config | undefined> {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const st = await file.stat();
    if (!st.isFile() || st.size > 4096 || (process.platform !== 'win32' && st.mode & 0o077))
      throw Error();
    return schema.parse(JSON.parse(await file.readFile('utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw Error('Cannot read private mcp.json. Check its format and file permissions.');
  } finally {
    await file?.close();
  }
}
export async function setup(rotate: boolean): Promise<void> {
  const dir = dirname(configPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.platform !== 'win32' && stat.mode & 0o077)) {
    throw Error('Use a private config directory (mode 0700).');
  }
  const existing = await loadConfig();
  if (!existing || rotate) {
    const path = existing ? join(dir, `.rotate-${randomUUID()}`) : configPath;
    const fd = await open(path, 'wx', 0o600);
    try {
      await fd.writeFile(
        JSON.stringify({ port: existing?.port ?? 43127, secret: randomBytes(32).toString('hex') }) +
          '\n'
      );
    } finally {
      await fd.close();
    }
    if (existing) await rename(path, configPath);
  }
}
