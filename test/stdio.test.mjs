import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

test(
  'a local MCP client can discover and query status without a browser',
  { timeout: 10000 },
  async (t) => {
    const config = await mkdtemp(join(tmpdir(), 'koa-stdio-'));
    t.after(() => rm(config, { recursive: true, force: true }));
    const client = new Client({ name: 'stdio-smoke', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      env: { KEEPORGANIZEDAI_CONFIG_DIR: config },
      args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
    });
    const errors = [];
    client.onerror = (error) => errors.push(error.message);
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      assert.equal(tools.length, 25);
      assert.ok(tools.some((tool) => tool.name === 'respond_to_pending_approval'));
      assert.ok(tools.some((tool) => tool.name === 'refresh_bookmarks'));
      assert.ok(tools.some((tool) => tool.name === 'preview_delete_folders'));
      assert.ok(tools.some((tool) => tool.name === 'apply_delete_folders'));
      const preferences = tools.find((tool) => tool.name === 'get_organization_preferences');
      assert.ok(preferences);
      assert.match(client.getInstructions(), /Call get_organization_preferences first/);
      assert.match(client.getInstructions(), /Applying refreshes the open extension UI/);
      assert.match(client.getInstructions(), /ONE preview_delete_folders and ONE apply_delete_folders/);
      const preferenceResult = await client.callTool({
        name: 'get_organization_preferences',
        arguments: {},
      });
      assert.equal(preferenceResult.structuredContent.status, 'chat_fallback');
      assert.match(preferenceResult.structuredContent.instruction, /Ask the user in chat/);
      const blockedPreview = await client.callTool({
        name: 'preview_bulk_move',
        arguments: { groups: [{ parentId: '2', ids: ['11'] }] },
      });
      assert.equal(blockedPreview.structuredContent.status, 'chat_fallback');
      assert.match(blockedPreview.structuredContent.instruction, /No preview has been sent/);
      const storedPreferences = await client.callTool({
        name: 'get_organization_preferences',
        arguments: {
          style: 'balanced',
          nesting: 'one_level',
          existingFolders: 'preserve',
        },
      });
      assert.equal(storedPreferences.structuredContent.status, 'selected');
      const preview = tools.find((tool) => tool.name === 'preview_bulk_move');
      const apply = tools.find((tool) => tool.name === 'apply_bulk_move');
      assert.match(preferences.description, /style \(broad, balanced, detailed\)/);
      assert.match(preferences.description, /nesting depth \(top-level only, one subfolder level, deeper\)/);
      assert.match(preview.description, /complete proposed folder hierarchy/);
      assert.match(apply.description, /user’s explicit confirmation/);
      const groupedDelete = tools.find((tool) => tool.name === 'preview_delete_folders');
      const groupedApply = tools.find((tool) => tool.name === 'apply_delete_folders');
      assert.match(groupedDelete.description, /complete folder list/);
      assert.match(groupedApply.description, /exactly one pre-change backup/);
      const disconnected = await client.callTool({ name: 'get_bookmark', arguments: { id: '1' } });
      assert.equal(disconnected.structuredContent.code, 'NOT_CONNECTED');
      const result = await client.callTool({ name: 'get_connection_status', arguments: {} });
      assert.ok(!result.isError);
      assert.deepEqual(result.structuredContent, {
        connected: false,
        protocolVersion: null,
        capabilities: [],
      });
      assert.deepEqual(errors, []);
    } finally {
      await client.close();
    }
  }
);

test(
  'organization preferences use MCP form elicitation when the client supports it',
  { timeout: 10000 },
  async (t) => {
    const config = await mkdtemp(join(tmpdir(), 'koa-elicitation-'));
    t.after(() => rm(config, { recursive: true, force: true }));
    const client = new Client(
      { name: 'elicitation-smoke', version: '1.0.0' },
      { capabilities: { elicitation: { form: {} } } }
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      env: { KEEPORGANIZEDAI_CONFIG_DIR: config },
      args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
    });
    let requestCount = 0;
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      requestCount += 1;
      assert.match(request.params.message, /Choose how you want your bookmarks organized/);
      assert.deepEqual(Object.keys(request.params.requestedSchema.properties), [
        'style',
        'nesting',
        'existingFolders',
      ]);
      return {
        action: 'accept',
        content: { style: 'balanced', nesting: 'one_level', existingFolders: 'preserve' },
      };
    });
    try {
      await client.connect(transport);
      const result = await client.callTool({
        name: 'preview_bulk_move',
        arguments: { groups: [{ parentId: '2', ids: ['11'] }] },
      });
      assert.equal(requestCount, 1);
      assert.deepEqual(result.structuredContent, {
        status: 'preferences_selected',
        preferences: { style: 'balanced', nesting: 'one_level', existingFolders: 'preserve' },
        message:
          'No preview was sent. Rebuild the full organization plan using these preferences, then call preview_bulk_move again.',
      });
      const secondPreview = await client.callTool({
        name: 'preview_bulk_move',
        arguments: { groups: [{ parentId: '2', ids: ['11'] }] },
      });
      assert.equal(secondPreview.structuredContent.code, 'NOT_CONNECTED');
      const retryPreview = await client.callTool({
        name: 'preview_bulk_move',
        arguments: { groups: [{ parentId: '2', ids: ['11'] }] },
      });
      assert.equal(retryPreview.structuredContent.code, 'NOT_CONNECTED');
      assert.equal(requestCount, 1);
    } finally {
      await client.close();
    }
  }
);
