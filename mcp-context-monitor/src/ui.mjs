import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';

const POLL_MS = 2000;
const CIRCUMFERENCE = 2 * Math.PI * 28;

const state = {
  connected: false,
  pinnedConversationId: '',
  maxTokens: 512000,
  pollBusy: false,
  pollTimer: null,
  data: null,
  error: '',
};

const $ = (id) => document.getElementById(id);
const fmt = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value)).toLocaleString('en-US') : '--');

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function syncHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute('data-theme', ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function updateSelectOptions(conversations = [], activeTitle = '') {
  const select = $('conv-select');
  const previousValue = state.pinnedConversationId;
  const suffix = activeTitle ? `（当前: ${escapeHtml(activeTitle)}）` : '';
  const optionsHtml = [
    `<option value="">⚡ 自动跟随当前会话${suffix}</option>`,
    ...conversations.map((conv) => {
      const tag = conv.runState === 'RUN_STATE_RUNNING' ? '🟢 ' : conv.isUserConv ? '' : '[子代理] ';
      const label = `${tag}${conv.title || conv.id.slice(0, 8)}`;
      const selected = previousValue === conv.id ? ' selected' : '';
      return `<option value="${escapeHtml(conv.id)}"${selected}>${escapeHtml(label)}</option>`;
    }),
  ];
  select.innerHTML = optionsHtml.join('');
  select.value = previousValue;
}

function render() {
  const data = state.data;
  const max = data?.max || state.maxTokens || 512000;
  const used = data?.used ?? null;
  const pct = used == null ? 0 : Math.min(100, Math.max(0, (used / max) * 100));
  const level = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'normal';

  $('root').setAttribute('data-level', level);
  $('ring-fill').style.strokeDasharray = `${((pct / 100) * CIRCUMFERENCE).toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`;
  $('ring-pct').textContent = used == null ? '--' : `${pct.toFixed(1)}%`;
  $('ctx-numbers').textContent = `${used == null ? '--' : fmt(used)} / ${fmt(max)}`;

  const running = data?.runState === 'RUN_STATE_RUNNING';
  $('run-dot').setAttribute('data-running', running ? 'true' : 'false');
  $('conv-status').textContent = data?.conversationId
    ? `${running ? '运行中 · ' : ''}${data.title || data.conversationId.slice(0, 8)}`
    : '暂无活跃会话';

  for (const btn of document.querySelectorAll('.cap-btn')) {
    btn.setAttribute('data-active', Number(btn.dataset.cap) === max ? 'true' : 'false');
  }

  $('speed-detail').textContent = data?.tps == null
    ? '--'
    : `${data.tps} tok/s${data.stepDurationSec ? ` (${data.stepDurationSec}s)` : ''}`;
  $('model-detail').textContent = data?.model || '--';
  $('step-count').textContent = data?.stepCount != null ? `${data.stepCount} 步` : '--';

  const cacheTokens = data?.cacheReadTokens ?? 0;
  const freshTokens = data?.inputTokens ?? 0;
  const cachePct = used && used > 0 ? Math.min(100, (cacheTokens / used) * 100) : 0;
  const freshPct = used && used > 0 ? Math.max(0, 100 - cachePct) : 0;
  $('cache-rate').textContent = used == null ? '缓存命中 --' : `缓存命中 ${data.cacheRate}%`;
  $('bar-cache').style.width = `${cachePct.toFixed(1)}%`;
  $('bar-fresh').style.width = `${freshPct.toFixed(1)}%`;
  $('cache-tokens').textContent = used == null ? '--' : fmt(cacheTokens);
  $('fresh-tokens').textContent = used == null ? '--' : fmt(freshTokens);
  $('output-tokens').textContent = data?.outputTokens == null && !data?.totalOutputTokens
    ? '--'
    : `${data?.outputTokens == null ? '--' : fmt(data.outputTokens)} / ${fmt(data?.totalOutputTokens || 0)}`;

  $('updated').textContent = data?.polledAt
    ? new Date(data.polledAt).toLocaleTimeString()
    : '--';

  if (Array.isArray(data?.conversations)) {
    updateSelectOptions(data.conversations, data.title || data.conversationId?.slice(0, 8) || '');
  }

  const history = Array.isArray(data?.history) ? [...data.history].reverse().slice(0, 8) : [];
  $('step-list').innerHTML = history.length
    ? history.map((item) => {
        const speed = item.tps != null ? ` · ${item.tps} tok/s` : '';
        return `<div class="step-item">
          <span class="muted">#${escapeHtml(item.step)}</span>
          <span>${fmt(item.used)} ctx</span>
          <span class="muted">+${fmt(item.output)} out${escapeHtml(speed)}</span>
        </div>`;
      }).join('')
    : '<div class="muted">尚无模型生成记录</div>';

  const errBox = $('error-box');
  errBox.hidden = !state.error;
  errBox.textContent = state.error || '';
}

function applyPayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  state.data = payload;
  if (payload.prefs?.maxTokens) {
    state.maxTokens = payload.prefs.maxTokens;
  } else if (payload.max) {
    state.maxTokens = payload.max;
  }
  state.error = '';
  render();
}

const app = new App(
  { name: 'Context Monitor', version: '1.0.0' },
  {},
  { autoResize: true },
);

app.ontoolinput = ({ arguments: args }) => {
  if (args?.conversationId) {
    state.pinnedConversationId = String(args.conversationId);
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyPayload(result.structuredContent);
  }
};

app.addEventListener('hostcontextchanged', (ctx) => {
  syncHostContext(ctx);
});

async function pollNow() {
  if (!state.connected || state.pollBusy) return;
  if (!app.getHostCapabilities()?.serverTools) return;
  state.pollBusy = true;
  try {
    const args = { maxTokens: state.maxTokens };
    if (state.pinnedConversationId) args.conversationId = state.pinnedConversationId;
    const result = await app.callServerTool({
      name: 'poll_context_usage',
      arguments: args,
    });
    if (result?.isError) {
      state.error = result.content?.[0]?.text || '读取上下文数据失败';
      render();
    } else if (result?.structuredContent) {
      applyPayload(result.structuredContent);
    }
  } catch (err) {
    state.error = err?.message || String(err);
    render();
  } finally {
    state.pollBusy = false;
  }
}

$('refresh-btn').addEventListener('click', () => pollNow());

$('conv-select').addEventListener('change', (event) => {
  state.pinnedConversationId = event.target.value || '';
  pollNow();
});

$('cap-buttons').addEventListener('click', async (event) => {
  const btn = event.target.closest('.cap-btn');
  if (!btn) return;
  const nextCap = Number(btn.dataset.cap);
  if (!Number.isFinite(nextCap) || nextCap <= 0) return;
  state.maxTokens = nextCap;
  render();
  if (state.connected && app.getHostCapabilities()?.serverTools) {
    try {
      const args = { maxTokens: nextCap };
      if (state.pinnedConversationId) args.conversationId = state.pinnedConversationId;
      const res = await app.callServerTool({
        name: 'save_monitor_prefs',
        arguments: args,
      });
      if (res?.structuredContent) applyPayload(res.structuredContent);
    } catch {
      // Fallback to local state if saving fails.
    }
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) pollNow();
});

render();

async function boot() {
  try {
    await app.connect();
    state.connected = true;
    syncHostContext(app.getHostContext());

    if (!state.data) {
      await pollNow();
    }

    state.pollTimer = setInterval(() => {
      if (!document.hidden) pollNow();
    }, POLL_MS);
  } catch (err) {
    state.error = err?.message || String(err);
    render();
  }
}

boot();
