import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configPath } from './config.js';
import { extensionOrigin } from './identity.js';

const host = 'com.keeporganizedai.pairing';
const browsers = {
  chrome: { linux: 'google-chrome', mac: 'Google/Chrome', registry: 'Google\\Chrome' },
  edge: { linux: 'microsoft-edge', mac: 'Microsoft Edge', registry: 'Microsoft\\Edge' },
  brave: { linux: 'BraveSoftware/Brave-Browser', mac: 'BraveSoftware/Brave-Browser', registry: 'BraveSoftware\\Brave-Browser' },
  chromium: { linux: 'chromium', mac: 'Chromium', registry: 'Chromium' },
};
export type Browser = keyof typeof browsers;
export function isBrowser(value: string): value is Browser { return Object.hasOwn(browsers, value); }

async function replace(path: string, contents: string, mode: number): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, contents, { mode, flag: 'wx' });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

export async function registerNative(browser: Browser): Promise<void> {
  const origin = extensionOrigin();
  const platform = process.platform;
  if (!['linux','darwin','win32'].includes(platform)) throw Error('Native pairing is unavailable on this platform.');
  const dir = join(dirname(configPath), 'native', browser);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const windows = platform === 'win32';
  const launcher = join(dir, windows ? 'pair.cmd' : 'pair');
  const argv = [process.execPath, fileURLToPath(new URL('./native-host.js', import.meta.url)), configPath, origin];
  // Fixed installation paths; Chrome supplies only its allowlisted caller origin.
  const shQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const cmdQuote = (s: string) => `"${s.replaceAll('%','%%')}"`;
  await replace(launcher, windows
    ? `@echo off\r\nsetlocal DisableDelayedExpansion\r\n${argv.map(cmdQuote).join(' ')} "%~1"\r\n`
    : `#!/bin/sh\nexec ${argv.map(shQuote).join(' ')} "$1"\n`, 0o700);

  const product = browsers[browser];
  const userData = process.env.KEEPORGANIZEDAI_BROWSER_DATA_DIR || (platform === 'darwin'
    ? join(homedir(),'Library','Application Support',product.mac)
    : join(process.env.XDG_CONFIG_HOME || join(homedir(),'.config'),product.linux));
  const manifestDir = windows ? dir : resolve(userData,'NativeMessagingHosts');
  await mkdir(manifestDir,{recursive:true,mode:0o700});
  const path = join(manifestDir,`${host}.json`);
  await replace(path, JSON.stringify({
    name: host, description: 'Pair this profile with KeepOrganizedAI MCP', type: 'stdio',
    path: launcher, allowed_origins: [`${origin}/`],
  }, null, 2) + '\n', 0o600);
  if (windows) {
    const reg = join(process.env.SystemRoot || 'C:\\Windows','System32','reg.exe');
    execFileSync(reg,['add',`HKCU\\Software\\${product.registry}\\NativeMessagingHosts\\${host}`,
      '/ve','/t','REG_SZ','/d',path,'/f'], {stdio:'ignore',windowsHide:true});
  }
}
