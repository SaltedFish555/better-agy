export function createForkController({ app, $, escapeHtml, fmt, getActiveConversationId, getCachedTurns, onForkCreated }) {
  const forkState = {
    open: false,
    loading: false,
    submitting: false,
    loadedForConvId: '',
    turns: [],
    selectedTurn: 0,
    lastCreatedId: '',
    statusText: '',
    statusIsError: false,
  };

  const canFork = () => Boolean(app.getHostCapabilities()?.message);

  function setStatus(text, isError = false) {
    forkState.statusText = text;
    forkState.statusIsError = isError;
    const box = $('fork-status');
    if (!box) return;
    box.hidden = !text;
    box.textContent = text;
    box.setAttribute('data-error', isError ? 'true' : 'false');
  }

  function syncSelectedTurn() {
    if (!forkState.turns.length) {
      forkState.selectedTurn = 0;
      return;
    }
    if (!forkState.turns.some((t) => t.turn === forkState.selectedTurn)) {
      forkState.selectedTurn = forkState.turns.at(-1)?.turn || 0;
    }
  }

  function renderTurnList() {
    const jumpBtn = $('fork-jump-btn');
    if (jumpBtn) jumpBtn.hidden = !forkState.lastCreatedId;
    if (!forkState.open) return;

    const listEl = $('fork-turns');
    const submitBtn = $('fork-submit-btn');
    const copyBtn = $('fork-copy-btn');
    const canSendMessage = canFork();

    if (forkState.loading && !forkState.turns.length) {
      listEl.innerHTML = '<div class="muted" style="padding:6px">正在读取对话轮次…</div>';
      submitBtn.disabled = true;
      copyBtn.disabled = true;
      return;
    }

    if (!forkState.turns.length) {
      listEl.innerHTML = '<div class="muted" style="padding:6px">当前会话暂无可分叉的轮次记录</div>';
      submitBtn.disabled = true;
      copyBtn.disabled = true;
      return;
    }

    listEl.innerHTML = [...forkState.turns].reverse().map((t) => {
      const selected = t.turn === forkState.selectedTurn;
      const time = t.createdAt
        ? new Date(t.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '';
      const ctxTag = t.contextTokens > 0 ? `${Math.round(t.contextTokens / 1000)}K` : '';
      return `<button type="button" class="turn-item" data-turn="${t.turn}" data-selected="${selected ? 'true' : 'false'}">
        <div class="turn-head">
          <span class="turn-badge">第 ${t.turn} 轮</span>
          <span class="muted">${escapeHtml([time, ctxTag].filter(Boolean).join(' · '))}</span>
        </div>
        <div class="turn-user">${escapeHtml(t.userPreview)}</div>
        <div class="turn-reply muted">↳ ${escapeHtml(t.assistantPreview)}</div>
      </button>`;
    }).join('');

    const n = forkState.selectedTurn || forkState.turns.length;
    const rangeLabel = n > 1 ? `第 1–${n} 轮` : '第 1 轮';
    submitBtn.hidden = !canSendMessage;
    submitBtn.disabled = forkState.submitting || !canSendMessage;
    submitBtn.textContent = forkState.submitting
      ? '正在分叉…'
      : `原生分叉${rangeLabel}`;
    copyBtn.disabled = forkState.submitting;

    if (!canSendMessage && !forkState.statusText) {
      setStatus('当前为全局视图：请从对话右侧栏打开面板，或使用「复制上下文」。');
    }
  }

  function turnsSignature(turns) {
    return turns.map((t) => `${t.turn}:${t.endStep}:${t.contextTokens}`).join('|');
  }

  function applyCachedTurns(convId, turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const prevLatest = forkState.turns.at(-1)?.turn || 0;
    const convChanged = convId && convId !== forkState.loadedForConvId;
    forkState.turns = turns;
    forkState.loadedForConvId = convId || forkState.loadedForConvId;
    if (convChanged || forkState.selectedTurn === prevLatest || !forkState.selectedTurn) {
      forkState.selectedTurn = turns.at(-1)?.turn || 0;
    } else {
      syncSelectedTurn();
    }
    return true;
  }

  async function loadTurns(force = false) {
    const convId = getActiveConversationId();
    const cached = typeof getCachedTurns === 'function' ? getCachedTurns() : null;
    if (applyCachedTurns(convId, cached)) {
      if (forkState.statusIsError) setStatus('');
      renderTurnList();
      if (!force) return;
    }

    if (!convId || !app.getHostCapabilities()?.serverTools) {
      renderTurnList();
      return;
    }

    forkState.loading = true;
    renderTurnList();
    try {
      const res = await app.callServerTool({
        name: 'list_fork_points',
        arguments: { conversationId: convId },
      });
      if (res?.isError) {
        const msg = res.content?.[0]?.text || 'list_fork_points 返回错误';
        if (!forkState.turns.length) {
          setStatus(`读取轮次失败：${msg}（请重启 MCP Servers 中的 context-monitor_monitor 或重启 Antigravity）`, true);
        }
        return;
      }
      const sc = res?.structuredContent;
      if (Array.isArray(sc?.turns)) {
        applyCachedTurns(sc.conversationId || convId, sc.turns);
        if (forkState.statusIsError) setStatus('');
      }
    } catch (err) {
      if (!forkState.turns.length) {
        setStatus(`读取分叉点失败：${err?.message || String(err)}`, true);
      }
    } finally {
      forkState.loading = false;
      renderTurnList();
    }
  }

  async function buildCurrentPayload() {
    const convId = getActiveConversationId();
    const args = {
      conversationId: convId,
      upToTurn: forkState.selectedTurn || undefined,
    };

    let res = await app.callServerTool({
      name: 'build_fork_prompt',
      arguments: args,
    });
    if (res?.isError || !res?.structuredContent?.prompt) {
      const fallback = await app.callServerTool({
        name: 'poll_context_usage',
        arguments: { action: 'build_fork', ...args },
      });
      if (!fallback?.isError && fallback?.structuredContent?.prompt) {
        res = fallback;
      }
    }
    if (res?.isError || !res?.structuredContent?.prompt) {
      const errText = res?.content?.[0]?.text || '生成分叉上下文失败（请重启 MCP 服务 context-monitor_monitor）';
      throw new Error(errText);
    }
    return res.structuredContent;
  }

  function buildAgentForkMessage(command, range) {
    return [
      `[Context Monitor] 请在终端运行下面的命令原生分叉当前会话（${range}；只做这一件事，不要修改任何文件；若沙箱拦截 localhost 请在沙箱外重跑）：`,
      '',
      '```bash',
      command,
      '```',
      '',
      '然后解析输出的 JSON，按 fork skill 的格式回复：可点击的 `[title](conversation://newConversationId)` 链接、继承的轮次与 forkedAtStepIndex、warnings（如有）。',
    ].join('\n');
  }

  async function handleCreateFork() {
    if (forkState.submitting) return;
    if (!canFork()) {
      setStatus('请在对话右侧栏的 Context Monitor 面板中操作，或改用「复制上下文」。', true);
      return;
    }
    const convId = getActiveConversationId();
    if (!convId) {
      setStatus('尚未识别当前会话，请稍后重试或从对话右侧栏打开面板。', true);
      return;
    }

    forkState.submitting = true;
    forkState.lastCreatedId = '';
    const turn = forkState.selectedTurn || 0;
    const range = turn > 0 ? (turn > 1 ? `第 1–${turn} 轮` : '第 1 轮') : '全部轮次';
    setStatus(`正在调用原生 ForkConversation 分叉${range}…`);
    renderTurnList();
    try {
      const args = { conversationId: convId };
      if (turn > 0) args.upToTurn = turn;
      const res = await app.callServerTool({
        name: 'native_fork',
        arguments: args,
      });
      const sc = res?.structuredContent;
      if (res?.isError || !sc) {
        throw new Error(res?.content?.[0]?.text || 'native_fork 调用失败（请重启 MCP 服务 context-monitor_monitor）');
      }

      if (sc.created) {
        forkState.lastCreatedId = sc.newConversationId;
        const doneTurn = Number(sc.upToTurn) || turn;
        const doneRange = doneTurn > 1 ? `第 1–${doneTurn} 轮` : '第 1 轮';
        const warn = sc.warnings?.length ? `（提示：${sc.warnings.join('；')}）` : '';
        setStatus(`✅ 已原生分叉${doneRange} 为「${sc.title}」（ID: ${sc.newConversationId.slice(0, 8)}），可在左侧会话列表打开。${warn}`);
        return;
      }

      // 自动发现凭据仍失败时，交给当前会话的 Agent 在终端里执行 fork-cli
      if (!sc.needsAgent || !canFork()) {
        throw new Error('当前视图无法委托 Agent 执行，请在对话里输入 /fork 或使用「复制上下文」');
      }
      const sendRes = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: buildAgentForkMessage(sc.command, range) }],
      });
      if (sendRes?.isError) {
        throw new Error('宿主拒绝发送消息（请确认当前在对话右侧面板内操作）');
      }
      setStatus(`📨 ${sc.reason || '插件无法直接调用'}，已请当前会话的 Agent 原生分叉${range}，完成后会在对话里回复新会话链接。`);
    } catch (err) {
      setStatus(`Fork 失败：${err?.message || String(err)}`, true);
    } finally {
      forkState.submitting = false;
      renderTurnList();
    }
  }

  function fallbackExecCopy(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    } finally {
      area.remove();
    }
    return ok;
  }

  async function handleCopyPayload() {
    if (forkState.submitting) return;
    forkState.submitting = true;
    setStatus('正在复制到系统剪贴板…');
    renderTurnList();
    try {
      const convId = getActiveConversationId();
      const args = {
        action: 'copy_fork',
        conversationId: convId,
        upToTurn: forkState.selectedTurn || undefined,
      };
      const serverCopy = await app.callServerTool({
        name: 'poll_context_usage',
        arguments: args,
      });
      if (!serverCopy?.isError && serverCopy?.structuredContent?.copied) {
        const sc = serverCopy.structuredContent;
        const range = sc.upToTurn > 1 ? `第 1–${sc.upToTurn} 轮` : '第 1 轮';
        setStatus(`📋 已复制${range}完整上下文到剪贴板（约 ${fmt(sc.approxTokens)} tokens）。`);
        return;
      }

      const payload = await buildCurrentPayload();
      if (!fallbackExecCopy(payload.prompt)) {
        throw new Error(serverCopy?.content?.[0]?.text || '剪贴板写入被限制，请重启 MCP 服务 context-monitor_monitor');
      }
      const range = payload.upToTurn > 1 ? `第 1–${payload.upToTurn} 轮` : '第 1 轮';
      setStatus(`📋 已复制${range}完整上下文到剪贴板（约 ${fmt(payload.approxTokens)} tokens）。`);
    } catch (err) {
      setStatus(`复制失败：${err?.message || String(err)}`, true);
    } finally {
      forkState.submitting = false;
      renderTurnList();
    }
  }

  function setOpen(nextOpen) {
    forkState.open = Boolean(nextOpen);
    $('fork-drawer').hidden = !forkState.open;
    $('fork-toggle-btn').setAttribute('data-active', forkState.open ? 'true' : 'false');
    $('fork-toggle-btn').setAttribute('aria-expanded', forkState.open ? 'true' : 'false');
    if (forkState.open) {
      loadTurns(true);
    }
  }

  $('fork-toggle-btn').addEventListener('click', () => setOpen(!forkState.open));
  $('fork-turns').addEventListener('click', (event) => {
    const item = event.target.closest('.turn-item');
    if (!item) return;
    forkState.selectedTurn = Number(item.dataset.turn);
    renderTurnList();
  });
  $('fork-submit-btn').addEventListener('click', handleCreateFork);
  $('fork-copy-btn').addEventListener('click', handleCopyPayload);
  $('fork-jump-btn').addEventListener('click', () => {
    if (forkState.lastCreatedId && typeof onForkCreated === 'function') {
      onForkCreated(forkState.lastCreatedId);
    }
  });

  return {
    onDataUpdated(payload) {
      if (!payload) return;
      const beforeKey = `${forkState.loadedForConvId}|${turnsSignature(forkState.turns)}`;
      const updated = applyCachedTurns(payload.conversationId || '', payload.turns);
      const afterKey = `${forkState.loadedForConvId}|${turnsSignature(forkState.turns)}`;
      if (updated && afterKey !== beforeKey) {
        renderTurnList();
      } else if (forkState.open && payload.conversationId && payload.conversationId !== forkState.loadedForConvId) {
        loadTurns(true);
      }
    },
    refreshCapabilities() {
      renderTurnList();
    },
  };
}
