/**
 * 学习导航 · 第 1 站：数据地图
 *
 * 建议最先阅读本文件，先分清浏览器消息、Agent 内部消息、模型回复、
 * 工具调用和最终 API 响应。后续所有文件都围绕这些类型传递数据。
 * 完整示例见项目根目录 LEARNING_GUIDE.md。
 */ 

/**
 * 浏览器与 /api/chat 之间只传 user / assistant 两种公开消息。
 * system prompt 和 tool 消息由服务端维护，不能让浏览器直接伪造。
 */
export type ChatRole = "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/**
 * 模型不会直接执行函数，它只返回一份“调用意图”。
 * arguments 保留为 JSON 字符串，因为多数模型 API 原始返回就是字符串；
 * 真正执行前必须由 Agent 层 JSON.parse 并校验。
 */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/**
 * Agent 内部维护的完整消息协议。
 * - system：开发者给模型的行为规则
 * - user / assistant：正常对话
 * - tool：程序执行工具后回填给模型的观察结果（observation）
 */
export interface AgentMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  toolCalls?: ToolCall[];
  toolCallId?: string;
}

/** 模型可见的 Function Tool JSON Schema，不包含函数实现。 */
export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * Tool Executor 的统一返回。output 会成为下一轮模型看到的 Tool Result；
 * trace 只用于前端执行面板，不发送给模型。
 */
export interface ToolExecution {
  output: unknown;
  trace: {
    title: string;
    detail: string;
    status: "complete" | "error";
  };
}

/**
 * 注册中心中的一项能力：definition 是给模型看的说明书，execute 是服务端函数。
 * Agent 只允许执行注册中心中存在的工具，因此注册中心同时也是服务端白名单。
 */
export interface RegisteredTool {
  definition: ToolDefinition;
  execute(args: Record<string, unknown>): Promise<ToolExecution>;
}

/** 这些阶段只用于可视化执行过程，不属于模型供应商协议。 */
export type AgentTracePhase =
  | "model"
  | "tool_call"
  | "tool_result"
  | "answer";

export interface AgentTrace {
  id: string;
  phase: AgentTracePhase;
  title: string;
  detail: string;
  status: "complete" | "error";
}

/**
 * mock：本地确定性模拟；
 * volcengine-responses：火山方舟豆包 Responses API；
 * openai-compatible：保留的 Chat Completions 兼容模式。
 */
export type ModelMode =
  | "mock"
  | "volcengine-responses"
  | "openai-compatible";

/** /api/chat 最终返回给页面的数据。 */
export interface AgentResult {
  answer: string;
  traces: AgentTrace[];
  mode: ModelMode;
}

/** 统一不同模型实现的返回值，让 Agent Loop 不依赖具体供应商。 */
export interface ModelReply {
  content: string | null;
  toolCalls: ToolCall[];
  /**
   * Responses API 的响应 ID。下一轮通过 previous_response_id 带回，
   * 方舟才能把 function_call_output 接到正确的模型调用和推理上下文后面。
   */
  responseId?: string;
}
