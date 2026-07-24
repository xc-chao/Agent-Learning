import type { Metadata } from "next";
import type { ReactNode } from "react";

import "./globals.css";

export const metadata: Metadata = {
  title: "Yuque Agent Lab",
  description: "一个用于学习 Tool Calling 与 Agent Loop 的最小语雀聊天应用",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  /*
   * Next.js 会先在服务端生成 HTML，再由浏览器中的 React 完成 hydration。
   * 某些浏览器扩展会在 React 启动前给 <html> 注入属性，例如日志中的
   * data-qdd-ajax-interceptor-installed。这个属性不是应用生成的，因此服务端
   * 与客户端快照会产生无害差异。这里仅忽略根节点属性差异；组件内部的真实
   * hydration 问题仍然会正常报警。
   */
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
