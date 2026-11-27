# Antigravity Context Monitor & Fork (MCP App 插件)

适用于 **Antigravity 2.35.2+** 的官方本地 MCP App 插件，支持上下文监控与**从任意对话轮次 Fork 新会话**。

## 功能

- **上下文占用圆环**：实时展示当前会话上下文比例（`<75%` 正常、`>=75%` 警告、`>=90%` 危险），默认 **`512K`**，支持 `200K / 256K / 512K / 1M` 上限切换并持久化。
- **核心指标**：展示 `Cache Read`（缓存命中）与 `Fresh Input`（新增输入）占比、本步/累计输出 token、步骤平均 `tok/s` 速度与实际响应 `model` 标识。
- **任意轮次 Fork 分叉**：
  - 点击圆环下方的 **`Fork 会话`** 按钮展开/折叠轮次列表，点选任意历史轮次作为截止分叉点，一键调用原生 `ForkConversation` 复制截至该轮的真实轨迹，或复制上下文；再次点击按钮折叠。
  - 无需手工配置 Language Server 凭据（插件自动读取本机 daemon 凭据）。
  - 在聊天框输入 `/fork`、`/fork list`、`/fork 3` 或 `/fork 3 换方案 B` 直接创建 `【ForkN】原会话标题` 格式的新分支会话并获得跳转链接。
- **自动跟随当前会话**：每 2 秒轮询本地 `transcript.jsonl` 与 `annotations/*.pbtxt`，切换会话后自动跟随真实会话名，也支持下拉框手动锁定指定会话。

## 开发与重新构建

需 **Node.js 20+**，默认构建并安装到 `~/.gemini/config/plugins/context-monitor/`：

```bash
cd mcp-context-monitor
npm install
npm run build
```

重新打开面板即可加载最新 `app.html`；若修改了 `src/server.mjs`，可在 Antigravity 的 **MCP Servers** 设置中重启 `context-monitor_monitor` 服务。

Fork 需要的 Language Server 地址与 CSRF Token 由 `src/ls-credentials.mjs` 自动读取 `~/.gemini/antigravity/daemon/hub_*.json`（只选择进程仍存活的最新一条），因此 Antigravity 重启后无需重新填写；如自动发现失败，可用环境变量 `ANTIGRAVITY_LS_ADDRESS` / `ANTIGRAVITY_CSRF_TOKEN` 兜底覆盖。
