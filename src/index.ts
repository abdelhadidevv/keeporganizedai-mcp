#!/usr/bin/env node
import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';
import { Bridge } from './bridge.js';
import { configPath, loadConfig, setup } from './config.js';
import { isBrowser, registerNative } from './register-native.js';

async function serve(): Promise<void> {
  const bridge = new Bridge();
  const server = createServer(bridge);
  const config = await loadConfig();
  let watcher: ReturnType<typeof watch> | undefined;
  if (config) {
    await bridge.start(config);
    watcher = watch(dirname(configPath), (_event, name) => {
      if (!name || name === basename(configPath)) bridge.close();
    });
  }
  const shutdown = () => {
    watcher?.close();
    bridge.close();
    void server.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.stdin.once('end', shutdown);
  try {
    await server.connect(new StdioServerTransport());
  } catch (error) {
    shutdown();
    throw error;
  }
}

const args = process.argv.slice(2);
const browser = args[1] ?? 'chrome';
try {
  if (!args.length) await serve();
  else if (args[0] === 'setup' && args.length <= 2 && isBrowser(browser)) {
    await setup(false);
    await registerNative(browser);
    console.error(`Pairing helper registered for ${browser}. Open the extension and click “Pair this profile”.`);
  } else if (args.length === 1 && args[0] === 'rotate') {
    await setup(true);
    console.error('Credential rotated. Reconnect the MCP server, then click “Pair this profile” again.');
  } else throw Error('Usage: keeporganizedai-mcp [setup [chrome|edge|brave|chromium]|rotate]');
} catch (error) {
  // Only explicitly public diagnostics; never print arbitrary config/parser errors.
  const message = error instanceof Error ? error.message : '';
  console.error(
    /^(Cannot listen on 127\.0\.0\.1:|Usage: keeporganizedai-mcp|Cannot read private|Use a private config|Invalid development extension ID)/.test(
      message
    )
      ? message
      : 'KeepOrganizedAI could not start. Check config permissions and the configured port.'
  );
  process.exitCode = 1;
}
