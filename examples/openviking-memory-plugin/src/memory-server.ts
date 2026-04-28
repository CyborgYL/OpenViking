import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

type ScopeName = "user" | "agent";

type FindResultItem = {
  uri: string;
  level?: number;
  is_leaf?: boolean;
  abstract?: string;
  overview?: string;
  category?: string;
  score?: number;
};

type FindResult = {
  memories?: FindResultItem[];
  resources?: FindResultItem[];
  skills?: FindResultItem[];
  total?: number;
};

type SystemStatus = {
  user?: unknown;
};

const defaultConfigPath = join(homedir(), ".openviking", "ov.conf");

function resolveHomePath(path: string): string {
  return resolvePath(path.replace(/^~(?=$|[\\/])/, homedir()));
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function loadOvConf(): { configPath: string; file: Record<string, unknown> } {
  const configPath = resolveHomePath(process.env.OPENVIKING_CONFIG_FILE || defaultConfigPath);
  try {
    return { configPath, file: readJson(configPath) };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const detail = code === "ENOENT" ? "Config file not found" : "Invalid config file";
    process.stderr.write(`[openviking-memory] ${detail}: ${configPath}\n`);
    process.exit(1);
  }
}

function str(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  return fallback;
}

function num(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function md5Short(value: string): string {
  return createHash("md5").update(value).digest("hex").slice(0, 12);
}

function clampScore(value: number | undefined): number {
  if (typeof value !== "number" || Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function isLeafMemory(item: FindResultItem): boolean {
  return item.level === 2 || item.is_leaf === true;
}

function memorySummary(item: FindResultItem): string {
  return item.abstract?.trim() || item.overview?.trim() || item.uri;
}

function isMemoryScopeUri(uri: string): boolean {
  const trimmed = uri.trim().replace(/\/+$/, "");
  return /^viking:\/\/(?:user|agent)\/memories(?:\/|$)/.test(trimmed)
    || /^viking:\/\/(?:user|agent)\/[^/]+\/memories(?:\/|$)/.test(trimmed);
}

function isExactMemoryUri(uri: string): boolean {
  const trimmed = uri.trim().replace(/\/+$/, "");
  return /^viking:\/\/(?:user|agent)\/[^/]+\/memories\/.+/.test(trimmed);
}

function uniqueByUri(items: FindResultItem[]): FindResultItem[] {
  const seen = new Set<string>();
  const unique: FindResultItem[] = [];
  for (const item of items) {
    if (!item.uri || seen.has(item.uri)) continue;
    seen.add(item.uri);
    unique.push(item);
  }
  return unique;
}

function extractCount(result: unknown): number {
  if (Array.isArray(result)) return result.length;
  if (!result || typeof result !== "object") return 0;

  const memories = (result as { memories?: unknown }).memories;
  if (Array.isArray(memories)) return memories.length;

  const memoriesExtracted = (result as { memories_extracted?: unknown }).memories_extracted;
  if (memoriesExtracted && typeof memoriesExtracted === "object") {
    return Object.values(memoriesExtracted as Record<string, unknown>).reduce<number>((sum, value) => {
      return sum + (typeof value === "number" && Number.isFinite(value) ? value : 0);
    }, 0);
  }

  return 0;
}

const { configPath, file: ovConf } = loadOvConf();
const serverConfig = (ovConf.server ?? {}) as Record<string, unknown>;
const host = str(serverConfig.host, "127.0.0.1").replace("0.0.0.0", "127.0.0.1");
const port = Math.floor(num(serverConfig.port, 1933));

const config = {
  configPath,
  baseUrl: `http://${host}:${port}`,
  apiKey: str(process.env.OPENVIKING_API_KEY, str(serverConfig.root_api_key, "")),
  accountId: str(process.env.OPENVIKING_ACCOUNT, str(ovConf.default_account, "default")),
  userId: str(process.env.OPENVIKING_USER, str(ovConf.default_user, "default")),
  agentId: str(process.env.OPENVIKING_AGENT_ID, str(ovConf.default_agent, "codex")),
  timeoutMs: Math.max(1000, Math.floor(num(process.env.OPENVIKING_TIMEOUT_MS, 15000))),
  recallLimit: Math.max(1, Math.floor(num(process.env.OPENVIKING_RECALL_LIMIT, 6))),
  scoreThreshold: Math.min(1, Math.max(0, num(process.env.OPENVIKING_SCORE_THRESHOLD, 0.01))),
};

class OpenVikingClient {
  private runtimeIdentity: { userId: string; agentId: string } | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly accountId: string,
    private readonly userId: string,
    private readonly agentId: string,
    private readonly timeoutMs: number,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers = new Headers(init.headers ?? {});
      if (this.apiKey) headers.set("X-API-Key", this.apiKey);
      if (this.accountId) headers.set("X-OpenViking-Account", this.accountId);
      if (this.userId) headers.set("X-OpenViking-User", this.userId);
      if (this.agentId) headers.set("X-OpenViking-Agent", this.agentId);
      if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");

      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        status?: string;
        result?: T;
        error?: { code?: string; message?: string };
      };

      if (!response.ok || payload.status === "error") {
        const code = payload.error?.code ? ` [${payload.error.code}]` : "";
        const message = payload.error?.message ?? `HTTP ${response.status}`;
        throw new Error(`OpenViking request failed${code}: ${message}`);
      }

      return (payload.result ?? payload) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.request("/health");
      return true;
    } catch {
      return false;
    }
  }

  private async getRuntimeIdentity(): Promise<{ userId: string; agentId: string }> {
    if (this.runtimeIdentity) return this.runtimeIdentity;

    const fallback = { userId: this.userId || "default", agentId: this.agentId || "default" };
    try {
      const status = await this.request<SystemStatus>("/api/v1/system/status");
      const userId = typeof status.user === "string" && status.user.trim()
        ? status.user.trim()
        : fallback.userId;
      this.runtimeIdentity = { userId, agentId: fallback.agentId };
      return this.runtimeIdentity;
    } catch {
      this.runtimeIdentity = fallback;
      return fallback;
    }
  }

  async normalizeMemoryTargetUri(targetUri: string): Promise<string> {
    const trimmed = targetUri.trim().replace(/\/+$/, "");
    if (!isMemoryScopeUri(trimmed)) {
      throw new Error(`Only memory target URIs are allowed: ${targetUri}`);
    }

    const match = trimmed.match(/^viking:\/\/(user|agent)\/memories(?:\/(.*))?$/);
    if (!match) return trimmed;

    const scope = match[1] as ScopeName;
    const rest = match[2] ? `/${match[2]}` : "";
    const identity = await this.getRuntimeIdentity();
    const space = scope === "user" ? identity.userId : md5Short(`${identity.userId}:${identity.agentId}`);
    return `viking://${scope}/${space}/memories${rest}`;
  }

  async find(query: string, targetUri: string, limit: number, scoreThreshold: number): Promise<FindResult> {
    const normalizedTargetUri = await this.normalizeMemoryTargetUri(targetUri);
    return this.request<FindResult>("/api/v1/search/find", {
      method: "POST",
      body: JSON.stringify({
        query,
        target_uri: normalizedTargetUri,
        limit,
        score_threshold: scoreThreshold,
      }),
    });
  }

  async read(uri: string): Promise<string> {
    return this.request<string>(`/api/v1/content/read?uri=${encodeURIComponent(uri)}`);
  }

  async createSession(): Promise<string> {
    const result = await this.request<{ session_id: string }>("/api/v1/sessions", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return result.session_id;
  }

  async addSessionMessage(sessionId: string, role: string, content: string): Promise<void> {
    await this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ role, content }),
    });
  }

  async extractSessionMemories(sessionId: string): Promise<unknown> {
    return this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}/extract`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
  }

  async deleteUri(uri: string): Promise<void> {
    await this.request(`/api/v1/fs?uri=${encodeURIComponent(uri)}&recursive=false`, { method: "DELETE" });
  }
}

async function readMemoryForDisplay(client: OpenVikingClient, item: FindResultItem): Promise<string> {
  if (!isLeafMemory(item)) return memorySummary(item);

  try {
    const content = await client.read(item.uri);
    return content.trim() || memorySummary(item);
  } catch {
    return memorySummary(item);
  }
}

async function recallMemories(
  client: OpenVikingClient,
  query: string,
  targetUri: string | undefined,
  limit: number,
  scoreThreshold: number,
): Promise<FindResultItem[]> {
  const candidateLimit = Math.max(limit * 4, 20);
  const targetUris = targetUri ? [targetUri] : ["viking://user/memories", "viking://agent/memories"];
  const settled = await Promise.allSettled(
    targetUris.map((uri) => client.find(query, uri, candidateLimit, scoreThreshold)),
  );

  const items = settled.flatMap((result) => {
    if (result.status !== "fulfilled") return [];
    return result.value.memories ?? [];
  });

  return uniqueByUri(items)
    .filter((item) => clampScore(item.score) >= scoreThreshold)
    .sort((left, right) => {
      const scoreDelta = clampScore(right.score) - clampScore(left.score);
      if (scoreDelta !== 0) return scoreDelta;
      return Number(isLeafMemory(right)) - Number(isLeafMemory(left));
    })
    .slice(0, limit);
}

async function formatMemoryResults(client: OpenVikingClient, items: FindResultItem[]): Promise<string> {
  const lines = await Promise.all(
    items.map(async (item, index) => {
      const score = Math.round(clampScore(item.score) * 100);
      const category = item.category ?? "memory";
      const content = await readMemoryForDisplay(client, item);
      return `${index + 1}. [${category}] ${content}\n   URI: ${item.uri}\n   Score: ${score}%`;
    }),
  );
  return lines.join("\n\n");
}

const client = new OpenVikingClient(
  config.baseUrl,
  config.apiKey,
  config.accountId,
  config.userId,
  config.agentId,
  config.timeoutMs,
);

const server = new McpServer({ name: "openviking-memory", version: "0.1.0" });

server.tool(
  "openviking_recall",
  "Search OpenViking long-term memory. Defaults to user and agent memory scopes only.",
  {
    query: z.string().describe("Search query"),
    target_uri: z.string().optional().describe("Memory scope URI, e.g. viking://user/memories"),
    limit: z.number().optional().describe("Max results, default 6"),
    score_threshold: z.number().optional().describe("Minimum relevance score 0-1, default 0.01"),
  },
  async ({ query, target_uri, limit, score_threshold }) => {
    if (target_uri && !isMemoryScopeUri(target_uri)) {
      return {
        content: [{
          type: "text" as const,
          text: `Refusing to search non-memory target URI: ${target_uri}`,
        }],
      };
    }

    const recallLimit = Math.max(1, Math.floor(limit ?? config.recallLimit));
    const threshold = Math.min(1, Math.max(0, score_threshold ?? config.scoreThreshold));
    const items = await recallMemories(client, query, target_uri, recallLimit, threshold);

    if (items.length === 0) {
      return { content: [{ type: "text" as const, text: "No relevant OpenViking memories found." }] };
    }

    const text = await formatMemoryResults(client, items);
    return { content: [{ type: "text" as const, text }] };
  },
);

server.tool(
  "openviking_store",
  "Store information in OpenViking long-term memory. Use only when the user explicitly asks to remember something.",
  {
    text: z.string().describe("Durable information to store"),
    role: z.enum(["user", "assistant", "system"]).optional().describe("Message role, default user"),
  },
  async ({ text, role }) => {
    let sessionId: string | undefined;
    try {
      sessionId = await client.createSession();
      await client.addSessionMessage(sessionId, role || "user", text);
      const extracted = await client.extractSessionMemories(sessionId);
      const count = extractCount(extracted);

      if (count === 0) {
        return {
          content: [{
            type: "text" as const,
            text: "Submitted text to OpenViking, but extraction returned 0 memory item(s).",
          }],
        };
      }

      return {
        content: [{
          type: "text" as const,
          text: `Stored memory. Extracted ${count} item(s).`,
        }],
      };
    } finally {
      if (sessionId) await client.deleteSession(sessionId).catch(() => {});
    }
  },
);

server.tool(
  "openviking_forget",
  "Delete an exact OpenViking memory URI. Query-based deletion is intentionally unsupported.",
  {
    uri: z.string().describe("Exact viking://user/<space>/memories/... or viking://agent/<space>/memories/... URI"),
  },
  async ({ uri }) => {
    if (!isExactMemoryUri(uri)) {
      return { content: [{ type: "text" as const, text: `Refusing to delete non-memory URI: ${uri}` }] };
    }

    await client.deleteUri(uri);
    return { content: [{ type: "text" as const, text: `Deleted memory: ${uri}` }] };
  },
);

server.tool(
  "openviking_health",
  "Check whether OpenViking is reachable and show resolved memory plugin connection settings.",
  {},
  async () => {
    const ok = await client.healthCheck();
    const text = ok
      ? `OpenViking is reachable at ${config.baseUrl}. Config: ${config.configPath}.`
      : `OpenViking is unreachable at ${config.baseUrl}. Config: ${config.configPath}.`;
    return { content: [{ type: "text" as const, text }] };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
