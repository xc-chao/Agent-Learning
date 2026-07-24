/**
 * 学习导航 · 第 3 站：模型适配层
 *
 * 本文件把项目内部统一的 AgentMessage / ToolDefinition 转换成供应商协议。
 * 当前支持三种模式：
 * - mock：不联网，确定性模拟 Tool Calling；
 * - volcengine-responses：火山方舟豆包 Responses API；
 * - openai-compatible：旧的 Chat Completions 兼容模式。
 */

import OpenAI from "openai";
import type {
  EasyInputMessage,
  FunctionTool,
  ResponseFunctionToolCall,
  ResponseInputItem,
} from "openai/resources/responses/responses";

import type {
  AgentMessage,
  ModelMode,
  ModelReply,
  ToolCall,
  ToolDefinition,
} from "@/lib/agent-types";
import {
  isYuqueDocumentUrl,
  READ_YUQUE_DOC_TOOL_NAME,
} from "@/lib/tools/read-yuque-doc";
import { SEARCH_YUQUE_DOCS_TOOL_NAME } from "@/lib/tools/search-yuque-docs";

interface ChatCompletionsResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
}

/** 从环境变量选择 Mock、方舟 Responses 或旧 Chat Completions 模式。 */
export function getModelMode(): ModelMode {
  const mode = process.env.MODEL_MODE?.trim() || "mock";

  if (
    mode === "mock" ||
    mode === "volcengine-responses" ||
    mode === "openai-compatible"
  ) {
    return mode;
  }

  throw new Error(
    `不支持的 MODEL_MODE：${mode}。请使用 mock、volcengine-responses 或 openai-compatible。`,
  );
}

/**
 * 模型适配层统一入口。
 * previousResponseId 仅供 Responses API 串联 function_call 和后续
 * function_call_output；其他模式直接忽略。
 */
export async function callModel(
  messages: AgentMessage[],
  tools: ToolDefinition[],
  previousResponseId?: string,
): Promise<ModelReply> {
  const mode = getModelMode();

  if (mode === "mock") {
    return callMockModel(messages);
  }

  if (mode === "volcengine-responses") {
    return callVolcengineResponsesModel(
      messages,
      tools,
      previousResponseId,
    );
  }

  return callOpenAiCompatibleModel(messages, tools);
}

/**
 * Mock 模型是一个确定性的两状态模拟器：
 * - 最后一条不是 tool：从用户消息找 URL，并生成 tool call；
 * - 最后一条是 tool：读取工具结果并生成最终答案。
 */
function callMockModel(messages: AgentMessage[]): ModelReply {
  const lastMessage = messages.at(-1);

  if (lastMessage?.role === "tool") {
    return buildMockAnswer(lastMessage.content);
  }

  const latestUserMessage = [...messages]
    .reverse()
    .find((message) => message.role === "user");
  const userText = latestUserMessage?.content ?? "";
  const url = extractYuqueUrl(userText);

  if (url) {
    return {
      content: null,
      toolCalls: [
        {
          id: `mock-call-${Date.now()}`,
          name: READ_YUQUE_DOC_TOOL_NAME,
          arguments: JSON.stringify({ url }),
        },
      ],
    };
  }

  const query = extractMockSearchQuery(userText);
  if (query) {
    const scope = extractYuqueScope(userText);
    return {
      content: null,
      toolCalls: [
        {
          id: `mock-call-${Date.now()}`,
          name: SEARCH_YUQUE_DOCS_TOOL_NAME,
          arguments: JSON.stringify({ q: query, ...(scope ? { scope } : {}) }),
        },
      ],
    };
  }

  return {
    content:
      "请提供完整语雀文档 URL 以读取正文，或者明确告诉我要搜索的关键词。",
    toolCalls: [],
  };
}

/** 模拟模型根据工具 observation 生成回答。真实模式下这一步由大模型完成。 */
function buildMockAnswer(toolContent: string | null): ModelReply {
  if (!toolContent) {
    return {
      content: "工具没有返回内容，请检查参数后重试。",
      toolCalls: [],
    };
  }

  try {
    const result = JSON.parse(toolContent) as Record<string, unknown>;

    if (result.ok !== true) {
      return {
        content: `工具执行失败：${String(result.error ?? "未知错误")}`,
        toolCalls: [],
      };
    }

    if (Array.isArray(result.results)) {
      const items = result.results
        .filter(
          (item): item is Record<string, unknown> =>
            typeof item === "object" && item !== null && !Array.isArray(item),
        )
        .slice(0, 5)
        .map(
          (item, index) =>
            `${index + 1}. ${String(item.title ?? "未命名文档")}\n   ${String(item.url ?? "")}`,
        );
      const total = Number(result.total ?? items.length);

      return {
        content:
          items.length > 0
            ? `共找到 ${total} 个候选文档，前 ${items.length} 个如下：\n\n${items.join("\n\n")}\n\n请确认要读取哪一个文档。`
            : "没有找到匹配的语雀文档，请更换关键词或指定 team/repo 搜索范围。",
        toolCalls: [],
      };
    }

    const title = String(result.title ?? "未命名文档");
    const url = String(result.url ?? "");

    return {
      content: `根据《${title}》，关键信息如下：\n\n1. 退款申请需要在订单完成后的 7 天内提交，超期会进入人工复核。\n2. 未使用的服务可以全额退款；部分使用的服务会扣除实际使用费用。\n3. 审核通常需要 1 至 3 个工作日。\n4. 申请时应提供订单号和退款原因，服务异常时建议附上截图。\n\n来源：${url}`,
      toolCalls: [],
    };
  } catch {
    return {
      content: "工具结果不是有效的 JSON，无法继续处理。",
      toolCalls: [],
    };
  }
}

/** Mock 模式只做确定性意图识别，真实模式由豆包理解自然语言。 */
function extractMockSearchQuery(text: string): string | null {
  const match = text.match(
    /(?:搜索|查找|找一下)(?:语雀(?:文档)?)?[：:\s]*(.+)$/u,
  );
  if (!match?.[1]) return null;

  const scope = extractYuqueScope(text);
  const query = match[1]
    .replace(scope ?? "", "")
    .replace(/^(?:关键词|关于)[：:\s]*/u, "")
    .replace(/[。！？]+$/u, "")
    .trim();

  return query.length >= 2 ? query.slice(0, 100) : null;
}

function extractYuqueScope(text: string): string | undefined {
  const match = text.match(
    /(?:^|[\s（(])([a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+)(?=$|[\s，。；、）)])/u,
  );
  return match?.[1];
}

/** 从自然语言中提取并复用工具层的 URL 安全规则。 */
function extractYuqueUrl(text: string): string | null {
  /*
   * URL 后面经常直接跟中文说明，例如“https://...，请总结”。
   * `\s` 无法把中文标点当作边界，因此需要显式排除中英文句子分隔符，
   * 否则 URL 构造器会把后续问题当成路径并进行百分号编码。
   */
  const candidates =
    text.match(/https?:\/\/[^\s<>"'，。；！？、）】》」』,;]+/giu) ?? [];

  for (const candidate of candidates) {
    const normalized = candidate.replace(/[).!?]+$/u, "");
    if (isYuqueDocumentUrl(normalized)) {
      return normalized;
    }
  }

  return null;
}

/**
 * 火山方舟 Responses API 适配器。
 *
 * 第一轮：input=公开对话，模型可能输出 function_call。
 * 后续轮：previous_response_id=上一轮响应 ID，input 只提交最新的
 * function_call_output。方舟据此恢复之前的函数调用和推理上下文。
 */
async function callVolcengineResponsesModel(
  messages: AgentMessage[],
  tools: ToolDefinition[],
  previousResponseId?: string,
): Promise<ModelReply> {
  const apiKey = process.env.ARK_API_KEY?.trim();
  const model = process.env.ARK_MODEL?.trim();
  const baseURL = (
    process.env.ARK_BASE_URL?.trim() ||
    "https://ark.cn-beijing.volces.com/api/v3"
  ).replace(/\/$/, "");

  if (!apiKey || !model) {
    throw new Error(
      "方舟模型缺少配置：请在 .env.local 中设置 ARK_API_KEY 和 ARK_MODEL。",
    );
  }

  const client = new OpenAI({
    apiKey,
    baseURL,
    timeout: readArkTimeout(),
    // 避免一次页面请求在网络失败时等待过多轮自动重试。
    maxRetries: 1,
  });

  const input = previousResponseId
    ? toLatestFunctionCallOutputs(messages)
    : toInitialResponsesInput(messages);

  try {
    const response = await client.responses.create({
      model,
      // previous_response_id 不会继承 instructions，因此每轮都重新发送。
      instructions: getSystemInstructions(messages),
      input,
      tools: toResponsesTools(tools),
      tool_choice: "auto",
      previous_response_id: previousResponseId,
    });

    if (response.error) {
      throw new Error(`方舟模型返回错误：${response.error.message}`);
    }

    const toolCalls: ToolCall[] = response.output
      .filter(isResponseFunctionCall)
      .map((call) => ({
        // function_call_output 必须使用 call_id，而不是 output item 的 id。
        id: call.call_id,
        name: call.name,
        arguments: call.arguments,
      }));

    return {
      content: response.output_text?.trim() || null,
      toolCalls,
      responseId: response.id,
    };
  } catch (error) {
    throw normalizeModelError(error, "方舟 Responses API");
  }
}

/** 把项目内部嵌套的 ToolDefinition 转成 Responses API 的扁平 FunctionTool。 */
function toResponsesTools(tools: ToolDefinition[]): FunctionTool[] {
  return tools.map((tool) => ({
    type: "function",
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters,
    // 当前 Schema 已声明 required 和 additionalProperties；关闭严格模式兼容更多模型。
    strict: false,
  }));
}

/** 首轮只发送公开对话；system prompt 单独通过 instructions 传递。 */
function toInitialResponsesInput(messages: AgentMessage[]): EasyInputMessage[] {
  const input = messages.flatMap<EasyInputMessage>((message) => {
    if (
      (message.role !== "user" && message.role !== "assistant") ||
      message.toolCalls?.length ||
      !message.content
    ) {
      return [];
    }

    return [{ role: message.role, content: message.content }];
  });

  if (!input.some((message) => message.role === "user")) {
    throw new Error("方舟 Responses API 首轮输入中缺少用户消息。");
  }

  return input;
}

/**
 * 找到最近一次 assistant function_call 之后的 Tool 结果，并转换成
 * Responses API 要求的 function_call_output。
 */
function toLatestFunctionCallOutputs(
  messages: AgentMessage[],
): ResponseInputItem.FunctionCallOutput[] {
  const lastToolCallIndex = messages.findLastIndex(
    (message) => message.role === "assistant" && !!message.toolCalls?.length,
  );

  if (lastToolCallIndex < 0) {
    throw new Error("无法回填工具结果：没有找到对应的模型 function_call。");
  }

  const outputs = messages
    .slice(lastToolCallIndex + 1)
    .flatMap<ResponseInputItem.FunctionCallOutput>((message) => {
      if (message.role !== "tool") {
        return [];
      }

      if (!message.toolCallId) {
        throw new Error("无法回填工具结果：tool 消息缺少 toolCallId。");
      }

      return [
        {
          type: "function_call_output",
          call_id: message.toolCallId,
          output: message.content ?? "",
        },
      ];
    });

  if (outputs.length === 0) {
    throw new Error("无法回填工具结果：没有找到 function_call_output。");
  }

  return outputs;
}

function getSystemInstructions(messages: AgentMessage[]): string | undefined {
  return (
    messages.find((message) => message.role === "system")?.content ?? undefined
  );
}

function isResponseFunctionCall(
  item: { type: string },
): item is ResponseFunctionToolCall {
  return item.type === "function_call";
}

function readArkTimeout(): number {
  const rawValue = process.env.ARK_TIMEOUT_MS?.trim() || "60000";
  const timeout = Number(rawValue);

  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > 300_000) {
    throw new Error("ARK_TIMEOUT_MS 必须是 1000 到 300000 之间的整数。");
  }

  return timeout;
}

/**
 * 保留旧 Chat Completions 适配器，方便对照两套协议。
 * 它使用 assistant.tool_calls + role=tool，而非 Responses 的
 * function_call + function_call_output。
 */
async function callOpenAiCompatibleModel(
  messages: AgentMessage[],
  tools: ToolDefinition[],
): Promise<ModelReply> {
  const apiKey = process.env.MODEL_API_KEY?.trim();
  const model = process.env.MODEL_NAME?.trim();
  const baseUrl = (
    process.env.MODEL_BASE_URL?.trim() || "https://api.openai.com/v1"
  ).replace(/\/$/, "");

  if (!apiKey || !model) {
    throw new Error(
      "真实模型模式缺少配置：请设置 MODEL_API_KEY 和 MODEL_NAME。",
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: messages.map(toChatCompletionsMessage),
        tools,
        tool_choice: "auto",
        temperature: 0.2,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`模型请求失败，HTTP 状态码 ${response.status}。`);
    }

    const payload = (await response.json()) as ChatCompletionsResponse;
    const message = payload.choices?.[0]?.message;

    if (!message) {
      throw new Error("模型响应中没有 assistant message。");
    }

    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map(
      (call, index) => ({
        id: call.id || `tool-call-${index + 1}`,
        name: call.function?.name || "",
        arguments: call.function?.arguments || "{}",
      }),
    );

    return {
      content: typeof message.content === "string" ? message.content : null,
      toolCalls,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("模型请求超过 30 秒，已取消。", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function toChatCompletionsMessage(
  message: AgentMessage,
): Record<string, unknown> {
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_call_id: message.toolCallId,
      content: message.content ?? "",
    };
  }

  if (message.role === "assistant" && message.toolCalls?.length) {
    return {
      role: "assistant",
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: {
          name: call.name,
          arguments: call.arguments,
        },
      })),
    };
  }

  return {
    role: message.role,
    content: message.content ?? "",
  };
}

function normalizeModelError(error: unknown, provider: string): Error {
  if (error instanceof OpenAI.APIError) {
    return new Error(
      `${provider} 请求失败（HTTP ${error.status ?? "未知"}）：${error.message}`,
      { cause: error },
    );
  }

  if (error instanceof Error) {
    return error;
  }

  return new Error(`${provider} 请求失败：未知错误。`);
}
