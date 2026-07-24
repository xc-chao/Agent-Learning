"use client";

/**
 * 学习导航 · 第 6 站：浏览器入口
 *
 * 运行时，用户首先进入这个页面：HomePage -> sendMessage -> POST /api/chat。
 * 学习时建议最后再读本文件，因为它主要负责 UI 状态，Agent 核心在 lib/agent.ts。
 * 完整阅读路线和逐步数据快照见项目根目录 LEARNING_GUIDE.md。
 */

/*
 * App Router 页面默认是 Server Component。这个页面需要 useState、事件处理和
 * fetch，因此用 "use client" 声明为 Client Component。服务端仍会预渲染首屏，
 * 浏览器随后通过 hydration 为静态 HTML 绑定交互行为。
 */

import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import type {
  AgentResult,
  AgentTrace,
  ChatMessage,
  ModelMode,
} from "@/lib/agent-types";

// id 只用于 React 列表渲染，不会发送给模型；模型只需要 role 和 content。
type UiMessage = ChatMessage & { id: string };

// 首屏数据是固定值，确保服务端预渲染和客户端第一次渲染完全一致。
const INITIAL_MESSAGES: UiMessage[] = [
  {
    id: "welcome",
    role: "assistant",
    content:
      "你好，我是一个只有语雀读取工具的小 Agent。给我一个语雀文档链接，我会先调用工具读取，再根据结果回答。",
  },
];

const EXAMPLE_PROMPT =
  "请读取 https://demo.yuque.com/agent-course/refund-guide，并总结退款申请时限和审核规则。";

// 没有真实 trace 时显示的学习提示；真实执行结果由后端 Agent 返回。
const GUIDE_STEPS = [
  ["01", "模型判断", "模型结合消息和工具描述，决定回答还是调用工具。"],
  ["02", "生成调用", "模型只生成结构化参数，不会亲自执行函数。"],
  ["03", "程序执行", "后端校验参数并运行 read_yuque_doc。"],
  ["04", "再次推理", "工具结果回填给模型，模型据此组织最终答案。"],
] as const;

export default function HomePage() {
  // messages 是用户看到的公开对话；system/tool 消息只保存在服务端。
  const [messages, setMessages] = useState<UiMessage[]>(INITIAL_MESSAGES);
  const [draft, setDraft] = useState("");
  // traces 驱动右侧教学面板，不参与下一轮聊天上下文。
  const [traces, setTraces] = useState<AgentTrace[]>([]);
  const [mode, setMode] = useState<ModelMode>("mock");
  const [isLoading, setIsLoading] = useState(false);
  const messageEndRef = useRef<HTMLDivElement>(null);

  // 每次新增消息或显示加载状态后，把聊天区域滚动到底部。
  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  /**
   * 前端发送流程：
   * 1. 立即把用户消息放到界面；
   * 2. 只把 role/content POST 给 /api/chat；
   * 3. 后端完整运行 Agent Loop；
   * 4. 接收最终答案和 trace，再一次性更新界面。
   *
   * 当前是非流式版本，所以等待期间只显示 loading。后续学习 SSE 时，
   * 可以把第 4 步改为逐事件读取。
   */
  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const content = draft.trim();
    if (!content || isLoading) return;

    const userMessage: UiMessage = {
      // Date.now() 只在用户提交事件后执行，不参与首屏 SSR，因此不是 hydration 警告来源。
      id: `user-${Date.now()}`,
      role: "user",
      content,
    };
    const nextMessages = [...messages, userMessage];

    setMessages(nextMessages);
    setDraft("");
    setTraces([]);
    setIsLoading(true);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // 丢弃仅供 UI 使用的 id，保持 API 消息结构最小化。
          messages: nextMessages.map(({ role, content: messageContent }) => ({
            role,
            content: messageContent,
          })),
        }),
      });
      const payload = (await response.json()) as AgentResult & { error?: string };

      if (!response.ok) {
        throw new Error(payload.error || "请求失败，请稍后重试。 ");
      }

      setTraces(payload.traces);
      setMode(payload.mode);
      // 函数式更新可确保使用提交请求之后的最新消息状态。
      setMessages((current) => [
        ...current,
        {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          content: payload.answer,
        },
      ]);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "请求失败，请稍后重试。";

      // 把失败信息也作为 assistant 气泡展示，避免错误只存在于控制台。
      setMessages((current) => [
        ...current,
        {
          id: `error-${Date.now()}`,
          role: "assistant",
          content: `执行失败：${message}`,
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  }

  // Enter 提交；Shift + Enter 保留 textarea 的换行行为。
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-mark">YA</div>
        <div className="brand-copy">
          <strong>Yuque Agent Lab</strong>
          <span>从一次工具调用理解 Agent</span>
        </div>
        <div className="header-badges">
          <span className="status-badge">
            <i aria-hidden="true" />
            {mode === "mock"
              ? "Mock 模式"
              : mode === "volcengine-responses"
                ? "豆包 Responses"
                : "Chat Completions"}
          </span>
          <span className="tool-badge">1 个 Tool</span>
        </div>
      </header>

      <div className="workspace">
        <section className="chat-panel" aria-label="聊天区域">
          <div className="section-heading">
            <div>
              <p className="eyebrow">CONVERSATION</p>
              <h1>语雀文档助手</h1>
            </div>
            <button
              className="ghost-button"
              type="button"
              onClick={() => {
                setMessages(INITIAL_MESSAGES);
                setTraces([]);
              }}
            >
              清空对话
            </button>
          </div>

          <div className="message-list" aria-live="polite">
            {messages.map((message) => (
              <article
                className={`message-row ${message.role}`}
                key={message.id}
              >
                <div className="avatar">
                  {message.role === "assistant" ? "A" : "你"}
                </div>
                <div className="message-content">
                  <span className="message-author">
                    {message.role === "assistant" ? "Agent" : "You"}
                  </span>
                  <div className="message-bubble">{message.content}</div>
                </div>
              </article>
            ))}

            {isLoading && (
              <article className="message-row assistant">
                <div className="avatar">A</div>
                <div className="message-content">
                  <span className="message-author">Agent</span>
                  <div className="message-bubble thinking">
                    <span />
                    <span />
                    <span />
                  </div>
                </div>
              </article>
            )}
            <div ref={messageEndRef} />
          </div>

          <div className="composer-wrap">
            <button
              className="example-button"
              type="button"
              onClick={() => setDraft(EXAMPLE_PROMPT)}
              disabled={isLoading}
            >
              填入示例问题
            </button>
            <form className="composer" onSubmit={sendMessage}>
              <textarea
                aria-label="输入消息"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="粘贴语雀链接，然后告诉 Agent 你想了解什么…"
                rows={3}
                maxLength={8_000}
                disabled={isLoading}
              />
              <div className="composer-footer">
                <span>Enter 发送 · Shift + Enter 换行</span>
                <button
                  className="send-button"
                  type="submit"
                  disabled={!draft.trim() || isLoading}
                >
                  {isLoading ? "执行中" : "发送"}
                  <span aria-hidden="true">→</span>
                </button>
              </div>
            </form>
          </div>
        </section>

        <aside className="trace-panel" aria-label="Agent 执行轨迹">
          <div className="section-heading trace-heading">
            <div>
              <p className="eyebrow">AGENT TRACE</p>
              <h2>执行轨迹</h2>
            </div>
            <span className="live-label">LIVE</span>
          </div>

          <div className="trace-summary">
            <span>核心循环</span>
            <code>model → tool → model</code>
          </div>

          {traces.length === 0 && !isLoading ? (
            <div className="guide-list">
              {GUIDE_STEPS.map(([number, title, detail]) => (
                <div className="guide-step" key={number}>
                  <span className="step-number">{number}</span>
                  <div>
                    <h3>{title}</h3>
                    <p>{detail}</p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="trace-list">
              {traces.map((trace) => (
                <div
                  className={`trace-card ${trace.status}`}
                  key={trace.id}
                >
                  <div className={`trace-icon ${trace.phase}`}>
                    {trace.phase === "model"
                      ? "M"
                      : trace.phase === "tool_call"
                        ? "T"
                        : trace.phase === "tool_result"
                          ? "R"
                          : "A"}
                  </div>
                  <div>
                    <span className="trace-phase">
                      {phaseLabel(trace.phase)}
                    </span>
                    <h3>{trace.title}</h3>
                    <p>{trace.detail}</p>
                  </div>
                </div>
              ))}
              {isLoading && (
                <div className="trace-card pending">
                  <div className="trace-icon model">M</div>
                  <div>
                    <span className="trace-phase">RUNNING</span>
                    <h3>Agent 正在执行</h3>
                    <p>等待模型判断或工具返回结果…</p>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="tool-contract">
            <span>唯一开放工具</span>
            <strong>read_yuque_doc</strong>
            <code>{`{ "url": "https://…" }`}</code>
          </div>
        </aside>
      </div>
    </main>
  );
}

function phaseLabel(phase: AgentTrace["phase"]): string {
  const labels: Record<AgentTrace["phase"], string> = {
    model: "MODEL",
    tool_call: "TOOL CALL",
    tool_result: "TOOL RESULT",
    answer: "FINAL",
  };

  return labels[phase];
}
