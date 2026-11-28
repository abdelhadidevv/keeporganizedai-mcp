// Linux packaged-worker smoke test. Both the copied extension and profile are disposable.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, cp, appendFile, readFile, writeFile, rm, mkdir, readdir, rename } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const executable = process.env.CHROMIUM_BINARY;
if (!executable)
  throw Error('Set CHROMIUM_BINARY to a Chromium build that supports --load-extension.');
const dir = await mkdtemp(join(tmpdir(), 'koa-mcp-smoke-'));
const extension = join(dir, 'extension');
const configDir = join(dir, 'config');
const brand = execFileSync(executable, ['--version'], {encoding:'utf8'});
const product = /Brave/i.test(brand) ? 'BraveSoftware/Brave-Browser' : /Chromium/i.test(brand) ? 'chromium' : /for Testing/i.test(brand) ? 'google-chrome-for-testing' : 'google-chrome';
const profile = join(dir, '.config', product);
const downloads = join(dir, 'Downloads');
const backups = join(downloads, 'KeepOrganizedAI', 'Backups');
const extensionId = createHash('sha256')
  .update(extension)
  .digest('hex')
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
const env = {
  ...process.env,
  HOME:dir,
  XDG_CONFIG_HOME:join(dir,'.config'),
  KEEPORGANIZEDAI_CONFIG_DIR: configDir,
  KEEPORGANIZEDAI_BROWSER_DATA_DIR: profile,
  NODE_ENV: 'development',
  KEEPORGANIZEDAI_EXTENSION_ID: extensionId,
};
const cli = resolve('dist/index.js');
const client = new Client({ name: 'packaged-worker-smoke', version: '1.0' });
let writesEnabled = false;
let revokeRequested = false;
const control = createHttpServer((_req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(JSON.stringify({ writes: writesEnabled, revoke: revokeRequested }));
}).listen(0, '127.0.0.1');
await once(control, 'listening');
const controlPort = control.address().port;
let browser;
async function stopBrowser() {
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    const exited = once(browser, 'exit');
    browser.kill('SIGTERM');
    await exited;
  }
}
function startBrowser() {
  browser = spawn(
    executable,
    [
      '--headless=new',
      `--user-data-dir=${profile}`,
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      '--no-first-run',
      '--disable-background-networking',
      '--disable-component-update',
      'about:blank',
    ],
    { stdio: 'ignore', env }
  );
}
const call = (name, args = {}) => client.callTool({ name, arguments: args });
async function ok(name, args = {}) {
  const res = await call(name, args);
  assert.ok(!res.isError, `${name}: ${JSON.stringify(res.structuredContent)}`);
  return res.structuredContent;
}
async function approve(ticket) {
  assert.equal(ticket.status, 'pending_approval');
  return ok('respond_to_pending_approval', {
    approvalId: ticket.approvalId,
    hash: ticket.hash,
    approved: true,
  });
}
async function connected(writes = false) {
  const until = Date.now() + 25000;
  while (Date.now() < until) {
    const status = await ok('get_connection_status');
    if (status.connected && (!writes || status.capabilities.includes('create_folder'))) return;
    await delay(200);
  }
  throw Error('Disposable extension did not pair.');
}
try {
  await mkdir(configDir, { mode: 0o700 });
  await mkdir(join(profile,'Default'), { recursive:true });
  await writeFile(join(profile,'Default','Preferences'),JSON.stringify({
    download:{default_directory:downloads,prompt_for_download:false},
  }));
  await cp('../keeporganizedai-extension/dist', extension, { recursive: true });
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  execFileSync(process.execPath, [cli, 'setup'], { env, stdio: 'pipe' });
  const path = join(configDir, 'mcp.json');
  const config = { ...JSON.parse(await readFile(path, 'utf8')), port };
  await writeFile(path, JSON.stringify(config));
  // Drive the shipped Settings UI so the smoke covers the real pairing controls.
  await appendFile(join(extension, 'index.html'), '<script src="fixture-pair.js"></script>');
  await writeFile(join(extension, 'fixture-pair.js'), `
const byText = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
const drive = async () => {
  try {
    const response = await fetch('http://127.0.0.1:${controlPort}/');
    const state = await response.json();
    if (state.revoke) {
      const revoke = byText('Revoke pairing');
      if (revoke) revoke.click();
      return;
    }
    const settings = byText('Settings');
    if (settings) settings.click();
    const pair = byText('Pair this profile');
    if (pair) pair.click();
    if (state.writes) {
      const writes = document.querySelector('[aria-label="Allow the MCP client to modify bookmarks"]');
      if (writes && writes.getAttribute('aria-pressed') === 'false') writes.click();
    }
  } catch {}
};
const timer = setInterval(() => void drive(), 300);
setTimeout(() => clearInterval(timer), 15000);`);
  await appendFile(
    join(extension, 'background.js'),
    `
(async () => {
  const locked = (await chrome.bookmarks.search({title:'fixture lock'}))[0] ?? await chrome.bookmarks.create({parentId:'1',title:'fixture lock'});
  await chrome.storage.local.set({lockStates:{[locked.id]:'hard'}});
  await chrome.tabs.create({url:chrome.runtime.getURL('index.html')});
})();
chrome.bookmarks.onRemoved.addListener((_id,info) => {
  if (info.node.title === 'fixture approve folder') void chrome.storage.local.set({lockStates:{}});
});`
  );
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli], env }));
  startBrowser();
  await connected();
  assert.equal(
    (await call('create_folder', { parentId: '1', title: 'blocked' })).structuredContent.code,
    'PERMISSION_DENIED'
  );
  // Reproduce the reported revoke-then-repair path through the real Settings UI.
  revokeRequested = true;
  const revoked = Date.now() + 15000;
  while (Date.now() < revoked && (await ok('get_connection_status')).connected) await delay(200);
  assert.equal((await ok('get_connection_status')).connected, false);
  revokeRequested = false;
  await connected();
  writesEnabled = true;
  await stopBrowser();
  startBrowser();
  await connected(true);
  const lock = (await ok('search_bookmarks', { query: 'fixture lock' })).items[0];
  assert.equal(
    (await call('create_folder', { parentId: lock.id, title: 'blocked' })).structuredContent.code,
    'LOCKED_FOLDER'
  );
  const folder = await ok('create_folder', { parentId: '1', title: 'fixture approve folder' });
  const [file] = (await readdir(backups)).filter(name => name.startsWith(`${folder.backupId}-`));
  const before = JSON.parse(await readFile(join(backups,file),'utf8'));
  assert.ok(JSON.stringify(before.bookmarkTree).includes('fixture lock'));
  assert.ok(!JSON.stringify(before.bookmarkTree).includes('fixture approve folder'));
  // A regular file where the backup directory belongs makes a disk save fail.
  await rename(backups, `${backups}-saved`);
  await writeFile(backups, 'blocked');
  assert.ok((await call('update_bookmark',{id:folder.id,title:'must not change'})).isError);
  assert.equal((await ok('get_bookmark',{id:folder.id})).title,'fixture approve folder');
  await rm(backups);
  await rename(`${backups}-saved`,backups);
  const a = await ok('create_bookmark', {
    parentId: folder.id,
    title: 'fixture a',
    url: 'https://example.org/a',
  });
  const b = await ok('create_bookmark', {
    parentId: folder.id,
    title: 'fixture deny',
    url: 'https://example.org/a',
  });
  assert.equal((await ok('find_duplicates', { rootId: folder.id })).items.length, 2);
  assert.equal((await ok('get_locked_folders')).items[0].folderId, lock.id);
  const first = await ok('list_folder', { folderId: folder.id, limit: 1 });
  assert.equal(
    (await ok('list_folder', { folderId: folder.id, limit: 1, cursor: first.nextCursor })).items[0]
      .id,
    b.id
  );
  await ok('update_bookmark', { id: a.id, title: 'fixture approve A' });
  assert.equal(
    (await call('list_folder', { folderId: folder.id, limit: 1, cursor: first.nextCursor }))
      .structuredContent.code,
    'CONFLICT'
  );
  assert.match(
    (await ok('export_bookmarks', { rootId: folder.id, format: 'html' })).content,
    /fixture approve A/
  );
  await ok('move_bookmark', { id: a.id, parentId: '1' });
  const move = await ok('preview_bulk_move', { ids: [a.id], parentId: folder.id });
  assert.equal((await ok('apply_bulk_move', { planId: move.planId })).completed, 1);
  assert.equal(
    (await call('apply_bulk_move', { planId: move.planId })).structuredContent.code,
    'CONFLICT'
  );
  const declinedTicket = await ok('delete_bookmark', { id: b.id });
  assert.equal(declinedTicket.status, 'pending_approval');
  assert.equal((await ok('respond_to_pending_approval', {
    approvalId: declinedTicket.approvalId,
    hash: declinedTicket.hash,
    approved: false,
  })).status, 'declined');
  assert.equal((await call('respond_to_pending_approval', {
    approvalId: declinedTicket.approvalId,
    hash: declinedTicket.hash,
    approved: true,
  })).structuredContent.code, 'CONFLICT');
  assert.equal((await ok('get_bookmark', { id: b.id })).title, 'fixture deny');
  const stale = await ok('preview_delete_folder', { id: folder.id });
  await ok('update_bookmark', { id: a.id, title: 'fixture changed' });
  assert.equal(
    (await call('apply_delete_folder', { planId: stale.planId })).structuredContent.code,
    'CONFLICT'
  );
  assert.equal((await ok('get_bookmark_tree', { rootId: folder.id, depth: 1 })).items.length, 3);
  const snap = await ok('create_backup');
  assert.ok((await ok('list_backups')).items.some((i) => i.id === snap.id));
  assert.equal(
    (await call('restore_backup', { backupId: snap.id })).structuredContent.code,
    'LOCKED_FOLDER'
  );
  const deletion = await ok('preview_delete_folder', { id: folder.id });
  await approve(await ok('apply_delete_folder', { planId: deletion.planId }));
  assert.equal((await call('get_bookmark', { id: folder.id })).structuredContent.code, 'NOT_FOUND');
  const restored = await approve(await ok('restore_backup', { backupId: snap.id }));
  assert.ok(restored.changed > 0 && restored.preRestoreBackupId);
  const restoredFolder = (await ok('search_bookmarks', { query: 'fixture approve folder' }))
    .items[0];
  assert.ok(restoredFolder && restoredFolder.id !== folder.id);
  const [firstLink, secondLink] = (await ok('list_folder', {folderId: restoredFolder.id})).items;
  const filesBefore = new Set(await readdir(backups));
  const blockedJob = await ok('preview_bulk_move', {groups: [
    {parentId:'1', ids:[firstLink.id]},
  ]});
  assert.equal(blockedJob.status, 'chat_fallback');
  assert.equal(blockedJob.planId, undefined);
  await ok('get_organization_preferences', {
    style: 'broad', nesting: 'top_level', existingFolders: 'reorganize',
  });
  const groups = [
    {parentId:'1', ids:[firstLink.id]},
    {parentId:'2', newFolderTitle:'fixture new destination', ids:[secondLink.id]},
  ];
  const staleJob = await ok('preview_bulk_move', {groups});
  await ok('update_bookmark', {id:firstLink.id, title:'fixture changed after preview'});
  const rejectedJob = await call('apply_bulk_move', {planId:staleJob.planId});
  assert.equal(rejectedJob.structuredContent.code, 'CONFLICT');
  assert.equal((await ok('get_bookmark', {id:firstLink.id})).parentId, restoredFolder.id);
  // The rename has its own backup; count only the organization backup below.
  for (const name of await readdir(backups)) filesBefore.add(name);
  const job = await ok('preview_bulk_move', {groups});
  assert.equal(typeof job.planId, 'string');
  assert.equal(job.organizationPreferences.style, 'broad');
  assert.equal((await readdir(backups)).length, filesBefore.size);
  const organized = await ok('apply_bulk_move', {planId:job.planId});
  assert.equal(organized.completed, 2);
  assert.equal(organized.foldersCreated, 1);
  const added = (await readdir(backups)).filter(name => !filesBefore.has(name));
  assert.equal(added.length, 1, 'one download for the entire organization');
  assert.ok(added[0].startsWith(`${organized.backupId}-`));
  const savedTree = JSON.parse(await readFile(join(backups,added[0]),'utf8')).bookmarkTree;
  const flatten = nodes => nodes.flatMap(n => [n, ...flatten(n.children ?? [])]);
  const savedNodes = flatten(savedTree);
  assert.equal(savedNodes.filter(n => n.parentId === restoredFolder.id).length, 2);
  assert.ok(!savedNodes.some(n => n.title === 'fixture new destination'));
  assert.equal((await ok('get_bookmark',{id:firstLink.id})).parentId,'1');
  const destination = (await ok('list_folder',{folderId:'2'})).items.find(n => n.title === 'fixture new destination');
  assert.equal((await ok('get_bookmark',{id:secondLink.id})).parentId,destination.id);
  const refresh = await ok('refresh_bookmarks');
  assert.equal(typeof refresh.refreshed, 'boolean');
  const groupedA = await ok('create_folder', { parentId: '1', title: 'fixture grouped delete a' });
  const groupedB = await ok('create_folder', { parentId: '1', title: 'fixture grouped delete b' });
  const nestedInGroup = await ok('create_folder', {
    parentId: groupedA.id, title: 'fixture grouped nested',
  });
  assert.equal(
    (await call('preview_delete_folders', { ids: [groupedA.id, nestedInGroup.id] }))
      .structuredContent.code,
    'INVALID_INPUT'
  );
  const groupedBefore = new Set(await readdir(backups));
  const groupedPreview = await ok('preview_delete_folders', { ids: [groupedA.id, groupedB.id] });
  assert.match(groupedPreview.summary, /Delete 2 folders and 1 descendants/);
  const groupedTicket = await ok('apply_delete_folders', { planId: groupedPreview.planId });
  const groupedResult = await approve(groupedTicket);
  assert.equal(groupedResult.completed, 2);
  const groupedAdded = (await readdir(backups)).filter(name => !groupedBefore.has(name));
  assert.equal(groupedAdded.length, 1, 'one download for the entire grouped delete');
  assert.ok(groupedAdded[0].startsWith(`${groupedResult.backupId}-`));
  assert.equal((await call('get_bookmark', { id: groupedA.id })).structuredContent.code, 'NOT_FOUND');
  assert.equal((await call('get_bookmark', { id: groupedB.id })).structuredContent.code, 'NOT_FOUND');
  const groupedRefresh = await ok('refresh_bookmarks');
  assert.equal(typeof groupedRefresh.refreshed, 'boolean');
  console.log(
    'Packaged worker smoke passed, including exactly one pre-change file for a multi-destination organization and one for a grouped delete.'
  );
} finally {
  await stopBrowser();
  await client.close();
  await new Promise((r) => control.close(r));
  await rm(dir, { recursive: true, force: true, maxRetries: 4 });
}
