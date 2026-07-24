/**
 * 学习导航 · 第 5 站：HTTP API 入口
 *
 * 浏览器请求到达 POST 后，数据经过 parseMessages 校验，再进入 runAgent。
 * 它负责连接“Web 应用”和“Agent 内核”，但不包含模型决策逻辑。
 * 完整数据流见项目根目录 LEARNING_GUIDE.md。
 */

import { NextResponse } from "next/server";

import type { ChatMessage } from "@/lib/agent-types";
import { runAgent } from "@/lib/agent";

// Tool 在服务端执行，所以这里明确使用 Node.js runtime，而不是浏览器或 Edge。
export const runtime = "nodejs";

/**
 * POST /api/chat 是前端与 Agent 之间的边界：
 * 浏览器只提交普通聊天记录，服务端负责参数校验、注入 system prompt、
 * 调模型、执行工具，再把最终答案和教学轨迹一起返回。
 */
export async function POST(request: Request) {
  try {
    // request.json() 来自外部，类型不可信，因此先按 unknown 接收再校验。
    const body = (await request.json()) as { messages?: unknown };
    const messages = parseMessages(body.messages);
    const result = await runAgent(messages);

    return NextResponse.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "处理对话时发生未知错误。";

    // 服务端保留完整错误便于调试，客户端只收到可读错误信息。
    console.error("[chat-api]", error);

    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/**
 * API 参数校验也是 Agent 安全边界的一部分。
 * 特别注意：这里只允许 user / assistant，拒绝客户端伪造 system / tool 消息，
 * 否则用户可能覆盖系统规则或伪造工具结果。
 */
function parseMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) {
    throw new Error("messages 必须包含 1 至 20 条消息。 ");
  }

  const messages = value.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`第 ${index + 1} 条消息格式错误。`);
    }

    const record = item as Record<string, unknown>;
    if (record.role !== "user" && record.role !== "assistant") {
      throw new Error(`第 ${index + 1} 条消息 role 不受支持。`);
    }

    // 限制单条长度，避免异常请求无限占用上下文和模型费用。
    if (
      typeof record.content !== "string" ||
      !record.content.trim() ||
      record.content.length > 8_000
    ) {
      throw new Error(`第 ${index + 1} 条消息内容必须为 1 至 8000 个字符。`);
    }

    return {
      role: record.role,
      content: record.content.trim(),
    } satisfies ChatMessage;
  });

  if (!messages.some((message) => message.role === "user")) {
    throw new Error("对话中至少需要一条用户消息。 ");
  }

  return messages;
}
