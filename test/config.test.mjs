import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('setup is private and repeatable, and only explicit rotation replaces a credential', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'koa-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'mcp.json');
  async function run(cmd) {
    const result = spawnSync(
      process.execPath,
      process.platform === 'win32' && cmd === 'setup'
        ? ['--input-type=module','-e',`await (await import(${JSON.stringify(new URL('../dist/config.js',import.meta.url).href)})).setup(false)`]
        : [fileURLToPath(new URL('../dist/index.js', import.meta.url)), cmd],
      {
        env: { ...process.env, KEEPORGANIZEDAI_CONFIG_DIR: dir, KEEPORGANIZEDAI_BROWSER_DATA_DIR: dir },
        encoding: 'utf8',
        timeout: 5000,
      }
    );
    assert.equal(result.status, 0);
    const { secret } = JSON.parse(await readFile(path));
    assert.match(secret, /^[a-f0-9]{64}$/);
    assert.equal(result.stdout, '');
    assert.ok(!result.stderr.includes(secret));
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
    return secret;
  }
  const first = await run('setup');
  assert.ok(first === (await run('setup')));
  assert.ok(first !== (await run('rotate')));
});
