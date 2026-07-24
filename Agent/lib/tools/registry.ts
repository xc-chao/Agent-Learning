/**
 * Agent Tool Registry：模型可见工具清单、服务端白名单和执行分发的唯一来源。
 *
 * MCP Server 即使提供十几个工具，也只有放进 REGISTERED_TOOLS 的能力才会：
 * 1. 作为 Tool Schema 发给模型；
 * 2. 被 Agent Host 允许执行。
 */

import type {
  RegisteredTool,
  ToolDefinition,
  ToolExecution,
} from "@/lib/agent-types";
import { readYuqueDocRegisteredTool } from "@/lib/tools/read-yuque-doc";
import { searchYuqueDocsRegisteredTool } from "@/lib/tools/search-yuque-docs";

// 当前白名单刻意只开放两个只读工具。创建、更新、删除等 MCP Tool 不在这里。
const REGISTERED_TOOLS: readonly RegisteredTool[] = [
  readYuqueDocRegisteredTool,
  searchYuqueDocsRegisteredTool,
];

const toolRegistry = new Map<string, RegisteredTool>();
for (const tool of REGISTERED_TOOLS) {
  const name = tool.definition.function.name;
  if (toolRegistry.has(name)) {
    throw new Error(`Tool Registry 存在重复工具名：${name}`);
  }
  toolRegistry.set(name, tool);
}

/** 每轮真正传给模型的 Tool Schema，天然与服务端白名单保持一致。 */
export const registeredToolDefinitions: readonly ToolDefinition[] =
  REGISTERED_TOOLS.map((tool) => tool.definition);

export function getRegisteredToolNames(): string[] {
  return [...toolRegistry.keys()];
}

/**
 * 服务端统一分发入口：先查白名单，再解析模型生成的 JSON，最后交给具体执行器。
 */
export async function executeRegisteredTool(
  toolName: string,
  argumentsJson: string,
): Promise<ToolExecution> {
  const tool = toolRegistry.get(toolName);
  if (!tool) {
    throw new Error(`模型请求了未开放的工具：${toolName || "未知"}`);
  }

  let args: unknown;
  try {
    args = JSON.parse(argumentsJson) as unknown;
  } catch {
    return invalidArgumentsExecution(toolName, "工具参数不是有效的 JSON。");
  }

  if (!isRecord(args)) {
    return invalidArgumentsExecution(toolName, "工具参数必须是 JSON 对象。");
  }

  return tool.execute(args);
}

function invalidArgumentsExecution(
  toolName: string,
  error: string,
): ToolExecution {
  return {
    output: { ok: false, error },
    trace: {
      title: `${toolName} 参数校验失败`,
      detail: error,
      status: "error",
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
