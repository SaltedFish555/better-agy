# Better AGY — Antigravity Context Monitor

为 Google Antigravity（**2.35.2+**）桌面端提供实时上下文窗口占用、缓存命中率、生成速度（`tok/s`）与实际响应模型的官方 **MCP App 本地插件**。

## 功能特性

- **上下文占用圆环**：实时计算上下文占用比例（`<75%` 正常绿、`>=75%` 警告黄、`>=90%` 危险红），默认选中 **`512K`**，支持 `200K / 256K / 512K / 1M` 一键切换并持久化保存。
- **核心性能与 Token 指标**：
  - `Cache Read`（缓存读取）与 `Fresh Input`（新增输入）可视化占比及缓存命中率
  - 本步输出 token / 当前会话累计输出 token
  - 单步平均输出速度（`tok/s`）与实际响应模型 ID（`model`）
  - 最近模型步骤上下文增长轨迹
- **自动跟随当前会话**：每 2 秒自动轮询本地公开会话日志，左侧栏点击切换会话时自动同步真实会话标题与数据，也支持下拉框手动锁定指定会话。
- **官方原生扩展**：基于 Antigravity MCP App 规范构建，随应用自动加载，不修改 `app.asar`、不破坏应用签名、无需开启远程调试端口。

---

## 快速安装

> **前置要求**：本机已安装 **Node.js 22+**。

### 方式一：从 GitHub Release 一键安装（免构建）

下载最新 Release 中的 `context-monitor-plugin.zip` 并解压到 `~/.gemini/config/plugins/`：

```bash
mkdir -p ~/.gemini/config/plugins
curl -fL https://github.com/SaltedFish555/better-agy/releases/latest/download/context-monitor-plugin.zip -o /tmp/context-monitor-plugin.zip
unzip -o /tmp/context-monitor-plugin.zip -d ~/.gemini/config/plugins/
chmod +x ~/.gemini/config/plugins/context-monitor/bin/run-server.sh ~/.gemini/config/plugins/context-monitor/bin/server.mjs
rm -f /tmp/context-monitor-plugin.zip
```

### 方式二：从源码构建安装

```bash
git clone https://github.com/SaltedFish555/better-agy.git
cd better-agy/mcp-context-monitor
npm install
npm run build
```

`npm run build` 会自动使用 `esbuild` 将服务端与前端单文件打包并安装到 `~/.gemini/config/plugins/context-monitor/`。

---

## 使用方法

1. 打开 **Antigravity** 任意对话窗口。
2. 点击窗口**右侧辅助面板顶部的 `+` 按钮**，选择 **Context Monitor** 即可常驻查看（或点击左侧主导航栏的 **Context Monitor**）。
3. 也可在对话中直接输入“打开上下文监控面板”唤起工具视图。
4. 如需开关或卸载插件，可在 Antigravity 的 **Skills & Customizations → Plugins** 页面管理 `context-monitor`。
