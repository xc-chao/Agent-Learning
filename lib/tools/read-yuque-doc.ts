/**
 * 学习导航 · 第 2 站：语雀文档读取工具
 *
 * 重点区分 readYuqueDocTool（给模型看的 Schema）和 readYuqueDoc（程序执行的函数）。
 * 模型只能提出调用请求，真正的读取和安全校验永远由服务端代码完成。
 * 完整工具数据示例见项目根目录 LEARNING_GUIDE.md。
 */

import type {
  RegisteredTool,
  ToolDefinition,
  ToolExecution,
} from "@/lib/agent-types";
import { readYuqueDocumentViaMcp } from "@/lib/mcp/yuque-client";
import { getYuqueToolMode } from "@/lib/tools/yuque-tool-mode";

// 使用常量避免 Schema、白名单校验和工具实现之间出现名称拼写不一致。
export const READ_YUQUE_DOC_TOOL_NAME = "read_yuque_doc";

/**
 * 这是给模型看的“工具说明书”，不是可执行函数。
 * description 帮助模型判断何时调用；parameters 用 JSON Schema 约束参数形状。
 * 模型最终只会返回类似 { url: "https://..." } 的调用意图。
 */
export const readYuqueDocTool: ToolDefinition = {
  type: "function",
  function: {
    name: READ_YUQUE_DOC_TOOL_NAME,
    description:
      "读取一个明确给出的语雀文档 URL，返回文档标题和正文。没有 URL 时不要调用。",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "完整的 HTTPS 语雀文档地址",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
};

/**
 * 判别联合（discriminated union）：调用方先判断 ok，TypeScript 就能自动知道
 * 当前结果包含 title/content，还是包含 error。source 便于学习时辨认真实数据源。
 */
export type YuqueDocumentResult =
  | {
      ok: true;
      source: "mock" | "mcp";
      url: string;
      title: string;
      content: string;
    }
  | {
      ok: false;
      url: string;
      error: string;
    };

// 保留 Mock 数据源，便于没有公司 MCP 凭据时继续学习 Agent Loop。
const MOCK_DOCUMENT = `# 退款申请说明

## 申请时限
用户需要在订单完成后的 7 天内提交退款申请。超过 7 天的申请将进入人工复核。

## 审核规则
1. 未使用的服务可以申请全额退款。
2. 已部分使用的服务会按实际使用量扣除费用。
3. 提交后通常会在 1 至 3 个工作日内完成审核。

## 申请材料
申请时需要提供订单号、退款原因；涉及服务异常时，建议同时上传相关截图。`;

/**
 * 工具参数来自模型，不能直接信任。这里使用域名白名单限制只能访问语雀：
 * - 强制 HTTPS；
 * - 拒绝 URL 中的用户名/密码；
 * - 要求至少包含知识库和文档两级路径。
 * MCP Server 发起真实网络请求前仍保留这层校验，以降低 SSRF 风险。
 */
export function isYuqueDocumentUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const isYuqueHost =
      url.hostname === "yuque.com" || url.hostname.endsWith(".yuque.com");

    return (
      url.protocol === "https:" &&
      isYuqueHost &&
      !url.username &&
      !url.password &&
      url.pathname.split("/").filter(Boolean).length >= 2
    );
  } catch {
    return false;
  }
}

/**
 * 程序真正执行的 Tool：
 * - YUQUE_TOOL_MODE=mock：返回固定教学文档；
 * - YUQUE_TOOL_MODE=mcp：通过 stdio MCP Client 调用 yuque_get_doc。
 *
 * 无论选择哪种数据源，Agent Loop 都只看到统一的 YuqueDocumentResult。
 */
export async function readYuqueDoc(
  rawUrl: string,
): Promise<YuqueDocumentResult> {
  const url = rawUrl.trim();

  if (!isYuqueDocumentUrl(url)) {
    return {
      ok: false,
      url,
      error: "URL 无效：只允许读取 HTTPS 的 yuque.com 文档地址。",
    };
  }

  const normalizedUrl = new URL(url).toString();
  const mode = getYuqueToolMode();

  if (mode === "mock") {
    // 短暂延迟让界面能观察到工具执行阶段。
    await new Promise((resolve) => setTimeout(resolve, 350));
    return {
      ok: true,
      source: "mock",
      url: normalizedUrl,
      title: "退款申请说明（模拟语雀文档）",
      content: MOCK_DOCUMENT,
    };
  }

  try {
    const document = await readYuqueDocumentViaMcp(normalizedUrl);
    return {
      ok: true,
      source: "mcp",
      url: document.url,
      title: document.title,
      content: document.content,
    };
  } catch (error) {
    return {
      ok: false,
      url: normalizedUrl,
      error:
        error instanceof Error ? error.message : "语雀 MCP 返回了未知错误。",
    };
  }
}

/** 注册中心使用的服务端执行器：负责参数校验、调用函数和生成可视化摘要。 */
export const readYuqueDocRegisteredTool: RegisteredTool = {
  definition: readYuqueDocTool,
  async execute(args): Promise<ToolExecution> {
    if (
      typeof args.url !== "string" ||
      Object.keys(args).some((key) => key !== "url")
    ) {
      const error = "工具参数校验失败：只允许一个字符串类型的 url 参数。";
      return {
        output: { ok: false, url: "", error },
        trace: { title: "语雀文档读取失败", detail: error, status: "error" },
      };
    }

    const result = await readYuqueDoc(args.url);
    return {
      output: result,
      trace: result.ok
        ? {
            title: "语雀文档读取成功",
            detail: `已获取《${result.title}》，正文共 ${result.content.length} 个字符。`,
            status: "complete",
          }
        : {
            title: "语雀文档读取失败",
            detail: result.error,
            status: "error",
          },
    };
  },
};
