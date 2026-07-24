/**
 * 第二个只读 Agent Tool：按关键词搜索语雀文档。
 * 模型看到的是 search_yuque_docs，后端固定映射到 MCP yuque_search。
 */

import type {
  RegisteredTool,
  ToolDefinition,
  ToolExecution,
} from "@/lib/agent-types";
import {
  searchYuqueDocumentsViaMcp,
  type YuqueMcpSearchItem,
} from "@/lib/mcp/yuque-client";
import { getYuqueToolMode } from "@/lib/tools/yuque-tool-mode";

export const SEARCH_YUQUE_DOCS_TOOL_NAME = "search_yuque_docs";

export const searchYuqueDocsTool: ToolDefinition = {
  type: "function",
  function: {
    name: SEARCH_YUQUE_DOCS_TOOL_NAME,
    description:
      "按关键词搜索语雀文档，返回候选文档标题、URL、路径和匹配分数；不读取正文。多个候选时应先让用户确认，再调用 read_yuque_doc。",
    parameters: {
      type: "object",
      properties: {
        q: {
          type: "string",
          description: "搜索关键词，长度 2 到 100 个字符",
        },
        scope: {
          type: "string",
          description:
            "可选搜索范围，格式为 team/repo，例如 qsi4ef/wc3trn",
        },
      },
      required: ["q"],
      additionalProperties: false,
    },
  },
};

export type YuqueDocumentSearchResult =
  | {
      ok: true;
      source: "mock" | "mcp";
      query: string;
      scope?: string;
      total: number;
      results: YuqueMcpSearchItem[];
    }
  | {
      ok: false;
      query: string;
      scope?: string;
      error: string;
    };

const MOCK_SEARCH_RESULTS: YuqueMcpSearchItem[] = [
  {
    title: "退款申请说明（模拟语雀文档）",
    url: "https://demo.yuque.com/agent-course/refund-guide",
    namespace: "demo/agent-course",
    path: "Agent 课程/退款申请说明",
    score: 100,
  },
];

export async function searchYuqueDocs(
  rawQuery: string,
  rawScope?: string,
): Promise<YuqueDocumentSearchResult> {
  const query = rawQuery.trim();
  const scope = rawScope?.trim() || undefined;

  if (query.length < 2 || query.length > 100) {
    return {
      ok: false,
      query,
      scope,
      error: "搜索参数无效：q 长度必须在 2 到 100 个字符之间。",
    };
  }

  if (scope && !isYuqueScope(scope)) {
    return {
      ok: false,
      query,
      scope,
      error: "搜索参数无效：scope 必须是 team/repo 格式。",
    };
  }

  if (getYuqueToolMode() === "mock") {
    await new Promise((resolve) => setTimeout(resolve, 250));
    return {
      ok: true,
      source: "mock",
      query,
      scope,
      total: MOCK_SEARCH_RESULTS.length,
      results: MOCK_SEARCH_RESULTS,
    };
  }

  try {
    const result = await searchYuqueDocumentsViaMcp(query, scope);
    return {
      ok: true,
      source: "mcp",
      query,
      scope,
      total: result.total,
      results: result.results,
    };
  } catch (error) {
    return {
      ok: false,
      query,
      scope,
      error:
        error instanceof Error ? error.message : "语雀 MCP 返回了未知错误。",
    };
  }
}

/** 注册中心使用的搜索执行器，只允许 q/scope，不透传 token、type 等 MCP 参数。 */
export const searchYuqueDocsRegisteredTool: RegisteredTool = {
  definition: searchYuqueDocsTool,
  async execute(args): Promise<ToolExecution> {
    const hasUnexpectedParameter = Object.keys(args).some(
      (key) => key !== "q" && key !== "scope",
    );
    if (
      typeof args.q !== "string" ||
      (args.scope !== undefined && typeof args.scope !== "string") ||
      hasUnexpectedParameter
    ) {
      const error =
        "工具参数校验失败：q 必须是字符串，scope 只能是可选字符串。";
      return {
        output: { ok: false, query: "", error },
        trace: { title: "语雀文档搜索失败", detail: error, status: "error" },
      };
    }

    const result = await searchYuqueDocs(args.q, args.scope);
    return {
      output: result,
      trace: result.ok
        ? {
            title: "语雀文档搜索成功",
            detail: `共匹配 ${result.total} 项，本次向模型返回 ${result.results.length} 个候选。`,
            status: "complete",
          }
        : {
            title: "语雀文档搜索失败",
            detail: result.error,
            status: "error",
          },
    };
  },
};

export function isYuqueScope(value: string): boolean {
  if (value.length > 200 || /[\s?#]/u.test(value)) return false;
  const parts = value.split("/");
  return parts.length === 2 && parts.every((part) => part.length > 0);
}
