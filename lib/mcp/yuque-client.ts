/**
 * 语雀 MCP Client（仅在 Next.js 服务端运行）。
 *
 * 数据流：readYuqueDoc() -> MCP Client -> stdio 子进程 -> yuque_get_doc。
 * MCP Server 的 ACCESS_KEY 只通过子进程环境变量传入，不会发送给豆包模型。
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync } from "node:fs";
import path from "node:path";

const YUQUE_GET_DOC_TOOL_NAME = "yuque_get_doc";
const YUQUE_SEARCH_TOOL_NAME = "yuque_search";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_CONTENT_CHARS = 60_000;
const DEFAULT_MAX_SEARCH_RESULTS = 10;

type UnknownRecord = Record<string, unknown>;

export type YuqueMcpDocument = {
  title: string;
  content: string;
  url: string;
};

export type YuqueMcpSearchItem = {
  title: string;
  url: string;
  namespace?: string;
  path?: string;
  score?: number;
};

export type YuqueMcpSearchResult = {
  total: number;
  results: YuqueMcpSearchItem[];
};

type YuqueMcpConfig = {
  accessKey: string;
  command: string;
  args: string[];
  defaultTeam?: string;
  timeoutMs: number;
  maxContentChars: number;
  maxSearchResults: number;
  nodeExtraCaCerts?: string;
};

/** 读取文档：Agent Tool read_yuque_doc 到 MCP Tool yuque_get_doc 的适配。 */
export async function readYuqueDocumentViaMcp(
  url: string,
): Promise<YuqueMcpDocument> {
  const config = readYuqueMcpConfig();
  const payload = await callYuqueMcpTool(
    config,
    YUQUE_GET_DOC_TOOL_NAME,
    {
      url,
      // 强制正文内联返回；临时文件属于 MCP 子进程，不适合继续传给模型。
      body_file: false,
    },
  );

  return normalizeYuqueDocument(payload, url, config.maxContentChars);
}

/** 搜索文档：Agent Tool search_yuque_docs 到 MCP Tool yuque_search 的适配。 */
export async function searchYuqueDocumentsViaMcp(
  query: string,
  scope?: string,
): Promise<YuqueMcpSearchResult> {
  const config = readYuqueMcpConfig();
  const args: Record<string, unknown> = {
    q: query,
    // 白名单只开放文档搜索，不允许借此切换到知识库或写操作。
    type: "doc",
  };
  if (scope) args.scope = scope;

  const payload = await callYuqueMcpTool(
    config,
    YUQUE_SEARCH_TOOL_NAME,
    args,
  );
  return normalizeYuqueSearchResult(payload, config.maxSearchResults);
}

/**
 * 使用一次即关闭的 Client，避免 Next.js 热更新或异常请求遗留 MCP 子进程。
 * 两个公开 Agent Tool 复用这一个受控入口，但 toolName 只能由上面的代码常量给出。
 */
async function callYuqueMcpTool(
  config: YuqueMcpConfig,
  toolName: typeof YUQUE_GET_DOC_TOOL_NAME | typeof YUQUE_SEARCH_TOOL_NAME,
  args: Record<string, unknown>,
): Promise<unknown> {
  const childEnv: Record<string, string> = {
    ...getDefaultEnvironment(),
    ACCESS_KEY: config.accessKey,
  };

  if (config.defaultTeam) {
    childEnv.YUQUE_DEFAULT_TEAM = config.defaultTeam;
  }
  if (config.nodeExtraCaCerts) {
    // Node 只在进程启动时读取该变量，因此必须传给新启动的 MCP 子进程。
    childEnv.NODE_EXTRA_CA_CERTS = config.nodeExtraCaCerts;
  }

  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: childEnv,
    cwd: process.cwd(),
    // MCP stderr 可能包含内部地址或请求配置，不写入 Tool Result/模型上下文。
    stderr: "ignore",
  });

  const client = new Client({
    name: "yuque-agent-learning",
    version: "0.1.0",
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    await client.connect(transport, {
      signal: controller.signal,
      timeout: config.timeoutMs,
    });

    const result = await client.callTool(
      { name: toolName, arguments: args },
      undefined,
      {
        signal: controller.signal,
        timeout: config.timeoutMs,
        maxTotalTimeout: config.timeoutMs,
      },
    );

    return extractToolPayload(result, toolName);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    // 防御性脱敏：即使底层库意外把凭据写入异常，也不向上层返回。
    throw new Error(
      `语雀 MCP ${toolName} 调用失败：${redactSecret(message, config.accessKey)}`,
      { cause: error },
    );
  } finally {
    clearTimeout(timeout);
    try {
      await client.close();
    } catch {
      await transport.close().catch(() => undefined);
    }
  }
}

function readYuqueMcpConfig(): YuqueMcpConfig {
  const accessKey = readYuqueMcpAccessKey();
  const command = process.env.YUQUE_MCP_COMMAND?.trim() || process.execPath;
  const serverEntry =
    process.env.YUQUE_MCP_SERVER_ENTRY?.trim() ||
    path.join(
      process.cwd(),
      "node_modules",
      "@hb",
      "yuque-mcp-server",
      "dist",
      "index.js",
    );
  const args = process.env.YUQUE_MCP_ARGS_JSON?.trim()
    ? parseStringArray(
        process.env.YUQUE_MCP_ARGS_JSON,
        "YUQUE_MCP_ARGS_JSON",
      )
    : [serverEntry, "--stdio"];

  return {
    accessKey,
    command,
    args,
    defaultTeam: process.env.YUQUE_MCP_DEFAULT_TEAM?.trim() || undefined,
    timeoutMs: readBoundedInteger(
      "YUQUE_MCP_TIMEOUT_MS",
      DEFAULT_TIMEOUT_MS,
      1_000,
      300_000,
    ),
    maxContentChars: readBoundedInteger(
      "YUQUE_MCP_MAX_CONTENT_CHARS",
      DEFAULT_MAX_CONTENT_CHARS,
      1_000,
      200_000,
    ),
    maxSearchResults: readBoundedInteger(
      "YUQUE_MCP_MAX_SEARCH_RESULTS",
      DEFAULT_MAX_SEARCH_RESULTS,
      1,
      20,
    ),
    nodeExtraCaCerts: process.env.YUQUE_MCP_NODE_EXTRA_CA_CERTS?.trim()
      ? path.resolve(process.env.YUQUE_MCP_NODE_EXTRA_CA_CERTS.trim())
      : undefined,
  };
}

/**
 * 部署环境应直接设置 YUQUE_MCP_ACCESS_KEY。
 * 本地学习时可显式指定 Kiro mcp.json，仅读取选中 Server 的 ACCESS_KEY，
 * 避免把同一凭据复制到多个文件；不会读取其他 Server 的环境变量。
 */
function readYuqueMcpAccessKey(): string {
  const directAccessKey = process.env.YUQUE_MCP_ACCESS_KEY?.trim();
  if (directAccessKey) return directAccessKey;

  const configPath = process.env.YUQUE_MCP_KIRO_CONFIG_PATH?.trim();
  if (!configPath) {
    throw new Error(
      "缺少语雀 MCP 凭据：请在 .env.local 设置 YUQUE_MCP_ACCESS_KEY，或显式设置 YUQUE_MCP_KIRO_CONFIG_PATH。",
    );
  }

  const resolvedPath = configPath.startsWith("~/")
    ? path.join(process.env.HOME || "", configPath.slice(2))
    : path.resolve(configPath);
  const serverName =
    process.env.YUQUE_MCP_KIRO_SERVER_NAME?.trim() || "yuque-mcp-server";

  try {
    const config = JSON.parse(readFileSync(resolvedPath, "utf8")) as unknown;
    if (!isRecord(config) || !isRecord(config.mcpServers)) {
      throw new Error("配置中缺少 mcpServers 对象");
    }

    const server = config.mcpServers[serverName];
    if (!isRecord(server) || !isRecord(server.env)) {
      throw new Error(`配置中缺少 ${serverName}.env`);
    }

    const accessKey = readString(server.env, "ACCESS_KEY");
    if (!accessKey) {
      throw new Error(`配置中缺少 ${serverName}.env.ACCESS_KEY`);
    }

    return accessKey;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`无法读取指定的 Kiro 语雀 MCP 配置：${detail}`, {
      cause: error,
    });
  }
}

function parseStringArray(rawValue: string, variableName: string): string[] {
  try {
    const value = JSON.parse(rawValue) as unknown;
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      !value.every((item) => typeof item === "string")
    ) {
      throw new Error("必须是非空字符串数组");
    }
    return value;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${variableName} 必须是 JSON 字符串数组：${detail}`);
  }
}

function readBoundedInteger(
  variableName: string,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number {
  const rawValue = process.env[variableName]?.trim();
  if (!rawValue) return defaultValue;

  const value = Number(rawValue);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(
      `${variableName} 必须是 ${minimum} 到 ${maximum} 之间的整数。`,
    );
  }
  return value;
}

function extractToolPayload(result: unknown, toolName: string): unknown {
  if (!isRecord(result)) {
    throw new Error(`${toolName} 返回了无法识别的 MCP 结果。`);
  }

  if ("toolResult" in result) {
    return result.toolResult;
  }

  if (result.isError === true) {
    throw new Error(extractTextContent(result) || `${toolName} 执行失败。`);
  }

  if (isRecord(result.structuredContent)) {
    return result.structuredContent;
  }

  const text = extractTextContent(result);
  if (!text) {
    throw new Error(`${toolName} 没有返回文本或结构化结果。`);
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function extractTextContent(result: UnknownRecord): string {
  if (!Array.isArray(result.content)) return "";

  return result.content
    .filter(
      (item): item is { type: "text"; text: string } =>
        isRecord(item) && item.type === "text" && typeof item.text === "string",
    )
    .map((item) => item.text)
    .join("\n")
    .trim();
}

function normalizeYuqueDocument(
  rawPayload: unknown,
  requestedUrl: string,
  maxContentChars: number,
): YuqueMcpDocument {
  if (typeof rawPayload === "string") {
    return {
      title: "语雀文档",
      content: truncateContent(rawPayload, maxContentChars),
      url: requestedUrl,
    };
  }

  if (!isRecord(rawPayload)) {
    throw new Error("yuque_get_doc 返回的文档不是对象或文本。");
  }

  if (rawPayload.success === false || rawPayload.ok === false) {
    throw new Error(readString(rawPayload, "error") || "语雀 MCP 返回读取失败。");
  }

  const payload = isRecord(rawPayload.data) ? rawPayload.data : rawPayload;
  if (payload.ok === false) {
    throw new Error(readString(payload, "error") || "语雀 MCP 返回读取失败。");
  }

  const title =
    readString(payload, "title") || readString(payload, "name") || "语雀文档";
  const content =
    readString(payload, "body") ||
    readString(payload, "content") ||
    readString(payload, "markdown");

  if (!content) {
    const bodyFile = readString(payload, "body_file");
    throw new Error(
      bodyFile
        ? "语雀 MCP 只返回了临时文件路径，没有按 body_file=false 返回正文。"
        : "语雀 MCP 响应中缺少 body/content/markdown 正文。",
    );
  }

  return {
    title,
    content: truncateContent(content, maxContentChars),
    url: readString(payload, "url") || requestedUrl,
  };
}

function normalizeYuqueSearchResult(
  rawPayload: unknown,
  maxResults: number,
): YuqueMcpSearchResult {
  if (!isRecord(rawPayload)) {
    throw new Error("yuque_search 返回的搜索结果不是对象。");
  }

  if (rawPayload.success === false || rawPayload.ok === false) {
    throw new Error(readString(rawPayload, "error") || "语雀 MCP 返回搜索失败。");
  }

  const payload = isRecord(rawPayload.data) ? rawPayload.data : rawPayload;
  if (payload.success === false || payload.ok === false) {
    throw new Error(readString(payload, "error") || "语雀 MCP 返回搜索失败。");
  }

  if (!Array.isArray(payload.results)) {
    throw new Error("yuque_search 响应中缺少 results 数组。");
  }

  const results: YuqueMcpSearchItem[] = [];
  for (const item of payload.results) {
    if (!isRecord(item)) continue;

    const title = readString(item, "title");
    const url = readString(item, "url");
    if (!title || !url || !isSafeYuqueUrl(url)) continue;

    const score = item.score;
    results.push({
      title,
      url,
      namespace: readString(item, "namespace"),
      path: readString(item, "path"),
      score: typeof score === "number" && Number.isFinite(score) ? score : undefined,
    });

    if (results.length >= maxResults) break;
  }

  const rawTotal = payload.total;
  return {
    total:
      typeof rawTotal === "number" && Number.isFinite(rawTotal)
        ? Math.max(0, Math.trunc(rawTotal))
        : results.length,
    results,
  };
}

function isSafeYuqueUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "yuque.com" || url.hostname.endsWith(".yuque.com")) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function truncateContent(content: string, maxContentChars: number): string {
  if (content.length <= maxContentChars) return content;
  return `${content.slice(0, maxContentChars)}\n\n[正文超过限制，已截断]`;
}

function readString(record: UnknownRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactSecret(message: string, secret: string): string {
  return secret ? message.split(secret).join("[REDACTED]") : message;
}
