# KeepOrganizedAI MCP

A local stdio server for the KeepOrganizedAI browser extension. It exposes 22 tools for reading, organizing and backing up bookmarks in **one explicitly paired browser profile**. Requires Node 22.12+ and [KeepOrganizedAI 1.4.0+](https://chromewebstore.google.com/detail/keeporganizedai/ejcmcpeohpjbipdfhpmfohpdefgbdfpl) from the Chrome Web Store. Start with a disposable profile.

## Install and pair

1. Install the published CLI globally, then register the native pairing helper. A stable installation path matters because the helper is registered against it; do not use a temporary `npx` cache path for a permanent pairing.

   ```sh
   npm install -g @keeporganizedai/mcp@0.1.0
   keeporganizedai-mcp setup chrome
   ```

   Use `edge`, `brave`, or `chromium` instead of `chrome` for those browsers. Setup creates a private credential in `~/.keeporganizedai/mcp.json`, registers a per-user native helper, and does not contact any browser profile. The helper needs the installed Node executable and this package to stay at the registered paths.

2. Install or update KeepOrganizedAI from the [Chrome Web Store](https://chromewebstore.google.com/detail/keeporganizedai/ejcmcpeohpjbipdfhpmfohpdefgbdfpl). If it was already installed, reload the extension so the `nativeMessaging` permission is active.

3. Start one local client. Add the server using the installed binary path from `command -v keeporganizedai-mcp` (no development environment variables are needed). For [OpenCode V2](https://opencode.ai/docs/mcp-servers):

   ```sh
   opencode mcp add keeporganizedai -- "$(command -v keeporganizedai-mcp)"
   ```

   Use `/mcps` in the project to check or connect the server. A connected **client** means stdio is ready; it does not mean Chrome has paired. See [other clients](#claude-code-cursor-and-codex) for alternative setups.

4. Open KeepOrganizedAI **Settings → AI Integrations · MCP** and click **Pair this profile**. The browser launches the allowlisted helper and transfers the port and credential over its private native messaging pipe. The extension saves both locally, resets writes to off, and authenticates to the running MCP server. Keep the browser and client running.

5. Ask the client to call `get_connection_status`. Expect `connected: true`, `protocolVersion: 1`, and the read-only capabilities. Try `list_folder` with `folderId: "1"`. Enable writes with **Allow writes** in the same Settings section. Moves do not open a review window. Deletion and restore return a `pending_approval` ticket instead of a result: ask the user in the client conversation, then call `respond_to_pending_approval` with the returned `approvalId`, `hash`, and the user's decision. The ticket expires after one minute and can be used once; nothing changes until it is confirmed.

Before each MCP mutation (one snapshot per bulk operation), the extension saves the entire pre-change bookmark tree as a JSON file under **KeepOrganizedAI/Backups/** in the browser's configured downloads directory. It waits for the download to finish; a failed or interrupted save blocks the change. The recent snapshots are also available via `list_backups`; disk files remain until you remove them and can be imported using the extension’s JSON import.

For “organize all my bookmarks,” first ask the user how they want the result organized:

- **Style:** broad, balanced, or detailed categories.
- **Nesting:** top-level only, at most one subfolder level, or deeper nesting.
- **Existing folders:** preserve where practical or reorganize.

If the user has no preference, recommend **balanced categories, at most one subfolder level, and preserving existing folders where practical**—but get agreement before planning. Collect all destinations in **one** `preview_bulk_move` request, using `groups: [{parentId, ids}, {parentId, newFolderTitle, ids}, …]` for existing and new destination folders. For grouped organization, the MCP server now gates the preview: if preferences have not been selected, it asks through an MCP form when supported or returns a chat prompt and sends no preview to the extension. If it returns `preferences_selected`, rebuild the plan using those choices and call preview again. Show the complete folder hierarchy and item moves from the read-only preview, and wait for the user to explicitly confirm before calling `apply_bulk_move`. If apply returns `CONFLICT`, the old plan is invalid; reread and re-preview using the same preferences, then show the revised plan and get confirmation again. Apply saves one backup before the first folder creation or move, then broadcasts a refresh to the open extension side panel. Do not call `create_backup` first. If the panel still shows stale data, call `refresh_bookmarks`; it creates no backup or download. A plan can cover up to 100 destinations and 2,000 distinct source items; a moved folder counts as one item with its contents. If the plan exceeds those limits, report that before applying rather than silently splitting it into multiple downloads.

For cleanup, collect all folder IDs in one `preview_delete_folders` call, show the returned folder list and descendant count, and wait for confirmation before calling `apply_delete_folders`. It saves one backup before the first deletion, deletes each folder only after revalidation, and refreshes the side panel. Reuse this instead of looping `preview_delete_folder`/`apply_delete_folder`; those remain for a single folder and each creates its own backup. Overlapping parent/child selections are rejected with `INVALID_INPUT`.

### Claude Code, Cursor, and Codex

**Single-backup rule:** use one grouped preview and one apply. For organization that is `preview_bulk_move` + `apply_bulk_move`; for deleting several folders it is `preview_delete_folders` + `apply_delete_folders`. The automatic pre-change snapshot is the intended single download; do not call `create_backup` first or split the job into individual creates, moves, renames or deletes. Show the full plan and get explicit confirmation before apply. A failed apply that already saved a snapshot may generate another download on retry; report this before retrying. This is agent guidance, not a session-wide download cap. The extension still requires a verified backup for every mutation operation.

Use one of these local stdio configurations. Replace the binary path with the one printed by `command -v keeporganizedai-mcp`.

For [Claude Code](https://code.claude.com/docs/en/mcp), run this from the MCP project directory:

```sh
claude mcp add --scope user --transport stdio \
  keeporganizedai -- "$(command -v keeporganizedai-mcp)"
```

For [Cursor](https://cursor.com/docs/mcp), merge into `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "keeporganizedai": {
      "type": "stdio",
      "command": "/absolute/path/to/keeporganizedai-mcp",
      "args": []
    }
  }
}
```

For [Codex](https://developers.openai.com/codex/mcp), add to `~/.codex/config.toml`:

```toml
[mcp_servers.keeporganizedai]
command = "/absolute/path/to/keeporganizedai-mcp"
args = []
```

Claude Desktop uses its **Settings → Developer → Edit Config** `mcpServers` format; omit the `type` field there and fully quit/reopen the app. For organization preferences, OpenCode and Claude Code support MCP form elicitation; other clients receive an instruction to ask the same choices in chat when they do not advertise form support. Client integrations still need hands-on verification.

### Troubleshooting and rollback

| Symptom | What to check |
| --- | --- |
| Client cannot start the server | Use `command -v keeporganizedai-mcp` for the installed binary path and launch it directly, not through `npm start`. |
| Pair button reports failure | The alert now shows Chrome's actual error and the extension ID. Rerun `keeporganizedai-mcp setup chrome` (or the actual browser) after moving Node or the package. For an **unpacked** build, register the helper for that build's ID: `NODE_ENV=development KEEPORGANIZEDAI_EXTENSION_ID=<id shown in the alert> keeporganizedai-mcp setup chrome`. Use the actual browser (`brave`, `edge`, `chromium`); each has its own manifest directory. Fully quit and relaunch the browser after registering, then reload the extension. For a custom Linux/macOS user-data directory, set `KEEPORGANIZEDAI_BROWSER_DATA_DIR` for setup to the browser's native-host lookup root (not the `Default` profile folder). |
| Tools listed, browser disconnected | Run setup before launching the server; reconnect the client process and click **Pair this profile** in Settings. Reconnect attempts may take a minute. |
| Port already in use | Close the other client/Inspector instance. To change ports, edit `port` in `~/.keeporganizedai/mcp.json`, relaunch the server and pair again. |
| `CONFLICT` or `OUTCOME_UNKNOWN` | Read the current tree. Make a new preview if needed. Never blindly repeat a timed-out write. Recovery backup IDs appear in partial-failure messages. |
| Approval expired or replayed | Restart the destructive tool. Approval tickets last one minute and each decision is consumed once; do not reuse an `approvalId`/`hash` pair. |
| Stop access | **Revoke pairing** clears the extension credential. **Allow writes** turns write access back off. After `keeporganizedai-mcp rotate`, reconnect the server process and click **Pair this profile** again. For rollback, disable the integration before reverting either build. |

The bridge uses authenticated, **unencrypted** WebSockets on `127.0.0.1`. Software with access to the OS account or secret is inside the trust boundary. On POSIX, setup creates a `0700` directory and `0600` file; on Windows, verify the directory ACL permits only the intended account. Use `KEEPORGANIZEDAI_CONFIG_DIR` to select a different private directory for both setup and the server. The bridge adds no telemetry. Your AI client may transmit returned titles, URLs or exports to its provider.

To uninstall the helper after revoking pairing: remove `com.keeporganizedai.pairing.json` from the selected browser's `NativeMessagingHosts` directory on macOS/Linux, or remove the `com.keeporganizedai.pairing` key under `HKCU\Software\<browser vendor/product>\NativeMessagingHosts` on Windows. Remove that browser's launcher directory under `~/.keeporganizedai/native/`. No administrator access is needed.

## Develop and verify

From a source checkout, with Node 22.12+:

```sh
npm ci
npm test                                      # build + Node/stdio/bridge tests
npm run dev                                   # TypeScript watch
node scripts/sync-protocol.mjs --check
npm --prefix ../keeporganizedai-extension test -- src/mcp
npm --prefix ../keeporganizedai-extension run build
CHROMIUM_BINARY=/path/to/chromium node scripts/browser-smoke.mjs
```

The browser smoke requires a Linux Chromium build supporting `--load-extension`. It creates and removes its own profile and instrumented copy of the extension; it does not use personal bookmarks. See [release evidence and open gates](docs/release.md) and the [checklist](docs/task.md). For local development pairing, use `NODE_ENV=development` plus `KEEPORGANIZEDAI_EXTENSION_ID=<unpacked ID>`; those variables are not part of the published flow.

### Publish a new version

Pushing to `main` does **not** publish to npm. Releases are triggered by a pushed `v<version>` tag:

1. The npm package uses **trusted publishing** (OIDC): npm is configured for owner `abdelhadidevv`, repository `keeporganizedai-mcp`, workflow file `publish.yml`. No `NPM_TOKEN` secret is needed; the workflow requests `id-token: write` and exchanges a short-lived GitHub token with npm. npm requires one successful publish from this workflow to validate the configuration, so the first release after setup must go through CI.
2. Verify locally first: `npm ci`, `npm test`, `node scripts/sync-protocol.mjs --check`, and the extension checks above. The protocol check needs the sibling extension checkout and is therefore not run in CI.
3. Bump the version (`npm version patch` / `minor` / `major` updates `package.json` and `package-lock.json` and creates the matching `v<version>` tag). Never reuse an already published version.
4. Push the commit and the tag: `git push && git push origin v<version>`. `.github/workflows/publish.yml` checks that the tag matches the package version, installs, upgrades npm to 11.x for trusted publishing, tests, and publishes with `--access public --tag latest --provenance`. If npm rejects the OIDC exchange, confirm the workflow filename, owner, and repository are exactly as configured on npmjs.com.

### Try it with Inspector

With the other MCP client stopped, use these from this directory. Inspector 2.16.0 requires Node `^22.23.4`, `^24.22.1` or `>=26.12.1`. For the installed package, pass the binary path from `command -v keeporganizedai-mcp`; for a paired unpacked build, pass the same two development environment settings to the Inspector child (`-e NAME=value`) and use `node dist/index.js`.

```sh
npx --yes @modelcontextprotocol/inspector@2.16.0 --cli "$(command -v keeporganizedai-mcp)" --method tools/list
npx --yes @modelcontextprotocol/inspector@2.16.0 --cli "$(command -v keeporganizedai-mcp)" --method tools/call --tool-name get_connection_status
```

## License

MIT. See [LICENSE](LICENSE).
