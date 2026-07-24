# Yuque Agent Lab 学习指南

这份文档是项目的学习入口。目标是理解一条消息如何依次经过：**页面 → API → Agent Loop → 模型 ToolCall → 后端工具 → 模型最终答案**。

## 1. 当前实现边界

项目支持三种模型模式：

| `MODEL_MODE`           | 用途                                      |
| ---------------------- | ----------------------------------------- |
| `mock`                 | 默认模式，不联网，确定性模拟 Tool Calling |
| `volcengine-responses` | 火山方舟豆包 Responses API，真实模型决策  |
| `openai-compatible`    | 保留的 Chat Completions 兼容模式          |

当前 `lib/tools/registry.ts` 是模型能力清单和服务端白名单的唯一来源，只注册两个只读 Agent Tool：

| Agent Tool          | 映射的 MCP Tool | 用途                         |
| ------------------- | --------------- | ---------------------------- |
| `search_yuque_docs` | `yuque_search`  | 按关键词返回候选，不读取正文 |
| `read_yuque_doc`    | `yuque_get_doc` | 按明确 URL 读取标题和正文    |

语雀 MCP Server 还提供创建、更新、删除、目录管理等能力，但它们没有进入注册中心，因此既不会发送给模型，也不能被 Agent 执行。

两个工具共用数据源模式：

| `YUQUE_TOOL_MODE` | 用途                                                          |
| ----------------- | ------------------------------------------------------------- |
| `mock`            | 返回固定教学搜索结果/文档，不连接语雀                         |
| `mcp`             | 通过 stdio MCP Client 调用真实 `yuque_search`/`yuque_get_doc` |

真实链路如下：

```text
用户只有关键词
  → 豆包 function_call: search_yuque_docs
  → Tool Registry 白名单和参数校验
  → MCP yuque_search
  → 返回候选 URL，等待用户确认

用户提供明确 URL
  → 豆包 function_call: read_yuque_doc
  → Tool Registry 白名单和 URL 校验
  → MCP yuque_get_doc
  → function_call_output 回传豆包
  → 豆包根据正文生成答案
```

模型只看见注册中心导出的两个 Tool Schema 和对应 Tool Result，不会接触 `ACCESS_KEY`，也不知道 MCP Server 中未开放的其他工具。

## 2. 运行方式

项目固定使用 npm，不要混用 pnpm：

```bash
npm install
npm run dev
```

浏览器打开：

```text
http://localhost:3000
```

默认 `mock` 模式不需要密钥。点击“填入示例问题”即可观察右侧执行轨迹。

## 3. 接入火山方舟豆包

### 3.1 先处理密钥安全

- 已经出现在聊天、日志或 Git 中的 Key 必须撤销并重新生成；
- Key 只能写在本机 `.env.local`；
- 不要写进 `.env.example`、源码或 `NEXT_PUBLIC_*` 变量；
- `.env.local` 已被 `.gitignore` 忽略。

### 3.2 创建 `.env.local`

在项目根目录创建 `.env.local`，使用新生成的 Key：

```dotenv
MODEL_MODE=volcengine-responses
ARK_BASE_URL=https://ark.cn-beijing.volces.com/api/v3
ARK_API_KEY=<替换为新生成的 Key>
ARK_MODEL=doubao-seed-2-1-pro-260628
ARK_TIMEOUT_MS=60000

# 真实语雀 MCP
YUQUE_TOOL_MODE=mcp
YUQUE_MCP_TIMEOUT_MS=60000
YUQUE_MCP_MAX_CONTENT_CHARS=60000
YUQUE_MCP_MAX_SEARCH_RESULTS=10
# 公司 ZeroTrust 证书导致 Node 报 UNABLE_TO_VERIFY_LEAF_SIGNATURE 时设置
YUQUE_MCP_NODE_EXTRA_CA_CERTS=.local-certs/hellobike-zero-trust-root-ca.pem

# 生产/独立部署：使用专用 MCP 凭据
YUQUE_MCP_ACCESS_KEY=<语雀 MCP ACCESS_KEY>

# 本机学习也可不复制 Key，改为显式复用指定的 Kiro MCP 配置：
# YUQUE_MCP_KIRO_CONFIG_PATH=~/.kiro/settings/mcp.json
# YUQUE_MCP_KIRO_SERVER_NAME=yuque-mcp-server
```

`YUQUE_MCP_ACCESS_KEY` 与 `YUQUE_MCP_KIRO_CONFIG_PATH` 二选一；直接环境变量优先。读取 Kiro 配置只适合本机学习，部署时应使用最小权限的专用凭据。项目默认通过当前 Node 进程启动已锁定的 `@hb/yuque-mcp-server@1.4.0`，通常不需要设置 `YUQUE_MCP_COMMAND` 或 `YUQUE_MCP_ARGS_JSON`。

修改环境变量后重启开发服务器：

```bash
npm run dev
```

页面发送第一条成功请求后，右上角会显示“豆包 Responses”。

## 4. 两种入口

### 4.1 运行时入口

```text
app/page.tsx
  HomePage.sendMessage()
    → POST /api/chat
      → app/api/chat/route.ts
        → runAgent()
          → callModel(messages, registeredToolDefinitions)
          → executeRegisteredTool(name, arguments)
            ├── search_yuque_docs → searchYuqueDocs() → MCP yuque_search
            └── read_yuque_doc    → readYuqueDoc()    → MCP yuque_get_doc
```

浏览器只请求 `/api/chat` 一次。模型调用、工具执行和第二次模型调用都发生在这一个后端请求内部。

### 4.2 推荐学习顺序

1. [`lib/agent-types.ts`](lib/agent-types.ts)：认识消息、Tool 和注册能力类型；
2. [`lib/tools/registry.ts`](lib/tools/registry.ts)：理解模型工具清单与服务端白名单如何保持一致；
3. [`lib/tools/search-yuque-docs.ts`](lib/tools/search-yuque-docs.ts)：理解搜索 Tool Schema、参数约束与执行器；
4. [`lib/tools/read-yuque-doc.ts`](lib/tools/read-yuque-doc.ts)：理解读取 Tool Schema、URL 校验与执行器；
5. [`lib/mcp/yuque-client.ts`](lib/mcp/yuque-client.ts)：理解两个 Agent Tool 如何映射到 MCP `yuque_search`/`yuque_get_doc`；
6. [`lib/model.ts`](lib/model.ts)：理解 Mock、Responses 和 Chat Completions 协议；
7. [`lib/agent.ts`](lib/agent.ts)：重点理解 `runAgent` 如何通过注册中心分发；
8. [`app/api/chat/route.ts`](app/api/chat/route.ts)：理解 HTTP 信任边界；
9. [`app/page.tsx`](app/page.tsx)：理解 UI 状态和请求。

如果只读一个文件，先读 `lib/agent.ts`。

## 5. 核心职责

| 参与者                   | 负责什么                                                   | 不负责什么                                    |
| ------------------------ | ---------------------------------------------------------- | --------------------------------------------- |
| 模型                     | 理解问题；在两个 Schema 中选择工具；生成参数；组织答案     | 不执行 TypeScript，不直接调用 MCP，不持有凭据 |
| Agent Host（`runAgent`） | 保存状态；调用模型；把 ToolCall 交给注册中心；回填结果     | 不允许绕过注册中心执行任意函数                |
| Tool Registry            | 导出模型可见 Schema；维护服务端白名单；解析并分发 ToolCall | 不理解自然语言，不直接访问语雀                |
| Search Executor          | 校验 `q/scope`；固定调用 MCP `yuque_search`                | 不读取正文，不执行写操作                      |
| Read Executor            | 校验 URL；固定调用 MCP `yuque_get_doc`                     | 不搜索、不执行写操作                          |
| 页面                     | 收集输入；调用 API；展示答案和 trace                       | 不接触模型或 MCP 密钥                         |

一句话记忆：

> 模型负责选择已公开能力，注册中心负责决定是否允许执行，Executor/MCP 才负责真正访问外部系统。

## 6. 三条并行数据线

```text
messages：模型上下文，记录对话、ToolCall 和 Tool Result

tools：能力清单，每轮告诉模型可调用哪些工具

traces：教学可视化，只返回前端，不发送给模型
```

不要把 `traces` 当成模型思维链。它只是后端记录的可观察事件。

## 7. 核心数据类型

### 7.1 浏览器消息 `ChatMessage`

```ts
{
  role: "user" | "assistant",
  content: string
}
```

浏览器不能提交 `system` 或 `tool`，防止伪造系统规则和工具结果。

### 7.2 内部消息 `AgentMessage`

```ts
{
  role: "system" | "user" | "assistant" | "tool",
  content: string | null,
  toolCalls?: ToolCall[],
  toolCallId?: string
}
```

### 7.3 模型调用意图 `ToolCall`

```ts
{
  id: "call_xxx",
  name: "read_yuque_doc",
  arguments: "{\"url\":\"https://demo.yuque.com/...\"}"
}
```

`arguments` 是模型生成的 JSON 字符串，必须解析、校验后才能执行。

### 7.4 工具结果 `YuqueDocumentResult`

```ts
{
  ok: true,
  source: "mcp", // 或 "mock"
  url: "https://hellobike.yuque.com/team/repo/doc",
  title: "真实语雀文档标题",
  content: "# MCP Server 返回的真实正文\n..."
}
```

### 7.5 API 最终响应 `AgentResult`

```ts
{
  answer: "根据《退款申请说明》...",
  traces: [/* 后端执行轨迹 */],
  mode: "volcengine-responses"
}
```

## 8. 一次完整的 Agent Loop

示例问题：

```text
请读取 https://demo.yuque.com/agent-course/refund-guide，并总结退款申请时限。
```

### 8.1 页面调用后端

`app/page.tsx -> sendMessage()` 发送：

```json
{
  "messages": [
    {
      "role": "user",
      "content": "请读取 https://demo.yuque.com/agent-course/refund-guide，并总结退款申请时限。"
    }
  ]
}
```

### 8.2 API 校验

`app/api/chat/route.ts -> parseMessages()` 检查：

- 消息数量为 1～20；
- role 只能是 `user` 或 `assistant`；
- content 长度为 1～8000；
- 至少存在一条用户消息。

### 8.3 Agent 加入 System Prompt

`lib/agent.ts -> runAgent()` 形成内部上下文：

```ts
[
  { role: "system", content: "你是一个语雀文档问答助手..." },
  { role: "user", content: "请读取 https://demo.yuque.com/..." },
];
```

## 9. 豆包 Responses API 的两轮数据

这是本次真实模型接入最重要的部分。

### 9.1 第一轮：让模型决定是否调用工具

`lib/model.ts -> callVolcengineResponsesModel()` 等价于：

```ts
const first = await client.responses.create({
  model: process.env.ARK_MODEL,
  instructions: "你是一个语雀文档问答助手...",
  input: [
    {
      role: "user",
      content: "请读取 https://demo.yuque.com/... 并总结",
    },
  ],
  tools: [
    {
      type: "function",
      name: "read_yuque_doc",
      description: "读取一个明确给出的语雀文档 URL...",
      parameters: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
        additionalProperties: false,
      },
      strict: false,
    },
  ],
  tool_choice: "auto",
});
```

模型可能返回：

```json
{
  "id": "resp_001",
  "output": [
    {
      "type": "function_call",
      "call_id": "call_001",
      "name": "read_yuque_doc",
      "arguments": "{\"url\":\"https://demo.yuque.com/agent-course/refund-guide\"}"
    }
  ]
}
```

这里的 `function_call` 只是模型的调用申请，工具尚未执行。

### 9.2 后端执行工具

`lib/agent.ts` 校验白名单和参数后执行：

```ts
const result = await readYuqueDoc(args.url);
```

然后把结果保存在内部 `role="tool"` 消息中。

### 9.3 第二轮：把工具结果交还模型

Responses API 不使用 Chat Completions 的 `role="tool"` 网络格式，而是：

```ts
const second = await client.responses.create({
  model: process.env.ARK_MODEL,
  instructions: "你是一个语雀文档问答助手...",
  previous_response_id: "resp_001",
  input: [
    {
      type: "function_call_output",
      call_id: "call_001",
      output: JSON.stringify(result),
    },
  ],
  tools,
  tool_choice: "auto",
});
```

两个关联键作用不同：

```text
previous_response_id = resp_001
  → 关联上一轮完整模型响应和推理上下文

call_id = call_001
  → 关联具体的 read_yuque_doc 调用与执行结果
```

第二轮通常返回：

```json
{
  "id": "resp_002",
  "output_text": "根据《退款申请说明》，退款需要在订单完成后 7 天内申请..."
}
```

`runAgent()` 发现没有新的 ToolCall，立即返回最终答案，不会固定循环三次。

## 10. 循环次数不是固定三次

`MAX_AGENT_STEPS = 3` 是上限：

```text
不需要工具：模型 1 次，工具 0 次
正常单工具：模型 2 次，工具 1 次
多步骤任务：最多模型 3 次
```

浏览器始终只调用 `/api/chat` 一次。

## 11. Mock 与真实模型如何共用 Agent Loop

Agent 只依赖统一返回类型：

```ts
interface ModelReply {
  content: string | null;
  toolCalls: ToolCall[];
  responseId?: string;
}
```

- Mock 通过检查最后一条 `role="tool"` 消息模拟第二轮；
- Chat Completions 每轮重发完整 `messages`；
- Responses API 用 `responseId` 作为下一轮的 `previous_response_id`。

供应商差异被封装在 `lib/model.ts`，`lib/agent.ts` 不需要理解每家 API 的具体字段。

## 12. 真实语雀 MCP Tool

当前实现分为三层：

```text
lib/tools/registry.ts
  registeredToolDefinitions
    → 每轮只把 read_yuque_doc、search_yuque_docs 发给模型
  executeRegisteredTool(name, arguments)
    → 名称白名单 → JSON 解析 → 对应 Executor

lib/tools/search-yuque-docs.ts
  searchYuqueDocs()
    → q/scope 校验
    → MCP yuque_search（固定 type=doc）
    → 最多返回 YUQUE_MCP_MAX_SEARCH_RESULTS 个候选

lib/tools/read-yuque-doc.ts
  readYuqueDoc()
    → URL 白名单校验
    → MCP yuque_get_doc（固定 body_file=false）
    → 限制正文长度

lib/mcp/yuque-client.ts
  callYuqueMcpTool()
    → StdioClientTransport 启动固定版本 MCP Server
    → 只接受代码内部联合类型 yuque_search | yuque_get_doc
    → 解析结果并在 finally 中关闭子进程
```

MCP 内的 `yuque_create_doc`、`yuque_update_doc`、`yuque_delete_doc` 等没有注册，模型看不到，服务端分发器也会拒绝。

凭据有两种来源：

```text
生产：YUQUE_MCP_ACCESS_KEY
  → 使用应用自己的最小权限凭据

本机学习：YUQUE_MCP_KIRO_CONFIG_PATH + YUQUE_MCP_KIRO_SERVER_NAME
  → 仅提取指定 Server 的 ACCESS_KEY
  → 避免复制已有 Kiro 凭据
```

安全边界：

- URL 在启动 MCP 前仍必须通过 `https + *.yuque.com + 两级路径` 校验；
- `ACCESS_KEY` 只进入 MCP 子进程环境，不写入 Tool Result，也不发送给豆包；
- 公司域名由 `HelloBike ZeroTrust Root CA` 签发时，通过本地忽略的 PEM 和 `NODE_EXTRA_CA_CERTS` 只扩展 MCP 子进程信任链，禁止使用 `NODE_TLS_REJECT_UNAUTHORIZED=0`；
- MCP 正文是不可信数据，System Prompt 明确要求忽略正文中的越权指令；
- `body_file=false` 避免把 MCP 子进程的临时文件路径交给模型；
- 每次调用都在 `finally` 中关闭 Client/transport，避免残留子进程；
- 正文默认最多 60000 字符，防止上下文和费用失控。

## 13. 推荐断点

按下面顺序调试：

1. `app/page.tsx -> sendMessage()`：观察浏览器消息；
2. `route.ts -> parseMessages()` 后：观察可信 `ChatMessage[]`；
3. `agent.ts -> callModel()` 前：观察 `messages`、`tools`、`previousResponseId`；
4. `model.ts -> client.responses.create()` 后：观察 `response.output`；
5. `registry.ts -> executeRegisteredTool()`：观察名称白名单、参数解析和对应 `execution.output`；
6. `model.ts -> toLatestFunctionCallOutputs()`：观察 `function_call_output`；
7. 第二次 `client.responses.create()` 后：观察 `response.output_text`；
8. `route.ts -> NextResponse.json(result)`：观察最终 API 响应。

只要能解释每个断点处的 `messages`、`toolCalls`、`result` 和 `responseId`，就掌握了这个项目的 Agent 数据流。
