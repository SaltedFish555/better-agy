import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { readConversationMetrics } from './transcript-reader.mjs';
import { buildForkPrompt, parseConversationTurns } from './fork-builder.mjs';
import { createNativeFork, isCredentialError } from './fork-service.mjs';

const APP_URI = 'ui://context-monitor/app.html';
const MIME_TYPE = 'text/html;profile=mcp-app';
const DEFAULT_MAX_TOKENS = 512000;
const PREFS_VERSION = 2;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML_PATH = process.env.CONTEXT_MONITOR_HTML || path.resolve(__dirname, '../ui/app.html');

function resolveDataDir() {
  const arg = process.argv.find((item) => item.startsWith('--data-dir='));
  if (arg) return arg.slice('--data-dir='.length);
  return process.env.PLUGIN_DATA || path.resolve(__dirname, '../.data');
}

const PREFS_FILE = path.join(resolveDataDir(), 'prefs.json');

async function loadPrefs() {
  try {
    const raw = await fs.readFile(PREFS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.version !== PREFS_VERSION) {
      return { version: PREFS_VERSION, maxTokens: DEFAULT_MAX_TOKENS };
    }
    const maxTokens = Number(parsed?.maxTokens);
    return {
      version: PREFS_VERSION,
      maxTokens: Number.isFinite(maxTokens) && maxTokens >= 32000 ? Math.round(maxTokens) : DEFAULT_MAX_TOKENS,
    };
  } catch {
    return { version: PREFS_VERSION, maxTokens: DEFAULT_MAX_TOKENS };
  }
}

async function savePrefs(nextPrefs) {
  const current = await loadPrefs();
  const maxTokens = Number(nextPrefs?.maxTokens);
  const merged = {
    ...current,
    version: PREFS_VERSION,
    ...(Number.isFinite(maxTokens) && maxTokens >= 32000 ? { maxTokens: Math.round(maxTokens) } : {}),
  };
  await fs.mkdir(path.dirname(PREFS_FILE), { recursive: true });
  await fs.writeFile(PREFS_FILE, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

function copyTextToOsClipboard(text) {
  const candidates = process.platform === 'darwin'
    ? [['/usr/bin/pbcopy', []]]
    : process.platform === 'win32'
      ? [['clip', []]]
      : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];

  return new Promise((resolve, reject) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= candidates.length) {
        reject(new Error('未找到可用的系统剪贴板命令'));
        return;
      }
      const [cmd, cmdArgs] = candidates[idx++];
      const child = spawn(cmd, cmdArgs, {
        stdio: ['pipe', 'ignore', 'ignore'],
        env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
      });
      let failed = false;
      child.on('error', () => {
        if (failed) return;
        failed = true;
        tryNext();
      });
      child.on('close', (code) => {
        if (failed) return;
        if (code === 0) resolve();
        else {
          failed = true;
          tryNext();
        }
      });
      child.stdin.end(text, 'utf8');
    };
    tryNext();
  });
}

function formatSummaryText(metrics) {
  if (!metrics?.conversationId || metrics.used == null) {
    return 'Context Monitor 已就绪（当前会话尚无已完成模型步骤数据）。';
  }
  const usedStr = metrics.used.toLocaleString('en-US');
  const maxStr = metrics.max.toLocaleString('en-US');
  const speedStr = metrics.tps == null ? '--' : `${metrics.tps} tok/s`;
  const modelStr = metrics.model || '--';
  return [
    `会话: ${metrics.title} (${metrics.conversationId})`,
    `Context: ${usedStr} / ${maxStr} (${metrics.pct}%) [缓存命中 ${metrics.cacheRate}%]`,
    `Speed: ${speedStr} | Model: ${modelStr}`,
  ].join('\n');
}

const server = new Server(
  { name: 'context-monitor', version: '1.0.0' },
  { capabilities: { tools: {}, resources: {} } },
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Context Monitor',
      description: 'Antigravity 上下文窗口与生成速度实时监控面板',
      mimeType: MIME_TYPE,
      _meta: {
        ui: { prefersBorder: false },
      },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const text = await fs.readFile(HTML_PATH, 'utf8');
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: MIME_TYPE,
        text,
        _meta: {
          ui: { prefersBorder: false },
        },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'open_context_monitor',
      title: 'Context Monitor',
      description: '打开上下文窗口监控面板，查看会话上下文占用圆环、缓存命中、输出速度 (tok/s) 与实际响应模型。参数均可省略。',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: {
            type: 'string',
            description: '可选会话 UUID；省略时自动选择最近活跃会话。',
          },
        },
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['model', 'app'],
        },
        'ui/resourceUri': APP_URI,
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Context Monitor' },
            { type: 'global', title: 'Context Monitor' },
          ],
        },
      },
    },
    {
      name: 'poll_context_usage',
      title: 'Poll Context Usage',
      description: '读取指定或最近活跃会话的最新上下文监控数据。',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: { type: 'string' },
          maxTokens: { type: 'number' },
          action: { type: 'string' },
          upToTurn: { type: 'number' },
          instruction: { type: 'string' },
        },
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'save_monitor_prefs',
      title: 'Save Monitor Preferences',
      description: '保存上下文上限偏好设置。',
      inputSchema: {
        type: 'object',
        properties: {
          maxTokens: { type: 'number' },
        },
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'list_fork_points',
      title: 'List Fork Points',
      description: '列出指定或当前会话的所有可分叉对话轮次。',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: { type: 'string' },
        },
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'build_fork_prompt',
      title: 'Build Fork Prompt',
      description: '截断至指定轮次并生成用于创建分支会话的完整上下文。',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: { type: 'string' },
          upToTurn: { type: 'number' },
          instruction: { type: 'string' },
        },
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'native_fork',
      title: 'Native Fork',
      description: '自动读取本机 Language Server 凭据并调用原生 ForkConversation 分叉会话；凭据不可用时返回 CLI 命令供 Agent 执行。',
      inputSchema: {
        type: 'object',
        properties: {
          conversationId: { type: 'string' },
          upToTurn: { type: 'number' },
          instruction: { type: 'string' },
        },
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  if (name === 'native_fork') {
    const delegate = (reason) => {
      const turnArg = Number(args.upToTurn) >= 1 ? ` --turn ${Math.round(Number(args.upToTurn))}` : '';
      const convArg = args.conversationId ? ` --conversation-id ${args.conversationId}` : '';
      return {
        content: [{ type: 'text', text: `${reason}，需由 Agent 执行 fork-cli` }],
        structuredContent: {
          created: false,
          needsAgent: true,
          reason,
          command: `node "${path.join(__dirname, 'fork-cli.mjs')}" --create${convArg}${turnArg}`,
        },
      };
    };
    let result;
    try {
      result = await createNativeFork({
        conversationId: args.conversationId,
        turn: args.upToTurn,
        instruction: args.instruction || '',
      });
    } catch (err) {
      if (isCredentialError(err)) {
        return delegate(`未能自动连接 Language Server（${err?.message || String(err)}）`);
      }
      throw err;
    }
    return {
      content: [{ type: 'text', text: `已原生分叉第 1–${result.upToTurn} 轮：${result.newConversationId}` }],
      structuredContent: { created: true, ...result },
    };
  }

  if (name === 'list_fork_points') {
    const parsed = await parseConversationTurns(args.conversationId);
    const structured = {
      conversationId: parsed.conversationId,
      title: parsed.title,
      totalTurns: parsed.totalTurns,
      turns: parsed.turns.map((t) => ({
        turn: t.turn,
        startStep: t.startStep,
        endStep: t.endStep,
        createdAt: t.createdAt,
        contextTokens: t.contextTokens,
        userPreview: t.userPreview,
        assistantPreview: t.assistantPreview,
      })),
    };
    return {
      content: [{ type: 'text', text: `${parsed.title}: 共 ${parsed.totalTurns} 轮` }],
      structuredContent: structured,
    };
  }

  if (name === 'build_fork_prompt') {
    const payload = await buildForkPrompt({
      conversationId: args.conversationId,
      upToTurn: args.upToTurn,
      instruction: args.instruction || '',
    });
    return {
      content: [{ type: 'text', text: `已生成截至第 ${payload.upToTurn} 轮的 Fork 上下文（约 ${payload.approxTokens} tokens）` }],
      structuredContent: payload,
    };
  }

  if (name === 'save_monitor_prefs') {
    const prefs = await savePrefs(args);
    const metrics = await readConversationMetrics(args.conversationId, prefs.maxTokens);
    return {
      content: [{ type: 'text', text: JSON.stringify(prefs) }],
      structuredContent: { ...metrics, prefs },
    };
  }

  if (name === 'open_context_monitor' || name === 'poll_context_usage') {
    if (args.action === 'build_fork' || args.action === 'copy_fork') {
      const payload = await buildForkPrompt({
        conversationId: args.conversationId,
        upToTurn: args.upToTurn,
        instruction: args.instruction || '',
      });
      if (args.action === 'copy_fork') {
        await copyTextToOsClipboard(payload.prompt);
        return {
          content: [{ type: 'text', text: `已复制第 1–${payload.upToTurn} 轮上下文到剪贴板` }],
          structuredContent: {
            copied: true,
            upToTurn: payload.upToTurn,
            totalTurns: payload.totalTurns,
            approxTokens: payload.approxTokens,
          },
        };
      }
      return {
        content: [{ type: 'text', text: `已生成截至第 ${payload.upToTurn} 轮的 Fork 上下文（约 ${payload.approxTokens} tokens）` }],
        structuredContent: payload,
      };
    }
    const prefs = await loadPrefs();
    const maxTokens = Number(args.maxTokens) > 0 ? Number(args.maxTokens) : prefs.maxTokens;
    const [metrics, parsedTurns] = await Promise.all([
      readConversationMetrics(args.conversationId, maxTokens),
      parseConversationTurns(args.conversationId).catch(() => null),
    ]);
    const turns = Array.isArray(parsedTurns?.turns)
      ? parsedTurns.turns.map((t) => ({
          turn: t.turn,
          startStep: t.startStep,
          endStep: t.endStep,
          createdAt: t.createdAt,
          contextTokens: t.contextTokens,
          userPreview: t.userPreview,
          assistantPreview: t.assistantPreview,
        }))
      : [];
    return {
      content: [{ type: 'text', text: formatSummaryText(metrics) }],
      structuredContent: { ...metrics, turns, prefs },
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

const transport = new StdioServerTransport();
await server.connect(transport);
