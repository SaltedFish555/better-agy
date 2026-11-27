import { parseConversationTurns, selectForkTurn } from './fork-builder.mjs';
import {
  forkConversationNative,
  isCredentialError,
  listConversations,
  resolveForkStep,
  sendCascadeMessage,
  updateConversationAnnotations,
} from './fork-native.mjs';

export { isCredentialError };

const FORK_TITLE_RE = /^[【\[]\s*Fork\s*(\d+)\s*[】\]]\s*(.*)$/i;
const FORK_PREFIX_RE = /^\s*(?:[【\[]\s*Fork[^】\]]*[】\]])\s*/i;

/** 去掉标题里已有的 Fork 前缀（含历史 [Fork #N/M] 形式），避免层层叠加。 */
function stripForkPrefix(title) {
  let text = String(title || '').trim();
  let previous;
  do {
    previous = text;
    text = text.replace(FORK_PREFIX_RE, '').trim();
  } while (text && text !== previous);
  return text || '未命名会话';
}

/** 同一原会话依次命名 【Fork1】原会话标题、【Fork2】原会话标题… */
async function nextForkTitle(baseTitle) {
  let max = 0;
  let pageToken = '';
  for (let page = 0; page < 3; page += 1) {
    const body = { pageSize: 100, includeArchived: false };
    if (pageToken) body.pageToken = pageToken;
    const data = await listConversations(body);
    for (const conv of data?.conversations || []) {
      const match = FORK_TITLE_RE.exec(String(conv?.annotations?.title || '').trim());
      if (match && match[2].trim() === baseTitle) max = Math.max(max, Number(match[1]));
    }
    pageToken = data?.nextPageToken || '';
    if (!pageToken) break;
  }
  return `【Fork${max + 1}】${baseTitle}`;
}

/** 原生轨迹分叉：ForkConversation 复制截至分叉点的完整轨迹，再按需改标题、发送新指令。 */
export async function createNativeFork({
  conversationId,
  turn,
  title: customTitle = '',
  instruction = '',
  model = '',
  workspace = 'current',
  workspaceUris = [],
}) {
  const parsed = await parseConversationTurns(conversationId);
  const { targetTurn, cutoff, nextTurn } = selectForkTurn(parsed, turn);
  const { step, limit } = await resolveForkStep(parsed.conversationId, cutoff, nextTurn);

  const forked = await forkConversationNative({
    sourceCascadeId: parsed.conversationId,
    forkAtStepIndex: step,
    stepLimit: limit,
    target: workspace,
    workspaceUris,
  });

  const warnings = Array.isArray(forked.warnings) ? [...forked.warnings] : [];
  const baseTitle = stripForkPrefix(parsed.title);
  let title = customTitle;
  if (!title) {
    try {
      title = await nextForkTitle(baseTitle);
    } catch {
      title = `【Fork】${baseTitle}`;
    }
  }
  try {
    await updateConversationAnnotations(forked.newCascadeId, { title, tags: ['fork'] });
  } catch (err) {
    warnings.push(`设置标题失败：${err?.message || String(err)}`);
  }

  const text = String(instruction || '').trim();
  let instructionSent = false;
  if (text) {
    try {
      await sendCascadeMessage(forked.newCascadeId, text);
      instructionSent = true;
    } catch (err) {
      warnings.push(`发送分支指令失败：${err?.message || String(err)}`);
    }
  }
  if (model) warnings.push('原生 Fork 沿用源会话配置，已忽略 --model');

  return {
    mode: 'native',
    newConversationId: forked.newCascadeId,
    title,
    sourceConversationId: parsed.conversationId,
    sourceTitle: parsed.title,
    upToTurn: targetTurn,
    totalTurns: parsed.totalTurns,
    forkedAtStepIndex: forked.forkedAtStepIndex ?? step,
    workspace,
    newWorkspaceUri: forked.newWorkspaceUri || '',
    newProjectId: forked.newProjectId || '',
    newEnvironmentId: forked.newEnvironmentId || '',
    instructionSent,
    warnings,
  };
}
