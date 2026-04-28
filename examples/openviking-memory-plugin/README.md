# OpenViking Memory Plugin for Codex

Codex plugin example for proactive OpenViking long-term memory recall via MCP.

The plugin intentionally stays small:

- one MCP server
- one Codex skill
- no lifecycle hooks
- no background capture worker
- no checked-in build output

## Tools

The MCP server exposes four tools:

- `openviking_recall`
- `openviking_store`
- `openviking_forget`
- `openviking_health`

The bundled `$openviking-memory` skill tells Codex to recall relevant memories before answering, while keeping writes and deletes explicit.

## Requirements

- Codex with local plugin and MCP support
- Node.js 22+
- A running OpenViking server
- `~/.openviking/ov.conf` or `OPENVIKING_CONFIG_FILE`

Start OpenViking separately before using the MCP tools:

```bash
openviking-server --config ~/.openviking/ov.conf
```

## Build

```bash
cd examples/openviking-memory-plugin
npm install
npm run build
node scripts/start-memory-server.mjs --check
```

The build output is generated under `servers/` and is intentionally ignored by git.

## Install In Codex

Use this folder as a local Codex plugin, or add the built MCP server directly:

```bash
codex mcp add openviking-memory -- \
  node /ABS/PATH/TO/OpenViking/examples/openviking-memory-plugin/scripts/start-memory-server.mjs
```

The launcher checks that `servers/memory-server.js` exists before starting. If it is missing, run `npm install && npm run build` in this directory.

## Configuration

The server reads connection settings from `~/.openviking/ov.conf` by default.

Environment overrides:

- `OPENVIKING_CONFIG_FILE`: alternate `ov.conf` path
- `OPENVIKING_API_KEY`: API key override
- `OPENVIKING_ACCOUNT`: account identity, default from `ov.conf`
- `OPENVIKING_USER`: user identity, default from `ov.conf`
- `OPENVIKING_AGENT_ID`: agent identity, default from `ov.conf`, then `codex`
- `OPENVIKING_TIMEOUT_MS`: HTTP timeout, default `15000`
- `OPENVIKING_RECALL_LIMIT`: recall result limit, default `6`
- `OPENVIKING_SCORE_THRESHOLD`: recall threshold, default `0.01`

## Tool Behavior

### `openviking_recall`

Searches memory scopes only. Without `target_uri`, it searches both `viking://user/memories` and `viking://agent/memories`, deduplicates results, and reads full content for leaf memory hits when possible.

### `openviking_store`

Creates a temporary OpenViking session, adds one message, triggers immediate memory extraction with `/api/v1/sessions/{session_id}/extract`, reports the extracted count, and deletes the temporary session.

### `openviking_forget`

Deletes one exact memory URI. It refuses non-memory URIs and does not delete by query.

### `openviking_health`

Checks `/health` and reports the resolved base URL plus config file path.

## Remove

```bash
codex mcp remove openviking-memory
```
