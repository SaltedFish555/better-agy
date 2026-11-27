import fs from 'node:fs/promises';
import path from 'node:path';
import { getBrainDir, listRecentConversations } from './transcript-reader.mjs';

const MAX_PROMPT_CHARS = 60000;

function toInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function extractUserRequestText(raw) {
  const text = String(raw || '');
  const matches = [...text.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi)];
  if (matches.length > 0) {
    return matches.map((m) => m[1].trim()).filter(Boolean).join('\n\n');
  }
  return text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .trim();
}

function summarizeLine(text, maxLen = 72) {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen)}…` : oneLine;
}

function formatToolCall(tc) {
  const name = tc?.name || 'tool';
  if (name === 'update_focus' || name === 'update_steps') return '';
  const args = tc?.args || {};
  const hintKey = ['Path', 'CommandLine', 'query', 'queries', 'ServerName', 'ToolName'].find((k) => args[k]);
  if (!hintKey) return name;
  let val = String(args[hintKey]).replace(/^"|"$/g, '').replace(/\s+/g, ' ').trim();
  if (val.length > 48) val = `${val.slice(0, 48)}…`;
  return `${name}(${val})`;
}

async function resolveConversation(conversationId) {
  const list = await listRecentConversations(25);
  const matched = list.find((item) => item.id === conversationId)
    || list.find((item) => item.isUserConv)
    || list[0]
    || null;
  if (matched) return matched;
  if (conversationId) {
    return { id: conversationId, title: conversationId.slice(0, 8), isUserConv: true };
  }
  return null;
}

export async function parseConversationTurns(conversationId) {
  const conv = await resolveConversation(conversationId);
  if (!conv) {
    return {
      conversationId: null,
      title: '暂无活跃会话',
      model: '',
      transcriptPath: '',
      totalTurns: 0,
      turns: [],
    };
  }

  const transcriptPath = path.join(getBrainDir(), conv.id, '.system_generated', 'logs', 'transcript.jsonl');
  const raw = await fs.readFile(transcriptPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const steps = [];
  for (const line of lines) {
    try {
      steps.push(JSON.parse(line));
    } catch {
      // Ignore incomplete trailing line during streaming.
    }
  }

  const turns = [];
  let current = null;
  let latestModel = '';

  for (const step of steps) {
    const idx = step?.step_index ?? 0;
    if (step?.type === 'USER_INPUT' && step?.source === 'USER_EXPLICIT') {
      const userText = extractUserRequestText(step.content);
      if (!userText) continue;
      current = {
        turn: turns.length + 1,
        startStep: idx,
        endStep: idx,
        createdAt: step.created_at || null,
        userText,
        userPreview: summarizeLine(userText, 64),
        assistantMessages: [],
        toolCalls: [],
        contextTokens: 0,
        model: '',
      };
      turns.push(current);
      continue;
    }

    if (!current) continue;
    current.endStep = idx;

    if (step?.type === 'PLANNER_RESPONSE') {
      const used = toInt(step.input_tokens) + toInt(step.cache_read_tokens);
      if (used > 0) current.contextTokens = used;
      if (step.model) {
        current.model = step.model;
        latestModel = step.model;
      }
      if (Array.isArray(step.tool_calls)) {
        for (const tc of step.tool_calls) {
          const formatted = formatToolCall(tc);
          if (formatted) current.toolCalls.push(formatted);
        }
      }
      const content = String(step.content || '').trim();
      const hasTools = Array.isArray(step.tool_calls) && step.tool_calls.length > 0;
      if (content) {
        current.assistantMessages.push({ stepIndex: idx, text: content, isIntermediate: hasTools });
      }
    }
  }

  return {
    conversationId: conv.id,
    title: conv.title || conv.id.slice(0, 8),
    model: latestModel,
    transcriptPath,
    totalTurns: turns.length,
    turns: turns.map((t) => {
      const finalMsg = [...t.assistantMessages].reverse().find((m) => !m.isIntermediate)
        || t.assistantMessages.at(-1)
        || null;
      return {
        turn: t.turn,
        startStep: t.startStep,
        endStep: t.endStep,
        createdAt: t.createdAt,
        userPreview: t.userPreview,
        userText: t.userText,
        assistantPreview: finalMsg ? summarizeLine(finalMsg.text, 64) : '（无助手最终回复）',
        assistantText: finalMsg ? finalMsg.text : '',
        assistantMessages: t.assistantMessages,
        toolCalls: t.toolCalls,
        contextTokens: t.contextTokens,
        model: t.model,
      };
    }),
  };
}

function truncateText(text, maxChars) {
  if (!text || text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.65);
  const tail = Math.max(0, maxChars - head - 40);
  return `${text.slice(0, head)}\n...[中间已截断，完整内容可查阅原 transcript.jsonl]...\n${tail > 0 ? text.slice(-tail) : ''}`;
}

/** 根据目标轮次选出分叉点：截止轮、下一轮（若有）与默认分支标题。 */
export function selectForkTurn(parsed, upToTurn) {
  if (!parsed?.conversationId || !parsed.turns?.length) {
    throw new Error('当前会话没有可供 Fork 的对话轮次记录');
  }
  const requestedTurn = Number(upToTurn);
  const targetTurn = Number.isInteger(requestedTurn) && requestedTurn >= 1
    ? Math.min(requestedTurn, parsed.totalTurns)
    : parsed.totalTurns;
  const forkTag = targetTurn < parsed.totalTurns
    ? `[Fork #${targetTurn}/${parsed.totalTurns}]`
    : '[Fork]';
  return {
    targetTurn,
    selectedTurns: parsed.turns.slice(0, targetTurn),
    cutoff: parsed.turns[targetTurn - 1],
    nextTurn: parsed.turns[targetTurn] || null,
    forkTitle: `${forkTag} ${parsed.title}`,
  };
}

export async function buildForkPrompt(options = {}) {
  const {
    conversationId,
    upToTurn,
    instruction = '',
  } = options;

  const parsed = await parseConversationTurns(conversationId);
  const { targetTurn, selectedTurns, cutoff, forkTitle } = selectForkTurn(parsed, upToTurn);
  const cutoffStep = cutoff.endStep;

  const sections = [];
  const totalSelected = selectedTurns.length;
  const perOldTurnLimit = totalSelected > 8 ? 2200 : 4500;

  for (let i = 0; i < totalSelected; i += 1) {
    const t = selectedTurns[i];
    const isRecent = i >= totalSelected - 3;
    const replyBudget = isRecent ? 10000 : perOldTurnLimit;
    const lines = [`### 第 ${t.turn} 轮（step #${t.startStep}–#${t.endStep}）`];
    lines.push(`**用户**：\n${truncateText(t.userText, isRecent ? 6000 : 2500)}`);

    if (t.toolCalls.length > 0) {
      const toolList = t.toolCalls.slice(0, 18).join('、');
      const extra = t.toolCalls.length > 18 ? ` 等共 ${t.toolCalls.length} 次调用` : '';
      lines.push(`**关键操作摘要**：${toolList}${extra}`);
    }
    const replyText = t.assistantText || t.assistantMessages.map((m) => m.text).join('\n\n');
    if (replyText) {
      lines.push(`**助手**：\n${truncateText(replyText, replyBudget)}`);
    }

    sections.push(lines.join('\n\n'));
  }

  let historyBody = sections.join('\n\n---\n\n');
  if (historyBody.length > MAX_PROMPT_CHARS) {
    historyBody = truncateText(historyBody, MAX_PROMPT_CHARS);
  }

  const trimmedInstruction = String(instruction || '').trim();
  const nextAction = trimmedInstruction
    ? `## 分支新指令（请基于以上分叉点上下文直接执行）\n\n${trimmedInstruction}`
    : '## 接管要求\n\n你已从上述分叉点继承原会话完整上下文。请用 2–3 句话简明确认你已接管截至该轮的进度与关键结论，**不要擅自修改文件**，直接等待用户的下一步指令。';

  const prompt = [
    `# 会话分支上下文（${forkTitle}）`,
    '',
    `- **来源会话**：${parsed.title} (\`${parsed.conversationId}\`)`,
    `- **分叉位置**：第 ${targetTurn} / ${parsed.totalTurns} 轮（截止 step #${cutoffStep}）`,
    `- **原始日志路径**：\`${parsed.transcriptPath}\`（如需回查某一步工具完整输出，可按需读取）`,
    '- **注意**：此分支只切分对话上下文，不自动回退本地工作区文件变更。',
    '',
    '## 继承的对话历史',
    '',
    historyBody,
    '',
    nextAction,
  ].join('\n');

  return {
    conversationId: parsed.conversationId,
    sourceTitle: parsed.title,
    forkTitle,
    upToTurn: targetTurn,
    totalTurns: parsed.totalTurns,
    endStep: cutoffStep,
    model: cutoff.model || parsed.model || '',
    prompt,
    promptChars: prompt.length,
    approxTokens: Math.round(prompt.length / 3.2),
  };
}
