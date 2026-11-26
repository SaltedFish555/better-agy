# Antigravity Context Monitor (MCP App 插件)

适用于 **Antigravity 2.35.2+** 的官方本地 MCP App 插件，无需开启 CDP 远程调试端口或修改宿主应用文件。

## 功能

- **上下文占用圆环**：实时展示当前会话上下文比例（`<75%` 正常、`>=75%` 警告、`>=90%` 危险），默认 **`512K`**，支持 `200K` / `256K` / `512K` / `1M` 上限切换并持久化。
- **核心指标**：展示 `Cache Read`（缓存命中）与 `Fresh Input`（新增输入）占比、本步/累计输出 token、步骤平均 `tok/s` 速度与实际响应 `model` 标识。
- **自动跟随当前会话**：每 2 秒轮询本地 `transcript.jsonl` 与 `annotations/*.pbtxt`，切换会话后自动跟随真实会话名，也支持下拉框手动锁定指定会话。

## 打开方式

1. **右侧辅助面板（推荐）**：点击对话界面右侧辅助面板顶部的 **`+`** 按钮，选择 **Context Monitor** 即可常驻查看。
2. **左侧全局栏**：点击左侧边栏的 **Context Monitor**。
3. **对话内唤起**：在对话中直接让助手调用 `open_context_monitor`（例如输入“打开上下文监控面板”）。

## 开发与重新构建

插件默认构建并安装到 `~/.gemini/config/plugins/context-monitor/`：

```bash
cd mcp-context-monitor
npm install
npm run build
```

重新打开面板即可加载最新 `app.html`；若修改了 `src/server.mjs`，可在 Antigravity 的 **MCP Servers** 设置中重启 `context-monitor_monitor` 服务。
