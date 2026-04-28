import { readFileSync } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const serverPath = join(pluginRoot, "servers", "memory-server.js");
const defaultConfigPath = join(homedir(), ".openviking", "ov.conf");

function resolveHomePath(path) {
  return resolve(path.replace(/^~(?=$|[\\/])/, homedir()));
}

function resolveConfigPath() {
  return resolveHomePath(process.env.OPENVIKING_CONFIG_FILE || defaultConfigPath);
}

async function assertServerBuilt() {
  try {
    await access(serverPath);
  } catch {
    process.stderr.write(
      `[openviking-memory] Built MCP server not found: ${serverPath}\n` +
        "[openviking-memory] Run `npm install && npm run build` in examples/openviking-memory-plugin first.\n",
    );
    process.exit(1);
  }
}

function assertConfigReadable() {
  const configPath = resolveConfigPath();
  let raw;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch (err) {
    const reason = err?.code === "ENOENT" ? "Config file not found" : "Failed to read config file";
    process.stderr.write(`[openviking-memory] ${reason}: ${configPath}\n`);
    process.exit(1);
  }

  try {
    JSON.parse(raw);
  } catch (err) {
    process.stderr.write(
      `[openviking-memory] Invalid JSON in config file: ${configPath}. ${err?.message || err}\n`,
    );
    process.exit(1);
  }

  return configPath;
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  await assertServerBuilt();
  const configPath = assertConfigReadable();

  if (checkOnly) {
    process.stdout.write(
      `[openviking-memory] MCP server build is ready: ${serverPath}\n` +
        `[openviking-memory] Config file is readable: ${configPath}\n`,
    );
    return;
  }

  const child = spawn(process.execPath, [serverPath], {
    cwd: pluginRoot,
    env: process.env,
    stdio: "inherit",
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (!child.killed) child.kill(signal);
    });
  }

  child.on("error", (err) => {
    process.stderr.write(
      `[openviking-memory] Failed to start MCP server: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });

  child.on("exit", (code) => {
    process.exit(code ?? 1);
  });
}

main().catch((err) => {
  process.stderr.write(
    `[openviking-memory] Launcher failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
