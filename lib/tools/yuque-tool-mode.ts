/** 语雀读工具共用的数据源开关，取和搜索必须保持一致。 */
export function getYuqueToolMode(): "mock" | "mcp" {
  const mode = process.env.YUQUE_TOOL_MODE?.trim() || "mock";
  if (mode === "mock" || mode === "mcp") return mode;

  throw new Error("YUQUE_TOOL_MODE 只能是 mock 或 mcp。");
}