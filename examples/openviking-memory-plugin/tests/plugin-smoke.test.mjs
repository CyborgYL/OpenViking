import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { test } from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

async function readText(...parts) {
  return readFile(join(root, ...parts), "utf8");
}

async function readJson(...parts) {
  return JSON.parse(await readText(...parts));
}

test("plugin manifest wires the OpenViking memory MCP server and skill directory", async () => {
  const manifest = await readJson(".codex-plugin", "plugin.json");

  assert.equal(manifest.name, "openviking-memory");
  assert.equal(manifest.mcpServers, "./.mcp.json");
  assert.equal(manifest.skills, "./skills/");
  assert.match(manifest.interface.longDescription, /OpenViking/i);
});

test("MCP config starts the checked launcher", async () => {
  const mcp = await readJson(".mcp.json");
  const server = mcp.mcpServers["openviking-memory"];

  assert.equal(server.command, "node");
  assert.deepEqual(server.args, ["scripts/start-memory-server.mjs"]);
  assert.equal(server.cwd, ".");
});

test("memory skill requires proactive recall but explicit store and forget", async () => {
  const skill = await readText("skills", "openviking-memory", "SKILL.md");

  assert.match(skill, /openviking_recall/);
  assert.match(skill, /before answering/i);
  assert.match(skill, /openviking_store/);
  assert.match(skill, /explicit/i);
  assert.match(skill, /openviking_forget/);
  assert.match(skill, /exact memory URI/i);
});

test("compiled MCP server exposes the expected OpenViking tool names", async () => {
  const server = await readText("src", "memory-server.ts");

  for (const toolName of [
    "openviking_recall",
    "openviking_store",
    "openviking_forget",
    "openviking_health",
  ]) {
    assert.match(server, new RegExp(`["']${toolName}["']`));
  }

  assert.doesNotMatch(server, /query: z\.string\(\)\.optional\(\).*delete/is);
});

test("launcher check succeeds once the server has been built", () => {
  const result = spawnSync(process.execPath, ["scripts/start-memory-server.mjs", "--check"], {
    cwd: root,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /MCP server build is ready/);
});
