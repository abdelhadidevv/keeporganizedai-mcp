# KeepOrganizedAI MCP

- The MCP server is a standalone npm package here; the extension lives in `../keeporganizedai-extension/`. The [scoped plan](docs/KeepOrganizedAI-mcp-plan-scoped.md) uses illustrative workspace paths. See the [discovery notes](docs/discovery.md) before touching extension policy.
- `npm test` builds `dist/index.js` before launching a stdio client against it. Configure MCP clients to spawn `node /absolute/path/to/dist/index.js` directly so npm script banners never reach protocol stdout.
- Edit wire schemas in `src/protocol.ts`; `npm run sync:protocol` updates the browser copy. Use `node scripts/sync-protocol.mjs --check` before building both checkouts.
- Run `npm test -- src/mcp` in the extension for the policy and failure-path tests. Run `scripts/browser-smoke.mjs` as documented in the README for disposable-profile integration; it instruments a temporary copy, not the distributable worker.
- Work one milestone at a time using [docs/task.md](docs/task.md). State planned files and acceptance criteria before editing; record commands, results and unresolved risks.

## Extension integration points

Paths below are relative to `../keeporganizedai-extension/`. Run extension checks there (`npm run build`, `npm test`, or `npm test -- <test-file>`).

- Vite builds `src/background/index.ts` as `dist/background.js`; that entry imports `src/mcp/worker.ts`. Its separate `PING` handler is an internal Chrome message. MCP gates worker heartbeats on Chromium 116+ without raising the minimum version for the rest of the extension.
- Start with `src/services/bookmarks.ts` for Chrome API wrappers. In `src/services/lockState.ts`, `isFolderLocked(id)` checks only that ID; it cannot establish whether a source or destination has a locked ancestor.
- `src/services/backup.ts`’s `restoreFromBackup` deletes bookmarks before recreating nodes. IDs can change. Require extension-side approval and a successful pre-restore backup; test only with seeded bookmarks in a disposable profile.

## MCP boundaries

- Reserve stdout for MCP frames; send redacted diagnostics to stderr. The extension initiates the authenticated WebSocket to Node on `127.0.0.1`. Keep bookmark access, lock checks and mutation approval in the extension; never edit Chrome’s Bookmarks file from Node.
- Pairing grants read-only access by default. If a mutation times out after dispatch, return `OUTCOME_UNKNOWN` and re-read state instead of retrying the write.
- The planned npm package is `@keeporganizedai/mcp`; its executable is `keeporganizedai-mcp`. The plan’s `1.0.0` is illustrative. Publishing to npm or submitting the extension requires explicit owner approval.
