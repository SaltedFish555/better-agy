# Better AGY — Antigravity Context Monitor & Fork

为 Google Antigravity（**2.35.2+**）桌面端提供实时上下文窗口监控与**任意轮次会话分叉（Fork）**的官方 **MCP App 本地插件**。

## 功能特性

- **上下文占用圆环**：实时计算上下文占用比例（`<75%` 正常绿、`>=75%` 警告黄、`>=90%` 危险红），默认选中 **`512K`**，支持 `200K / 256K / 512K / 1M` 一键切换并持久化保存。
- **核心性能与 Token 指标**：
  - `Cache Read`（缓存读取）与 `Fresh Input`（新增输入）可视化占比及缓存命中率
  - 本步输出 token / 当前会话累计输出 token
  - 单步平均输出速度（`tok/s`）与实际响应模型 ID（`model`）
  - 当前会话的对话轮次与模型调用次数统计
- **任意轮次 Fork 分叉新会话（双入口）**：
  - **面板可视化 Fork**：点击上下文圆环下方的 **`Fork 会话`** 按钮展开/折叠轮次列表，点选任意历史轮次作为截止分叉点（保留截至该轮回复的完整上下文，丢弃之后对话），一键在同项目创建分支会话或复制上下文。
  - **`/fork` 斜杠命令**：在任意对话输入框直接输入 `/fork`、`/fork list`、`/fork 3` 或 `/fork 3 改用方案 B`，自动截断至目标轮次并创建带 `【ForkN】` 前缀（如 `【Fork1】原会话标题`）的同项目新会话，直接返回可点击跳转链接。
- **凭据零配置**：原生 Fork 所需的 Language Server 地址与 CSRF Token 由插件自动读取 `~/.gemini/antigravity/daemon/hub_*.json`，Antigravity 重启后自动跟随，无需手工填写。
- **自动跟随当前会话**：每 2 秒自动轮询本地公开会话日志，左侧栏点击切换会话时自动同步真实会话标题与数据，也支持下拉框手动锁定指定会话。
- **官方原生扩展**：基于 Antigravity MCP App 与 Skill 规范构建，随应用自动加载，不修改 `app.asar`、不破坏应用签名、无需开启远程调试端口。

---

## 快速安装

> **平台与环境**：原生支持 **macOS / Linux**，需本机已安装 **Node.js 20+**。（Windows 用户可将插件内 `mcp_config.json` 的 `command` 改为 `"node"` 并直接传入 `"${PLUGIN_ROOT}/bin/server.mjs"` 使用。）

### 方式一：从 GitHub Release 一键安装（免构建）

下载**最新 Release**（当前为 `v1.0.1`）中的 `context-monitor-plugin.zip` 并解压到 `~/.gemini/config/plugins/`。`latest` 链接始终指向最新正式版；如需固定版本，把 URL 中的 `latest` 换成对应 tag（例如 `v1.0.1`）：

```bash
mkdir -p ~/.gemini/config/plugins
curl -fL https://github.com/SaltedFish555/better-agy/releases/latest/download/context-monitor-plugin.zip -o /tmp/context-monitor-plugin.zip
unzip -o /tmp/context-monitor-plugin.zip -d ~/.gemini/config/plugins/
chmod +x ~/.gemini/config/plugins/context-monitor/bin/run-server.sh ~/.gemini/config/plugins/context-monitor/bin/server.mjs ~/.gemini/config/plugins/context-monitor/bin/fork-cli.mjs
rm -f /tmp/context-monitor-plugin.zip
# 确认版本（当前应为 1.0.1）
grep '"version"' ~/.gemini/config/plugins/context-monitor/plugin.json
```

> **覆盖升级后必须重启**：解压只更新磁盘文件，正在运行的旧 MCP 进程不会自动切换。请在 Antigravity 的 **MCP Servers** 设置中重启 `context-monitor_monitor`（或重启 Antigravity），然后重新打开面板。

### 方式二：从源码构建安装

```bash
git clone https://github.com/SaltedFish555/better-agy.git
cd better-agy/mcp-context-monitor
npm install
npm run build
```

`npm run build` 会自动使用 `esbuild` 将服务端、`fork-cli` 与前端单文件打包并安装到 `~/.gemini/config/plugins/context-monitor/`。

---

## 使用方法

1. **监控上下文**：点击对话窗口**右侧辅助面板顶部的 `+` 按钮**选择 **Context Monitor** 常驻查看（或点击左侧栏的 **Context Monitor**）。
2. **面板点选 Fork**：点击圆环下方的 **`Fork 会话`** 展开轮次列表，选中任意历史轮次后点击「原生分叉第 1–N 轮」；再次点击按钮即可折叠。
3. **斜杠命令 Fork**：在对话输入框输入 `/fork list` 查看轮次，或直接输入 `/fork 2 换另一种思路实现` 从第 2 轮分叉新会话。
4. **插件管理**：在 Antigravity 的 **Skills & Customizations → Plugins** 页面可随时启停或卸载 `context-monitor`。
