import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { discoverLsCredentials } from './ls-credentials.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_MAX_TOKENS = 512000;

export function getBrainDir() {
  return process.env.AGY_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
}

function getAnnotationsDir() {
  return process.env.AGY_ANNOTATIONS_DIR || path.join(path.dirname(getBrainDir()), 'annotations');
}

function unescapeProtoString(raw) {
  const bytes = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== '\\') {
      const encoded = Buffer.from(raw[i], 'utf8');
      for (const b of encoded) bytes.push(b);
      continue;
    }
    i += 1;
    if (i >= raw.length) break;
    const esc = raw[i];
    if (esc >= '0' && esc <= '7') {
      let oct = esc;
      if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      bytes.push(parseInt(oct, 8) & 0xff);
    } else if (esc === 'x' && i + 2 < raw.length) {
      bytes.push(parseInt(raw.slice(i + 1, i + 3), 16) & 0xff);
      i += 2;
    } else if (esc === 'n') bytes.push(10);
    else if (esc === 'r') bytes.push(13);
    else if (esc === 't') bytes.push(9);
    else if (esc === '"' || esc === "'" || esc === '\\') bytes.push(esc.charCodeAt(0));
    else {
      const encoded = Buffer.from(esc, 'utf8');
      for (const b of encoded) bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

async function readAnnotationPbtxt(conversationId) {
  try {
    const filePath = path.join(getAnnotationsDir(), `${conversationId}.pbtxt`);
    const pbtxt = await fs.readFile(filePath, 'utf8');
    const titleMatch = pbtxt.match(/(?:^|\s)title:\s*"((?:[^"\\]|\\.)*)"/);
    const viewMatch = pbtxt.match(/last_user_view_time:\s*\{\s*seconds:\s*(\d+)(?:\s+nanos:\s*(\d+))?\s*\}/);
    const archived = /(?:^|\s)archived:\s*true\b/.test(pbtxt);
    const title = titleMatch ? unescapeProtoString(titleMatch[1]).trim() : '';
    const lastUserViewMs = viewMatch
      ? Number(viewMatch[1]) * 1000 + Math.round(Number(viewMatch[2] || 0) / 1e6)
      : 0;
    return { title, lastUserViewMs, archived };
  } catch {
    return { title: '', lastUserViewMs: 0, archived: false };
  }
}

function toInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function cleanPreview(raw) {
  if (!raw) return '';
  let text = String(raw);
  const match = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (match) text = match[1];
  text = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > 56 ? `${text.slice(0, 56)}…` : text;
}

async function fetchConversationMetaMap() {
  const map = new Map();
  let credentials = null;
  try {
    credentials = (await discoverLsCredentials())[0] || null;
  } catch {
    credentials = null;
  }
  if (!credentials) return map;
  try {
    const res = await fetch(`http://${credentials.address}/product.v1.ConversationService/ListConversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': credentials.csrfToken,
      },
      body: JSON.stringify({ pageSize: 30, includeArchived: false }),
      signal: AbortSignal.timeout(700),
    });
    if (!res.ok) return map;
    const data = await res.json();
    for (const conv of data?.conversations || []) {
      if (!conv?.id) continue;
      map.set(conv.id, {
        title: conv.annotations?.title || cleanPreview(conv.state?.summary) || '',
        runState: conv.state?.runState || '',
        updateTime: conv.state?.updateTime || '',
      });
    }
  } catch {
    // Ignore optional enrichment errors (Language Server unavailable).
  }
  return map;
}

async function quickPeekConversation(transcriptPath) {
  let handle;
  try {
    handle = await fs.open(transcriptPath, 'r');
    const buf = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const chunk = buf.subarray(0, bytesRead).toString('utf8');
    const firstNewline = chunk.indexOf('\n');
    const firstLine = firstNewline >= 0 ? chunk.slice(0, firstNewline) : chunk;
    const firstObj = JSON.parse(firstLine);
    const rawContent = String(firstObj?.content || '');
    const isUserConv = /<USER_REQUEST>/i.test(rawContent) || firstObj?.source === 'USER_EXPLICIT';
    return {
      preview: cleanPreview(rawContent),
      isUserConv,
    };
  } catch {
    return { preview: '', isUserConv: false };
  } finally {
    await handle?.close?.();
  }
}

export async function listRecentConversations(limit = 15) {
  const brainDir = getBrainDir();
  let entries;
  try {
    entries = await fs.readdir(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const candidates = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && UUID_RE.test(entry.name))
      .map(async (entry) => {
        const transcriptPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const [stat, annotation] = await Promise.all([
            fs.stat(transcriptPath),
            readAnnotationPbtxt(entry.name),
          ]);
          if (stat.size <= 0 || annotation.archived) return null;
          return {
            id: entry.name,
            transcriptPath,
            mtimeMs: stat.mtimeMs,
            // 以「用户最近打开」为准；未被打开过的会话（如后台生成的分支）不会抢占当前会话。
            activeMs: annotation.lastUserViewMs || 0,
            annotation,
          };
        } catch {
          return null;
        }
      }),
  );

  const valid = candidates
    .filter(Boolean)
    .sort((a, b) => (b.activeMs - a.activeMs) || (b.mtimeMs - a.mtimeMs))
    .slice(0, limit);

  const [metaMap, peeks] = await Promise.all([
    fetchConversationMetaMap(),
    Promise.all(valid.map((item) => quickPeekConversation(item.transcriptPath))),
  ]);

  return valid.map((item, idx) => {
    const meta = metaMap.get(item.id);
    const peek = peeks[idx];
    const title = meta?.title || item.annotation.title || peek.preview || item.id.slice(0, 8);
    return {
      id: item.id,
      title,
      isUserConv: Boolean(meta || item.annotation.title || item.annotation.lastUserViewMs || peek.isUserConv),
      runState: meta?.runState || '',
      updatedAt: new Date(item.activeMs).toISOString(),
      mtimeMs: item.activeMs,
    };
  });
}

export async function readConversationMetrics(conversationId, maxTokens = DEFAULT_MAX_TOKENS) {
  const conversations = await listRecentConversations(16);
  const preferred = conversations.find((c) => c.id === conversationId)
    || conversations.find((c) => c.isUserConv)
    || conversations[0]
    || null;

  const limitMax = toInt(maxTokens) || DEFAULT_MAX_TOKENS;
  if (!preferred) {
    return {
      conversationId: null,
      title: '暂无活跃会话',
      runState: '',
      used: null,
      max: limitMax,
      pct: 0,
      level: 'normal',
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheRate: 0,
      outputTokens: null,
      totalOutputTokens: 0,
      tps: null,
      stepDurationSec: null,
      model: '',
      stepCount: 0,
      updatedAt: null,
      history: [],
      conversations: [],
    };
  }

  const transcriptPath = path.join(getBrainDir(), preferred.id, '.system_generated', 'logs', 'transcript.jsonl');
  const content = await fs.readFile(transcriptPath, 'utf8');
  const lines = content.split(/\r?\n/).filter(Boolean);
  const steps = [];
  for (const line of lines) {
    try {
      steps.push(JSON.parse(line));
    } catch {
      // Skip partially written trailing line during live streaming.
    }
  }

  const plannerSteps = [];
  let totalOutputTokens = 0;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step?.type !== 'PLANNER_RESPONSE') continue;

    const inputTokens = toInt(step.input_tokens);
    const cacheReadTokens = toInt(step.cache_read_tokens);
    const used = inputTokens + cacheReadTokens;
    const outputTokens = toInt(step.output_tokens);
    totalOutputTokens += outputTokens;

    let durationSec = null;
    let tps = null;
    const next = steps[i + 1];
    if (outputTokens > 0 && step.created_at && next?.created_at && next.source === 'MODEL') {
      const delta = (Date.parse(next.created_at) - Date.parse(step.created_at)) / 1000;
      if (Number.isFinite(delta) && delta >= 0.2 && delta <= 600) {
        durationSec = Number(delta.toFixed(2));
        tps = Number((outputTokens / delta).toFixed(1));
      }
    }

    plannerSteps.push({
      stepIndex: step.step_index ?? plannerSteps.length + 1,
      createdAt: step.created_at || null,
      model: step.model || '',
      used,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      durationSec,
      tps,
    });
  }

  const latestContext = [...plannerSteps].reverse().find((s) => s.used > 0) || plannerSteps.at(-1) || null;
  const latestSpeed = [...plannerSteps].reverse().find((s) => s.tps != null) || null;
  const latestAny = plannerSteps.at(-1) || null;

  const used = latestContext ? latestContext.used : null;
  const inputTokens = latestContext ? latestContext.inputTokens : 0;
  const cacheReadTokens = latestContext ? latestContext.cacheReadTokens : 0;
  const cacheRate = used && used > 0 ? Number(((cacheReadTokens / used) * 100).toFixed(1)) : 0;
  const pct = used == null ? 0 : Math.min(100, Math.max(0, Number(((used / limitMax) * 100).toFixed(1))));
  const level = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'normal';

  return {
    conversationId: preferred.id,
    title: preferred.title,
    runState: preferred.runState,
    used,
    max: limitMax,
    pct,
    level,
    inputTokens,
    cacheReadTokens,
    cacheRate,
    outputTokens: latestAny?.outputTokens || null,
    totalOutputTokens,
    tps: latestSpeed?.tps ?? null,
    stepDurationSec: latestSpeed?.durationSec ?? null,
    model: latestAny?.model || latestContext?.model || '',
    stepCount: plannerSteps.length,
    updatedAt: preferred.updatedAt,
    polledAt: new Date().toISOString(),
    history: plannerSteps.slice(-16).map((s) => ({
      step: s.stepIndex,
      used: s.used,
      output: s.outputTokens,
      tps: s.tps,
      model: s.model,
      at: s.createdAt,
    })),
    conversations: conversations.map((c) => ({
      id: c.id,
      title: c.title,
      isUserConv: c.isUserConv,
      runState: c.runState,
      updatedAt: c.updatedAt,
    })),
  };
}
